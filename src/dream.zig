const std = @import("std");
const native_sdk = @import("native_sdk");
const journal = @import("journal.zig");
const ollama = @import("ollama.zig");
const topics = @import("topics.zig");

const status_timeout_ms = 10_000;
const generate_timeout_ms = 120_000;
const summarize_timeout_ms = 300_000;
/// An entry's chunks go to Ollama this many at a time, so a long entry's many
/// chunks do not race one time limit.
const embed_chunks_per_call = 32;

const SpawnResult = enum { spawned, skipped, failed };

pub const Queue = struct {
    mutex: std.Io.Mutex = .init,
    jobs: std.ArrayList(*Job) = .empty,

    pub fn push(self: *Queue, io: std.Io, job: *Job) void {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        self.jobs.append(std.heap.page_allocator, job) catch {};
    }

    pub fn takeAll(self: *Queue, io: std.Io) []*Job {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const done = std.heap.page_allocator.dupe(*Job, self.jobs.items) catch return &.{};
        self.jobs.clearRetainingCapacity();
        return done;
    }
};

pub const Runner = struct {
    checking: bool = false,
    running: bool = false,
    done: usize = 0,
    total: usize = 0,
    facts: usize = 0,
    events: usize = 0,
    failures: usize = 0,
    generation: u64 = 0,
    epoch: u64 = 0,
    items: []journal.DreamItem = &.{},
    next_index: usize = 0,
    in_flight: bool = false,
    start_responder: ?native_sdk.bridge.AsyncResponder = null,
    start_request_id: []u8 = &.{},

    pub fn busy(self: *const Runner) bool {
        return self.checking or self.running;
    }

    pub fn writeStatus(self: *const Runner, last_dreamed_at: []const u8, pending: usize, output: []u8) ![]const u8 {
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"running\":");
        try writer.writeAll(if (self.busy()) "true" else "false");
        try writer.writeAll(",\"done\":");
        try writer.print("{d}", .{self.done});
        try writer.writeAll(",\"total\":");
        try writer.print("{d}", .{self.total});
        try writer.writeAll(",\"lastDreamedAt\":");
        if (last_dreamed_at.len == 0) {
            try writer.writeAll("null");
        } else {
            try journal.writeJsonStringStreaming(&writer, last_dreamed_at);
        }
        try writer.writeAll(",\"pending\":");
        try writer.print("{d}", .{pending});
        try writer.writeByte('}');
        return writer.buffered();
    }
};

pub const Host = struct {
    store: *journal.Store,
    io: std.Io,
    queue: *Queue,
    runner: *Runner,
    services: ?native_sdk.platform.PlatformServices,
    runtime: ?*native_sdk.Runtime,
    models: ollama.ModelPrefixes = .{},
    memory_enabled: bool = false,

    fn emit(self: Host, name: []const u8, payload: []const u8) void {
        const runtime = self.runtime orelse return;
        runtime.emitWindowEvent(1, name, payload) catch {};
    }

    fn allocator(self: Host) std.mem.Allocator {
        return self.store.allocator;
    }
};

pub const Job = struct {
    kind: Kind,
    epoch: u64 = 0,
    source: journal.DreamSource = .entry,
    source_id: i64 = 0,
    source_date: []u8 = &.{},
    text: []u8 = &.{},
    /// A chat's User messages alone, which memory extraction reads. Empty for
    /// an entry, whose extraction reads `text`.
    user_text: []u8 = &.{},
    recent_text: []u8 = &.{},
    need_embed: bool = false,
    need_summary: bool = false,
    need_title: bool = false,
    extract_memory: bool = false,
    /// A memory build's names step: read the names in what the user wrote, and
    /// write which topics this source mentions. A source with no words of the
    /// user's has nothing to read and still writes, so it ends with no mentions.
    scan_names: bool = false,
    /// The source's `updated_at` from before its text was read. The write drops
    /// the names if a save has moved it.
    source_updated_at: []u8 = &.{},
    /// The local day the mentions are dated: an entry's date, or the day of a
    /// chat's newest User message.
    mentioned_on: []u8 = &.{},
    chunks: [][]const u8 = &.{},
    /// A chat's messages that have no index row yet. `vectors` holds one
    /// vector per message for a chat, or per chunk for an entry.
    chat_batch: journal.ChatIndexBatch = .{},
    vectors: [][]f32 = &.{},
    summary: []u8 = &.{},
    summary_vector: []f32 = &.{},
    title: []u8 = &.{},
    extraction: ollama.Extraction = .{},
    names: topics.Names = .{},
    memory_vectors: [][]f32 = &.{},
    fact_vectors: [][]f32 = &.{},
    event_vectors: [][]f32 = &.{},
    model_name: []const u8 = "",
    summary_model_name: []const u8 = "",
    err: ?anyerror = null,
    generation: u64 = 0,

    const Kind = enum { status, item };
};

pub fn start(host: Host, responder: native_sdk.bridge.AsyncResponder, request_id: []const u8) !void {
    const runner = host.runner;
    if (runner.busy()) return error.DreamInProgress;
    const services = host.services orelse return error.RuntimeUnavailable;
    const allocator = host.allocator();
    const owned_id = try allocator.dupe(u8, request_id);
    errdefer allocator.free(owned_id);
    const job = try allocator.create(Job);
    errdefer allocator.destroy(job);
    runner.epoch += 1;
    job.* = .{
        .kind = .status,
        .epoch = runner.epoch,
    };
    runner.checking = true;
    runner.start_responder = responder;
    runner.start_request_id = owned_id;
    const thread = std.Thread.spawn(.{}, runStatusJob, .{ host.io, allocator, host.queue, services, job, host.models }) catch |err| {
        runner.checking = false;
        runner.start_responder = null;
        runner.start_request_id = &.{};
        return err;
    };
    thread.detach();
}

pub fn drain(host: Host) void {
    const jobs = host.queue.takeAll(host.io);
    defer if (jobs.len > 0) std.heap.page_allocator.free(jobs);
    for (jobs) |job| complete(host, job);
}

pub fn abort(host: Host, message: []const u8) void {
    const runner = host.runner;
    if (!runner.busy()) return;
    runner.epoch += 1;
    if (runner.start_responder != null) {
        failStart(host, message);
        resetRunner(host);
        return;
    }
    finish(host, false, message);
}

/// Stop a running Dream without a window event. Used when Delete All Data
/// already tells the user the journal was wiped.
pub fn abortSilent(host: Host) void {
    const runner = host.runner;
    if (!runner.busy()) return;
    runner.epoch += 1;
    if (runner.start_responder != null) {
        failStart(host, "Journal data was deleted.");
        resetRunner(host);
        return;
    }
    resetRunner(host);
}

fn runStatusJob(
    io: std.Io,
    allocator: std.mem.Allocator,
    queue: *Queue,
    services: native_sdk.platform.PlatformServices,
    job: *Job,
    models: ollama.ModelPrefixes,
) void {
    var abort_handle: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort_handle, status_timeout_ms);
    const status = ollama.checkSummaryStatus(io, allocator, &abort_handle, models);
    ollama.finishWatchdog(&abort_handle, watchdog);
    if (!status.running) {
        job.err = error.OllamaNotRunning;
        freeStatusNames(allocator, status);
    } else {
        job.model_name = status.embed_model_name;
        job.summary_model_name = status.summary_model_name;
    }
    queue.push(io, job);
    services.wake() catch {};
}

/// The text memory extraction and the names step read. An entry is read whole.
/// A chat is read for what the user said, not for what Sage said back: Sage
/// repeats what it recalled, and extracting that would save the same fact again
/// with the chat as its source, and name the same people again.
fn extractionInput(job: *const Job) []const u8 {
    return switch (job.source) {
        .entry => job.text,
        .conversation => job.user_text,
    };
}

/// Whether the names step has words to send to the model. A source with none
/// still writes its mentions, which come out empty, and needs no model for it.
fn needsNamesCall(job: *const Job) bool {
    return job.scan_names and std.mem.trim(u8, extractionInput(job), " \t\r\n").len > 0;
}

fn itemNeedsSummaryModel(job: *const Job) bool {
    return job.need_summary or job.need_title or job.extract_memory or needsNamesCall(job);
}

fn itemNeedsEmbeddingModel(job: *const Job) bool {
    return job.need_embed or job.need_summary or job.extract_memory;
}

fn runItemJob(
    io: std.Io,
    allocator: std.mem.Allocator,
    queue: *Queue,
    services: native_sdk.platform.PlatformServices,
    job: *Job,
    models: ollama.ModelPrefixes,
) void {
    var status_abort: ollama.Abort = .{ .io = io };
    const status_watchdog = ollama.startWatchdog(&status_abort, status_timeout_ms);
    const status = ollama.checkSummaryStatus(io, allocator, &status_abort, models);
    ollama.finishWatchdog(&status_abort, status_watchdog);
    if (!status.running) {
        job.err = error.OllamaNotRunning;
        freeStatusNames(allocator, status);
    } else if (itemNeedsSummaryModel(job) and (!status.summary_pulled or status.summary_model_name.len == 0)) {
        job.err = error.SummaryModelNotPulled;
        freeStatusNames(allocator, status);
    } else if (itemNeedsEmbeddingModel(job) and (!status.embed_pulled or status.embed_model_name.len == 0)) {
        job.err = error.ModelNotPulled;
        freeStatusNames(allocator, status);
    } else {
        job.model_name = status.embed_model_name;
        job.summary_model_name = status.summary_model_name;
        runItemPhases(io, allocator, job) catch |err| {
            job.err = err;
        };
    }
    queue.push(io, job);
    services.wake() catch {};
}

fn runItemPhases(io: std.Io, allocator: std.mem.Allocator, job: *Job) !void {
    if (job.need_embed) {
        switch (job.source) {
            .entry => {
                const chunks = try ollama.chunkText(allocator, job.text);
                job.chunks = chunks;
                if (chunks.len > 0) {
                    job.vectors = try ollama.embedInBatches(io, allocator, chunks, job.model_name, .document, embed_chunks_per_call, generate_timeout_ms);
                }
            },
            .conversation => {
                const texts = try job.chat_batch.texts(allocator);
                defer allocator.free(texts);
                job.vectors = try ollama.embedInBatches(io, allocator, texts, job.model_name, .document, journal.chat_index_batch_messages, generate_timeout_ms);
            },
        }
    }

    if (job.need_summary) {
        var summarize_abort: ollama.Abort = .{ .io = io };
        const summarize_watchdog = ollama.startWatchdog(&summarize_abort, summarize_timeout_ms);
        const summary = switch (job.source) {
            .entry => ollama.summarize(io, allocator, job.text, job.summary_model_name, &summarize_abort),
            .conversation => ollama.summarizeChat(io, allocator, job.text, job.summary_model_name, &summarize_abort),
        };
        ollama.finishWatchdog(&summarize_abort, summarize_watchdog);
        job.summary = try summary;
        const chunks = [_][]const u8{job.summary};
        var embed_abort: ollama.Abort = .{ .io = io };
        const embed_watchdog = ollama.startWatchdog(&embed_abort, generate_timeout_ms);
        const vectors = ollama.embed(io, allocator, &chunks, job.model_name, .document, &embed_abort);
        ollama.finishWatchdog(&embed_abort, embed_watchdog);
        const owned = try vectors;
        if (owned.len == 0) {
            allocator.free(owned);
            return error.InvalidEmbedding;
        }
        job.summary_vector = owned[0];
        allocator.free(owned);
    }

    if (job.extract_memory) {
        var extract_abort: ollama.Abort = .{ .io = io };
        const extract_watchdog = ollama.startWatchdog(&extract_abort, summarize_timeout_ms);
        const extraction = ollama.extract(io, allocator, extractionInput(job), job.source_date, job.summary_model_name, &extract_abort);
        ollama.finishWatchdog(&extract_abort, extract_watchdog);
        job.extraction = try extraction;
    }

    if (job.need_title) {
        const trimmed_recent = std.mem.trim(u8, job.recent_text, " \t\r\n");
        if (trimmed_recent.len > 0) {
            var title_abort: ollama.Abort = .{ .io = io };
            const title_watchdog = ollama.startWatchdog(&title_abort, generate_timeout_ms);
            const titled = ollama.titleChat(io, allocator, job.recent_text, job.summary_model_name, &title_abort);
            ollama.finishWatchdog(&title_abort, title_watchdog);
            if (titled) |value| {
                job.title = value;
            } else |_| {}
        }
    }

    if (job.extract_memory) try embedExtraction(io, allocator, job);

    if (needsNamesCall(job)) {
        job.names = try topics.findNames(io, allocator, extractionInput(job), job.summary_model_name, summarize_timeout_ms);
    }
}

/// Embed each fact and event of the extraction, for the write.
fn embedExtraction(io: std.Io, allocator: std.mem.Allocator, job: *Job) !void {
    var embed_texts = std.ArrayList([]const u8).empty;
    defer embed_texts.deinit(allocator);
    for (job.extraction.facts) |item| try embed_texts.append(allocator, item.fact);
    const fact_count = embed_texts.items.len;
    for (job.extraction.events) |item| try embed_texts.append(allocator, item.event);
    if (embed_texts.items.len == 0) return;

    var embed_abort: ollama.Abort = .{ .io = io };
    const embed_watchdog = ollama.startWatchdog(&embed_abort, generate_timeout_ms);
    // Fact and event vectors carry no task prefix, and neither do their search
    // queries, so the two stay comparable until both are retired.
    const vectors = ollama.embed(io, allocator, embed_texts.items, job.model_name, null, &embed_abort);
    ollama.finishWatchdog(&embed_abort, embed_watchdog);
    const owned = try vectors;
    if (owned.len != embed_texts.items.len) {
        for (owned) |vec| allocator.free(vec);
        allocator.free(owned);
        return error.EmbeddingCountMismatch;
    }
    job.memory_vectors = owned;
    job.fact_vectors = owned[0..fact_count];
    job.event_vectors = owned[fact_count..];
}

fn complete(host: Host, job: *Job) void {
    const allocator = host.allocator();
    defer destroyJob(allocator, job);
    if (job.epoch != host.runner.epoch) return;
    switch (job.kind) {
        .status => completeStatus(host, job),
        .item => completeItem(host, job),
    }
}

fn completeStatus(host: Host, job: *Job) void {
    const runner = host.runner;
    runner.checking = false;
    if (job.err) |err| {
        var pulled_buf: [256]u8 = undefined;
        failStart(host, statusMessage(err, host.models, &pulled_buf));
        return;
    }
    const items = host.store.listPendingDream(host.memory_enabled) catch {
        failStart(host, "Could not look up what to dream.");
        return;
    };
    runner.items = items;
    // The first batch holds at most `journal.dream_pending_limit` sources. The
    // total counts them all, so the percent does not fall back between batches.
    runner.total = @max(items.len, host.store.countPendingDream(host.memory_enabled) catch 0);
    runner.done = 0;
    runner.facts = 0;
    runner.events = 0;
    runner.failures = 0;
    runner.next_index = 0;
    runner.generation = host.store.data_generation;
    runner.running = true;
    emitStarted(host, runner.total);
    succeedStart(host, runner.total);
    processNext(host);
}

fn completeItem(host: Host, job: *Job) void {
    const runner = host.runner;
    runner.in_flight = false;
    if (!runner.running) return;
    if (job.generation != host.store.data_generation) {
        abort(host, "Journal data was deleted.");
        return;
    }
    if (job.err) |_| {
        runner.failures += 1;
    } else {
        const written = writeItem(host.store, job) catch {
            runner.failures += 1;
            runner.done += 1;
            emitProgress(host);
            processNext(host);
            return;
        };
        runner.facts += written.facts;
        runner.events += written.events;
    }
    runner.done += 1;
    emitProgress(host);
    processNext(host);
}

fn processNext(host: Host) void {
    const runner = host.runner;
    while (runner.running and !runner.in_flight) {
        if (runner.next_index >= runner.items.len) {
            const listed_more = listNextBatch(host) catch {
                finish(host, false, "Could not look up what to dream.");
                return;
            };
            if (listed_more) {
                emitProgress(host);
                continue;
            }
            finish(host, true, "");
            return;
        }
        const item = runner.items[runner.next_index];
        runner.next_index += 1;
        switch (spawnItem(host, item)) {
            .spawned => return,
            .skipped => {
                runner.done += 1;
                emitProgress(host);
            },
            .failed => {
                runner.failures += 1;
                runner.done += 1;
                emitProgress(host);
            },
        }
    }
}

/// A batch holds at most `journal.dream_pending_limit` sources. When the one
/// just worked through was full, more may be pending, so list the next batch
/// after its last source. Returns false when none is left.
fn listNextBatch(host: Host) !bool {
    const runner = host.runner;
    if (runner.items.len < journal.dream_pending_limit) return false;
    const allocator = host.allocator();
    const next = try host.store.listPendingDreamAfter(runner.items[runner.items.len - 1], host.memory_enabled);
    if (next.len == 0) {
        allocator.free(next);
        return false;
    }
    allocator.free(runner.items);
    runner.items = next;
    runner.next_index = 0;
    // Sources that appeared during the run add to the total.
    runner.total = @max(runner.total, runner.done + next.len);
    return true;
}

fn spawnItem(host: Host, item: journal.DreamItem) SpawnResult {
    const services = host.services orelse return .failed;
    const allocator = host.allocator();
    var text: []u8 = &.{};
    var user_text: []u8 = &.{};
    var date: []u8 = &.{};
    var recent: []u8 = &.{};
    var need_embed = false;
    var need_summary = false;
    var need_title = false;
    const extract_memory = host.memory_enabled and item.needs_memory_extraction;
    const scan_names = host.memory_enabled and item.needs_names;

    // The names step writes only if the source has not changed since its text was
    // read, so the time is read first. A save after this leaves the text read
    // newer than the time, and the write is dropped.
    var updated_at: []u8 = &.{};
    var mentioned_on: []u8 = &.{};
    var handed_off = false;
    defer if (!handed_off) {
        if (updated_at.len > 0) allocator.free(updated_at);
        if (mentioned_on.len > 0) allocator.free(mentioned_on);
    };
    if (scan_names) {
        updated_at = host.store.sourceUpdatedAt(item.source, item.id) catch |err| switch (err) {
            error.NotFound => return .skipped,
            else => return .failed,
        };
    }

    switch (item.source) {
        .entry => {
            const loaded = host.store.loadBody(item.id) catch |err| switch (err) {
                error.NotFound => return .skipped,
                else => return .failed,
            };
            defer allocator.free(loaded.format);
            defer allocator.free(loaded.body);
            date = host.store.entryDate(item.id) catch |err| switch (err) {
                error.NotFound => return .skipped,
                else => return .failed,
            };
            text = ollama.extractPlainText(allocator, loaded.body, loaded.format) catch {
                allocator.free(date);
                return .failed;
            };
            need_embed = host.store.entryEmbeddingsStale(item.id) catch {
                allocator.free(text);
                allocator.free(date);
                return .failed;
            };
            need_summary = host.store.entrySummaryStale(item.id) catch {
                allocator.free(text);
                allocator.free(date);
                return .failed;
            };
            if (scan_names) {
                mentioned_on = allocator.dupe(u8, date) catch {
                    allocator.free(text);
                    allocator.free(date);
                    return .failed;
                };
            }
        },
        .conversation => {
            const loaded = host.store.loadConversationText(item.id) catch |err| switch (err) {
                error.NotFound => return .skipped,
                else => return .failed,
            };
            text = loaded.text;
            user_text = loaded.user_text;
            date = loaded.date;
            recent = loaded.recent;
            if (scan_names) {
                mentioned_on = loaded.mentioned_on;
            } else {
                allocator.free(loaded.mentioned_on);
            }
            need_title = item.needs_memory_extraction and !loaded.title_locked;
            need_embed = host.store.chatIndexDue(item.id) catch {
                freeLoaded(allocator, text, user_text, date, recent);
                return .failed;
            };
            need_summary = host.store.chatSummaryStale(item.id) catch {
                freeLoaded(allocator, text, user_text, date, recent);
                return .failed;
            };
        },
    }

    const trimmed = std.mem.trim(u8, text, " \t\r\n");
    if (trimmed.len == 0) {
        freeLoaded(allocator, text, user_text, date, recent);
        if (item.source == .conversation) {
            host.store.markChatIndexSkipped(item.id) catch return .failed;
        }
        host.store.markDreamed(item.source, item.id) catch return .failed;
        if (scan_names) writeNoNames(host.store, item, updated_at, mentioned_on) catch return .failed;
        return .skipped;
    }

    if (!need_title or std.mem.trim(u8, recent, " \t\r\n").len == 0) {
        if (recent.len > 0) allocator.free(recent);
        recent = &.{};
        need_title = false;
    }

    var chat_batch: journal.ChatIndexBatch = .{};
    if (item.source == .conversation and need_embed) {
        chat_batch = host.store.chatMessagesToIndex(item.id, journal.chat_index_dream_messages) catch {
            freeLoaded(allocator, text, user_text, date, recent);
            return .failed;
        };
        // Every message already has a row, so only the index state is behind.
        if (chat_batch.messages.len == 0) {
            defer chat_batch.deinit(allocator);
            _ = host.store.addChatMessageEmbeddings(item.id, chat_batch, &.{}, "") catch {
                freeLoaded(allocator, text, user_text, date, recent);
                return .failed;
            };
            need_embed = false;
        }
    }

    // A source with nothing the model must read, and no other work, ends here.
    // Its names step, if it has one, has no words to read and writes no mentions.
    const reads_names = scan_names and std.mem.trim(u8, switch (item.source) {
        .entry => text,
        .conversation => user_text,
    }, " \t\r\n").len > 0;
    if (!extract_memory and !need_embed and !need_summary and !need_title and !reads_names) {
        freeLoaded(allocator, text, user_text, date, recent);
        host.store.markDreamed(item.source, item.id) catch return .failed;
        if (scan_names) writeNoNames(host.store, item, updated_at, mentioned_on) catch return .failed;
        return .skipped;
    }

    const job = allocator.create(Job) catch {
        chat_batch.deinit(allocator);
        freeLoaded(allocator, text, user_text, date, recent);
        return .failed;
    };
    job.* = .{
        .kind = .item,
        .epoch = host.runner.epoch,
        .source = item.source,
        .source_id = item.id,
        .source_date = date,
        .text = text,
        .user_text = user_text,
        .recent_text = recent,
        .chat_batch = chat_batch,
        .need_embed = need_embed,
        .need_summary = need_summary,
        .need_title = need_title,
        .extract_memory = extract_memory,
        .scan_names = scan_names,
        .source_updated_at = updated_at,
        .mentioned_on = mentioned_on,
        .generation = host.runner.generation,
    };
    handed_off = true;
    host.runner.in_flight = true;
    const thread = std.Thread.spawn(.{}, runItemJob, .{ host.io, allocator, host.queue, services, job, host.models }) catch {
        host.runner.in_flight = false;
        destroyJob(allocator, job);
        return .failed;
    };
    thread.detach();
    return .spawned;
}

/// Mark a source read by the names step when it has no words to read: record no
/// mentions, and drop the ones it had. A save since its time was read leaves it
/// pending.
fn writeNoNames(store: *journal.Store, item: journal.DreamItem, updated_at: []const u8, mentioned_on: []const u8) !void {
    _ = try store.replaceMentions(item.source, item.id, updated_at, mentioned_on, &.{});
}

fn freeLoaded(allocator: std.mem.Allocator, text: []u8, user_text: []u8, date: []u8, recent: []u8) void {
    if (text.len > 0) allocator.free(text);
    if (user_text.len > 0) allocator.free(user_text);
    if (date.len > 0) allocator.free(date);
    if (recent.len > 0) allocator.free(recent);
}

const Written = struct { facts: usize, events: usize };

fn writeItem(store: *journal.Store, job: *Job) !Written {
    if (!try store.sourceExists(job.source, job.source_id)) {
        return .{ .facts = 0, .events = 0 };
    }
    if (job.source == .conversation and job.title.len > 0) {
        store.applyDreamChatTitle(job.source_id, job.title) catch {};
    }
    if (job.need_embed) {
        switch (job.source) {
            .entry => if (job.chunks.len > 0) {
                try store.replaceEmbeddings(job.source_id, job.chunks, job.vectors, job.model_name);
            },
            // A save since the batch was read leaves the chat due for the next pass.
            .conversation => {
                _ = try store.addChatMessageEmbeddings(job.source_id, job.chat_batch, job.vectors, job.model_name);
            },
        }
    }
    if (job.need_summary and job.summary.len > 0 and job.summary_vector.len > 0) {
        switch (job.source) {
            .entry => try store.replaceSummary(job.source_id, job.summary, job.summary_vector, job.summary_model_name, job.model_name),
            .conversation => try store.replaceChatSummary(job.source_id, job.summary, job.summary_vector, job.summary_model_name, job.model_name),
        }
    }
    const written = try writeMemory(store, job);
    // The names go in after the source is marked dreamed, so the mark is not
    // what makes a source with no mentions look finished.
    try writeNames(store, job);
    return written;
}

/// Replace the source's memories with the extraction and mark it dreamed. A job
/// that does not extract only marks it.
fn writeMemory(store: *journal.Store, job: *Job) !Written {
    if (!job.extract_memory) {
        // A names job read the source's time before its text. A save since then
        // is newer than what the job read, so the mark is left for the Dream
        // that reads it, and the source stays pending for its memories.
        if (job.scan_names and try sourceChangedSince(store, job)) return .{ .facts = 0, .events = 0 };
        try store.markDreamed(job.source, job.source_id);
        return .{ .facts = 0, .events = 0 };
    }

    const fallback_date = if (job.source_date.len > 0) job.source_date else "unknown";
    var facts = std.ArrayList(journal.NewFact).empty;
    defer facts.deinit(store.allocator);
    for (job.extraction.profile) |item| {
        try facts.append(store.allocator, .{
            .kind = "profile",
            .subject = "user",
            .fact = item,
            .embedding = null,
        });
    }
    if (job.fact_vectors.len != job.extraction.facts.len) return error.EmbeddingCountMismatch;
    for (job.extraction.facts, job.fact_vectors) |item, vec| {
        try facts.append(store.allocator, .{
            .kind = "fact",
            .subject = item.subject,
            .fact = item.fact,
            .embedding = vec,
        });
    }
    if (job.event_vectors.len != job.extraction.events.len) return error.EmbeddingCountMismatch;
    var events = std.ArrayList(journal.NewEvent).empty;
    defer events.deinit(store.allocator);
    for (job.extraction.events, job.event_vectors) |item, vec| {
        const occurred_at = if (item.date.len > 0) item.date else fallback_date;
        try events.append(store.allocator, .{
            .event = item.event,
            .occurred_at = occurred_at,
            .embedding = vec,
        });
    }
    const written = try store.commitDreamMemory(job.source, job.source_id, facts.items, events.items, job.model_name);
    return .{ .facts = written.facts, .events = written.events };
}

/// Whether the source was saved, or deleted, after the job read its time.
fn sourceChangedSince(store: *journal.Store, job: *const Job) !bool {
    const current = store.sourceUpdatedAt(job.source, job.source_id) catch |err| switch (err) {
        error.NotFound => return true,
        else => return err,
    };
    defer store.allocator.free(current);
    return !std.mem.eql(u8, current, job.source_updated_at);
}

/// Record which topics the source mentions. The write is dropped when the source
/// has changed since its text was read, and the source then goes back to unread,
/// since an extraction's dream mark above is newer than the change. A write that
/// fails does the same, so a source never keeps mentions from a text it no
/// longer holds.
fn writeNames(store: *journal.Store, job: *Job) !void {
    if (!job.scan_names) return;
    const outcome = store.replaceMentions(job.source, job.source_id, job.source_updated_at, job.mentioned_on, job.names.items) catch |err| {
        store.resetScan(job.source, job.source_id) catch {};
        return err;
    };
    if (outcome == .stale) try store.resetScan(job.source, job.source_id);
}

fn succeedStart(host: Host, total: usize) void {
    const runner = host.runner;
    const responder = runner.start_responder orelse return;
    const request_id = runner.start_request_id;
    runner.start_responder = null;
    runner.start_request_id = &.{};
    defer host.allocator().free(request_id);
    var buffer: [96]u8 = undefined;
    const body = std.fmt.bufPrint(&buffer, "{{\"ok\":true,\"total\":{d}}}", .{total}) catch "{\"ok\":true}";
    responder.success(request_id, body) catch {};
}

fn failStart(host: Host, message: []const u8) void {
    const runner = host.runner;
    const responder = runner.start_responder orelse return;
    const request_id = runner.start_request_id;
    runner.start_responder = null;
    runner.start_request_id = &.{};
    defer host.allocator().free(request_id);
    responder.fail(request_id, .handler_failed, message) catch {};
}

fn finish(host: Host, ok: bool, message: []const u8) void {
    const runner = host.runner;
    const facts = runner.facts;
    const events = runner.events;
    const failures = runner.failures;
    resetRunner(host);
    if (ok) {
        emitFinished(host, facts, events, failures);
    } else {
        emitFailed(host, message);
    }
}

fn resetRunner(host: Host) void {
    const runner = host.runner;
    const allocator = host.allocator();
    const epoch = runner.epoch;
    if (runner.items.len > 0) allocator.free(runner.items);
    if (runner.start_request_id.len > 0) allocator.free(runner.start_request_id);
    runner.* = .{
        .epoch = epoch,
    };
}

fn emitStarted(host: Host, total: usize) void {
    var buffer: [64]u8 = undefined;
    const payload = std.fmt.bufPrint(&buffer, "{{\"total\":{d}}}", .{total}) catch "{\"total\":0}";
    host.emit("dream:started", payload);
}

fn emitProgress(host: Host) void {
    var buffer: [96]u8 = undefined;
    const payload = std.fmt.bufPrint(&buffer, "{{\"done\":{d},\"total\":{d}}}", .{ host.runner.done, host.runner.total }) catch "{\"done\":0,\"total\":0}";
    host.emit("dream:progress", payload);
}

fn emitFinished(host: Host, facts: usize, events: usize, failures: usize) void {
    var buffer: [128]u8 = undefined;
    const payload = std.fmt.bufPrint(
        &buffer,
        "{{\"facts\":{d},\"events\":{d},\"failures\":{d}}}",
        .{ facts, events, failures },
    ) catch "{\"facts\":0,\"events\":0,\"failures\":0}";
    host.emit("dream:finished", payload);
}

fn emitFailed(host: Host, message: []const u8) void {
    var buffer: [512]u8 = undefined;
    var writer = std.Io.Writer.fixed(&buffer);
    writer.writeAll("{\"message\":") catch return;
    journal.writeJsonStringStreaming(&writer, message) catch return;
    writer.writeByte('}') catch return;
    host.emit("dream:failed", writer.buffered());
}

fn statusMessage(err: anyerror, models: ollama.ModelPrefixes, buffer: []u8) []const u8 {
    return switch (err) {
        error.OllamaNotRunning => "Local AI is not running.",
        error.SummaryModelNotPulled => ollama.summaryNotPulledMessage(buffer, models.summary),
        error.ModelNotPulled => ollama.embedNotPulledMessage(buffer, models.embed),
        error.OllamaTimeout => "Local AI did not answer in time.",
        else => "Could not start dreaming.",
    };
}

fn freeStatusNames(allocator: std.mem.Allocator, status: ollama.SummaryStatus) void {
    if (status.embed_model_name.len > 0) allocator.free(status.embed_model_name);
    if (status.summary_model_name.len > 0) allocator.free(status.summary_model_name);
}

fn destroyJob(allocator: std.mem.Allocator, job: *Job) void {
    if (job.source_date.len > 0) allocator.free(job.source_date);
    if (job.text.len > 0) allocator.free(job.text);
    if (job.user_text.len > 0) allocator.free(job.user_text);
    if (job.recent_text.len > 0) allocator.free(job.recent_text);
    if (job.source_updated_at.len > 0) allocator.free(job.source_updated_at);
    if (job.mentioned_on.len > 0) allocator.free(job.mentioned_on);
    job.names.deinit(allocator);
    for (job.chunks) |chunk| allocator.free(chunk);
    if (job.chunks.len > 0) allocator.free(job.chunks);
    job.chat_batch.deinit(allocator);
    for (job.vectors) |vec| allocator.free(vec);
    if (job.vectors.len > 0) allocator.free(job.vectors);
    if (job.summary.len > 0) allocator.free(job.summary);
    if (job.summary_vector.len > 0) allocator.free(job.summary_vector);
    if (job.title.len > 0) allocator.free(job.title);
    job.extraction.deinit(allocator);
    for (job.memory_vectors) |vec| allocator.free(vec);
    if (job.memory_vectors.len > 0) allocator.free(job.memory_vectors);
    if (job.model_name.len > 0) allocator.free(job.model_name);
    if (job.summary_model_name.len > 0) allocator.free(job.summary_model_name);
    allocator.destroy(job);
}

test "memory extraction reads an entry whole and a chat's User messages alone" {
    const chat = Job{
        .kind = .item,
        .source = .conversation,
        .text = @constCast("User: I moved to Austin.\n\nSage: You moved to Austin, and your sister lives in Boston."),
        .user_text = @constCast("User: I moved to Austin."),
    };
    try std.testing.expectEqualStrings("User: I moved to Austin.", extractionInput(&chat));

    const entry = Job{
        .kind = .item,
        .source = .entry,
        .text = @constCast("I moved to Austin."),
    };
    try std.testing.expectEqualStrings("I moved to Austin.", extractionInput(&entry));

    // A chat with no User messages gives the extraction nothing to read.
    const greeting = Job{
        .kind = .item,
        .source = .conversation,
        .text = @constCast("Sage: Hello."),
    };
    try std.testing.expectEqual(@as(usize, 0), extractionInput(&greeting).len);
}

test "Dream index and memory work require the right models" {
    const title_only = Job{
        .kind = .item,
        .need_title = true,
    };
    try std.testing.expect(itemNeedsSummaryModel(&title_only));
    try std.testing.expect(!itemNeedsEmbeddingModel(&title_only));

    const journal_index = Job{
        .kind = .item,
        .need_embed = true,
    };
    try std.testing.expect(!itemNeedsSummaryModel(&journal_index));
    try std.testing.expect(itemNeedsEmbeddingModel(&journal_index));

    const index_only_summary = Job{
        .kind = .item,
        .need_summary = true,
    };
    try std.testing.expect(itemNeedsSummaryModel(&index_only_summary));
    try std.testing.expect(itemNeedsEmbeddingModel(&index_only_summary));
    try std.testing.expect(!index_only_summary.extract_memory);

    const memory_extraction = Job{
        .kind = .item,
        .extract_memory = true,
    };
    try std.testing.expect(itemNeedsSummaryModel(&memory_extraction));
    try std.testing.expect(itemNeedsEmbeddingModel(&memory_extraction));
}

test "index-only Dream repairs a summary without replacing memories" {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &journal.migrations);
    var db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    try journal.insertFixtureEntries(&db);
    var store = journal.Store.init(std.testing.allocator, db);
    defer store.deinit();

    const facts = [_]journal.NewFact{.{
        .kind = "profile",
        .subject = "user",
        .fact = "Keeps a journal",
        .embedding = null,
    }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &.{}, "nomic-embed-text:v1.5");

    const summary = try std.testing.allocator.dupe(u8, "A refreshed summary.");
    defer std.testing.allocator.free(summary);
    var vector = [_]f32{ 0.1, 0.2, 0.3 };
    var job = Job{
        .kind = .item,
        .source = .entry,
        .source_id = 1,
        .need_summary = true,
        .summary = summary,
        .summary_vector = &vector,
        .summary_model_name = "qwen3:8b",
        .model_name = "nomic-embed-text:v1.5",
    };
    const written = try writeItem(&store, &job);
    try std.testing.expectEqual(@as(usize, 0), written.facts);
    try std.testing.expectEqual(@as(usize, 0), written.events);
    try std.testing.expect(!(try store.entrySummaryStale(1)));

    var profile_out: [1024]u8 = undefined;
    var profile_writer = std.Io.Writer.fixed(&profile_out);
    try store.listProfile(journal.profile_recall_limit, &profile_writer);
    try std.testing.expect(std.mem.indexOf(u8, profile_writer.buffered(), "Keeps a journal") != null);
}

test "a Dream run lists the next batch after a full one and works through every source" {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &journal.migrations);
    const db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    var store = journal.Store.init(std.testing.allocator, db);
    defer store.deinit();
    // Chats with nothing to summarize, so each is marked and skipped without
    // a model. There are more than one batch holds.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4100) INSERT INTO chat_conversation (id, title, events) SELECT i, 'Chat', '' FROM n;" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) SELECT id, 0, '{\"type\":\"actions.requested\",\"data\":{\"actions\":[]}}' FROM chat_conversation;" },
    }) == .ok);
    try std.testing.expectEqual(@as(usize, 4100), try store.countPendingDream(false));

    var queue: Queue = .{};
    var runner: Runner = .{ .running = true };
    const host: Host = .{
        .store = &store,
        .io = std.testing.io,
        .queue = &queue,
        .runner = &runner,
        .services = .{},
        .runtime = null,
    };
    runner.items = try store.listPendingDream(false);
    runner.total = runner.items.len;
    try std.testing.expectEqual(journal.dream_pending_limit, runner.items.len);
    processNext(host);

    // The run reached the chats past the first batch and finished.
    try std.testing.expect(!runner.running);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));
}

test "status json names running done total and lastDreamedAt" {
    var runner: Runner = .{ .running = true, .done = 2, .total = 5 };
    var buffer: [128]u8 = undefined;
    const json = try runner.writeStatus("2026-09-14T18:00:00.000Z", 3, &buffer);
    try std.testing.expectEqualStrings(
        "{\"running\":true,\"done\":2,\"total\":5,\"lastDreamedAt\":\"2026-09-14T18:00:00.000Z\",\"pending\":3}",
        json,
    );
}

test "status json treats a model check as running" {
    var runner: Runner = .{ .checking = true };
    var buffer: [96]u8 = undefined;
    const json = try runner.writeStatus("", 0, &buffer);
    try std.testing.expectEqualStrings(
        "{\"running\":true,\"done\":0,\"total\":0,\"lastDreamedAt\":null,\"pending\":0}",
        json,
    );
}

// --- The names step ---

fn namesTestStore() !journal.Store {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &journal.migrations);
    const db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    return journal.Store.init(std.testing.allocator, db);
}

/// An entry with no counted words, so the names step is the only work it can
/// have.
fn addWordlessEntry(store: *journal.Store, id: i64, body: []const u8) !void {
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) VALUES (?1, '2026-09-01', 'Entry', ?2, 0, '2026-09-01T10:00:00.000Z');",
        .params = &.{ .{ .integer = id }, .{ .text = body } },
    }}) == .ok);
}

fn scanVersion(store: *journal.Store, source: []const u8, id: i64) !i64 {
    var sql_buf: [160]u8 = undefined;
    const sql = try std.fmt.bufPrint(&sql_buf, "SELECT COALESCE(MAX(scan_version), -1) AS n FROM dream_state WHERE source_type = '{s}' AND source_id = {d};", .{ source, id });
    return store.countDataRows(sql);
}

/// A job as the names step leaves it, with names found in `window`.
fn namesJob(store: *journal.Store, id: i64, reply: []const u8, window: []const u8) !Job {
    const names = try topics.parseNames(std.testing.allocator, reply, window);
    return .{
        .kind = .item,
        .source = .entry,
        .source_id = id,
        .scan_names = true,
        .source_updated_at = try store.sourceUpdatedAt(.entry, id),
        .mentioned_on = try std.testing.allocator.dupe(u8, "2026-09-01"),
        .names = names,
    };
}

test "the names step needs the summary model and not the embedding model, and only when there are words to read" {
    const reads = Job{
        .kind = .item,
        .source = .conversation,
        .scan_names = true,
        .text = @constCast("User: Priya called.\n\nSage: Glad to hear it."),
        .user_text = @constCast("User: Priya called."),
    };
    try std.testing.expect(needsNamesCall(&reads));
    try std.testing.expect(itemNeedsSummaryModel(&reads));
    try std.testing.expect(!itemNeedsEmbeddingModel(&reads));

    // A chat of Sage's lines alone has nothing of the user's to read.
    const quiet = Job{
        .kind = .item,
        .source = .conversation,
        .scan_names = true,
        .text = @constCast("Sage: Hello."),
    };
    try std.testing.expect(!needsNamesCall(&quiet));
    try std.testing.expect(!itemNeedsSummaryModel(&quiet));

    // A build with memory off never sets the flag.
    const off = Job{ .kind = .item, .source = .entry, .text = @constCast("Priya called.") };
    try std.testing.expect(!needsNamesCall(&off));
    try std.testing.expect(!itemNeedsSummaryModel(&off));
}

test "a names-only item writes its mentions and leaves the source's memories alone" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "Lunch with Priya.");
    const facts = [_]journal.NewFact{.{ .kind = "profile", .subject = "user", .fact = "Keeps a journal", .embedding = null }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &.{}, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(true));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    var job = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya.");
    defer {
        std.testing.allocator.free(job.source_updated_at);
        std.testing.allocator.free(job.mentioned_on);
        job.names.deinit(std.testing.allocator);
    }
    const written = try writeItem(&store, &job);
    try std.testing.expectEqual(@as(usize, 0), written.facts);
    try std.testing.expectEqual(@as(usize, 0), written.events);

    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Priya' AND kind = 'person';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE source_type = 'entry' AND source_id = 1 AND mentioned_on = '2026-09-01';"));
    try std.testing.expectEqual(@as(i64, 1), try scanVersion(&store, "entry", 1));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
    // The profile line from the earlier extraction is still there.
    var profile_out: [1024]u8 = undefined;
    var profile_writer = std.Io.Writer.fixed(&profile_out);
    try store.listProfile(journal.profile_recall_limit, &profile_writer);
    try std.testing.expect(std.mem.indexOf(u8, profile_writer.buffered(), "Keeps a journal") != null);
}

test "an item whose source changed during the job drops its names and stays pending for them" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "Lunch with Priya.");
    try store.markDreamed(.entry, 1);

    var job = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya.");
    defer {
        std.testing.allocator.free(job.source_updated_at);
        std.testing.allocator.free(job.mentioned_on);
        job.names.deinit(std.testing.allocator);
    }
    // A save moves updated_at while the model works. Its time here is older
    // than the source's Dream mark, so only the names keep the source pending.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2026-09-01T11:00:00.000Z' WHERE id = 1;" }}) == .ok);
    _ = try writeItem(&store, &job);

    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_mention;"));
    try std.testing.expectEqual(@as(i64, 0), try scanVersion(&store, "entry", 1));
    const pending = try store.listPendingDream(true);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 1), pending.len);
    try std.testing.expect(pending[0].needs_names);
    try std.testing.expect(!pending[0].needs_memory_extraction);
}

test "a save while a names-only item runs leaves the source pending for its memories too" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "Lunch with Priya.");
    // Dreamed after it was written, so only its names are due.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO dream_state (source_type, source_id, dreamed_at) VALUES ('entry', 1, '2026-09-01T10:30:00.000Z');" }}) == .ok);
    {
        const listed = try store.listPendingDream(true);
        defer store.allocator.free(listed);
        try std.testing.expectEqual(@as(usize, 1), listed.len);
        try std.testing.expect(listed[0].needs_names);
        try std.testing.expect(!listed[0].needs_memory_extraction);
    }

    var job = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya.");
    defer {
        std.testing.allocator.free(job.source_updated_at);
        std.testing.allocator.free(job.mentioned_on);
        job.names.deinit(std.testing.allocator);
    }
    // The entry is saved while the model reads it, after its last Dream.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2026-09-01T11:00:00.000Z' WHERE id = 1;" }}) == .ok);
    _ = try writeItem(&store, &job);

    // The save is newer than anything the job read, so the next Dream extracts
    // its memories as well as its names.
    const pending = try store.listPendingDream(true);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 1), pending.len);
    try std.testing.expect(pending[0].needs_memory_extraction);
    try std.testing.expect(pending[0].needs_names);
}

test "a names write that fails sends the source back to unread" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "Lunch with Priya.");
    try store.markDreamed(.entry, 1);
    var first = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya.");
    defer {
        std.testing.allocator.free(first.source_updated_at);
        std.testing.allocator.free(first.mentioned_on);
        first.names.deinit(std.testing.allocator);
    }
    _ = try writeItem(&store, &first);
    try std.testing.expectEqual(@as(i64, 1), try scanVersion(&store, "entry", 1));

    // A day that is not text the store accepts fails the write.
    var second = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya.");
    defer {
        std.testing.allocator.free(second.source_updated_at);
        std.testing.allocator.free(second.mentioned_on);
        second.names.deinit(std.testing.allocator);
    }
    std.testing.allocator.free(second.mentioned_on);
    second.mentioned_on = try std.testing.allocator.dupe(u8, "\xff\xfe");
    try std.testing.expectError(error.SqliteWriteFailed, writeItem(&store, &second));
    // The old mentions are still there, and the source is read again.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention;"));
    try std.testing.expectEqual(@as(i64, 0), try scanVersion(&store, "entry", 1));
}

test "a source with no words of the user's ends its names step with no mentions, and only in a memory build" {
    var store = try namesTestStore();
    defer store.deinit();
    // An entry with an empty body, and a chat with no message text.
    try addWordlessEntry(&store, 1, "");
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (1, 'Chat', '');" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{\"type\":\"actions.requested\",\"data\":{\"actions\":[]}}');" },
        // A chat of Sage's lines alone, which has text and nothing else to do.
        .{ .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (2, 'Chat', '');" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (2, 0, '{\"type\":\"message.completed\",\"data\":{\"message\":\"Hello.\"}}');" },
        .{ .sql = "INSERT INTO chat_index_skip (conversation_id) VALUES (2);" },
        .{ .sql = "INSERT INTO chat_summary (conversation_id, summary, embedding, model, embed_model) VALUES (2, 'Hello.', x'00', 'm', 'e');" },
    }) == .ok);
    try store.markDreamed(.entry, 1);
    try store.markDreamed(.conversation, 1);
    try store.markDreamed(.conversation, 2);

    var queue: Queue = .{};
    var runner: Runner = .{};
    var host: Host = .{
        .store = &store,
        .io = std.testing.io,
        .queue = &queue,
        .runner = &runner,
        .services = .{},
        .runtime = null,
    };

    // With memory off, the sources are skipped and the names stay unread.
    const sources = [_]journal.DreamItem{
        .{ .source = .entry, .id = 1, .needs_memory_extraction = false, .needs_names = true },
        .{ .source = .conversation, .id = 1, .needs_memory_extraction = false, .needs_names = true },
        .{ .source = .conversation, .id = 2, .needs_memory_extraction = false, .needs_names = true },
    };
    for (sources) |item| try std.testing.expectEqual(SpawnResult.skipped, spawnItem(host, item));
    try std.testing.expectEqual(@as(i64, 0), try scanVersion(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try scanVersion(&store, "conversation", 1));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    // With memory on, each is read with nothing to find, and none is pending.
    host.memory_enabled = true;
    try std.testing.expectEqual(@as(usize, 3), try store.countPendingDream(true));
    for (sources) |item| try std.testing.expectEqual(SpawnResult.skipped, spawnItem(host, item));
    try std.testing.expectEqual(@as(i64, 1), try scanVersion(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try scanVersion(&store, "conversation", 1));
    try std.testing.expectEqual(@as(i64, 1), try scanVersion(&store, "conversation", 2));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
}

test "a memory-build Dream run reads the names of sources it needs no model for and finishes" {
    var store = try namesTestStore();
    defer store.deinit();
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5) INSERT INTO chat_conversation (id, title, events) SELECT i, 'Chat', '' FROM n;" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) SELECT id, 0, '{\"type\":\"actions.requested\",\"data\":{\"actions\":[]}}' FROM chat_conversation;" },
        .{ .sql = "INSERT INTO dream_state (source_type, source_id, dreamed_at) SELECT 'conversation', id, '2999-01-01T00:00:00.000Z' FROM chat_conversation;" },
        .{ .sql = "INSERT INTO chat_index_skip (conversation_id) SELECT id FROM chat_conversation;" },
    }) == .ok);
    // They are dreamed already. In a build with memory off, none is pending, and
    // the sidebar dot stays clear.
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));
    try std.testing.expectEqual(@as(usize, 5), try store.countPendingDream(true));

    var queue: Queue = .{};
    var runner: Runner = .{ .running = true };
    const host: Host = .{
        .store = &store,
        .io = std.testing.io,
        .queue = &queue,
        .runner = &runner,
        .services = .{},
        .runtime = null,
        .memory_enabled = true,
    };
    runner.items = try store.listPendingDream(true);
    runner.total = runner.items.len;
    processNext(host);
    try std.testing.expect(!runner.running);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
}
