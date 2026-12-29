const std = @import("std");
const native_sdk = @import("native_sdk");
const journal = @import("journal.zig");
const ollama = @import("ollama.zig");
const topics = @import("topics.zig");

const status_timeout_ms = 10_000;
/// Each embedding call's limit. Embedding never thinks, so a call that takes
/// this long is stuck. The summary model's calls have no time limit, because
/// they think first and a slow Mac takes longer. `ollama.zig` caps the length of
/// their replies instead, and a stop ends them.
const embed_timeout_ms = 120_000;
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

/// The epoch of the run that is going, which a worker thread reads. The loop
/// thread moves it with `Runner.epoch` whenever it stops a run, so a worker sees
/// a lock or a wipe between its model calls and stops calling the model.
var live_epoch = std.atomic.Value(u64).init(0);

pub const Runner = struct {
    checking: bool = false,
    running: bool = false,
    done: usize = 0,
    total: usize = 0,
    /// Topics Dream made, and lines it saved, in this run.
    topics: usize = 0,
    lines: usize = 0,
    failures: usize = 0,
    generation: u64 = 0,
    epoch: u64 = 0,
    items: []journal.DreamItem = &.{},
    next_index: usize = 0,
    /// A run reads the sources first, then turns the mentions of topics that have
    /// a page into lines.
    phase: Phase = .sources,
    line_items: []journal.LineItem = &.{},
    line_next: usize = 0,
    in_flight: bool = false,
    start_responder: ?native_sdk.bridge.AsyncResponder = null,
    start_request_id: []u8 = &.{},

    pub const Phase = enum { sources, lines };

    pub fn busy(self: *const Runner) bool {
        return self.checking or self.running;
    }

    /// Stop whatever is going: a job that finishes later is dropped, and a worker
    /// that has not made its next model call does not make it.
    fn bumpEpoch(self: *Runner) void {
        self.epoch += 1;
        live_epoch.store(self.epoch, .release);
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
    /// A chat's User messages alone, which the names step and the About you step
    /// read. Empty for an entry, which they read from `text`.
    user_text: []u8 = &.{},
    recent_text: []u8 = &.{},
    need_embed: bool = false,
    need_summary: bool = false,
    need_title: bool = false,
    /// A memory build's names step: read the names in what the user wrote, and
    /// write which topics this source mentions. A source with no words of the
    /// user's has nothing to read and still writes, so it ends with no mentions.
    scan_names: bool = false,
    /// A memory build's About you step: list what the user's own words say about
    /// the writer. As with names, a source with no words still writes, and ends
    /// with no support for any line.
    scan_about: bool = false,
    /// The local day of each User message of a chat, as spans of `user_text`.
    user_days: []topics.DaySpan = &.{},
    /// Everything a lines call builds lives here: the excerpt, the names, the
    /// lines the model gave, and their vectors. One `deinit` frees it.
    line_arena: ?std.heap.ArenaAllocator = null,
    line_topic: i64 = 0,
    line_version: i64 = 0,
    line_label: []const u8 = "",
    line_names: []const []const u8 = &.{},
    line_input: topics.Input = .{ .text = "", .pieces = &.{}, .days = .{} },
    /// The lines that passed the checks, and one vector for each.
    found_lines: []topics.FoundLine = &.{},
    found_vectors: [][]f32 = &.{},
    /// The source's `updated_at` from before its text was read. If a save has
    /// moved it by the time the job is done, nothing the job made is written.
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
    names: topics.Names = .{},
    model_name: []const u8 = "",
    summary_model_name: []const u8 = "",
    /// How the summary model's calls ask it to think, from `/api/show`.
    think: ollama.Think = .model_default,
    err: ?anyerror = null,
    generation: u64 = 0,

    const Kind = enum { status, item, lines };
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
    runner.bumpEpoch();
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
    runner.bumpEpoch();
    if (runner.start_responder != null) {
        failStart(host, message);
        resetRunner(host);
        return;
    }
    finish(host, false, message);
}

/// What a run that Stop Dream ended reports. Items it finished stay saved, and
/// the next Dream does the rest.
pub const stopped_message = "Dream stopped.";

/// Stop Dream from the stop dialog. The call in flight ends, because its watch
/// sees the epoch move, and its item stays pending. False when no run is going.
pub fn stop(host: Host) bool {
    if (!host.runner.busy()) return false;
    abort(host, stopped_message);
    return true;
}

/// Stop a running Dream without a window event. Used when Delete All Data
/// already tells the user the journal was wiped.
pub fn abortSilent(host: Host) void {
    const runner = host.runner;
    if (!runner.busy()) return;
    runner.bumpEpoch();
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

/// The text the names step and the About you step read. An entry is read whole.
/// A chat is read for what the user said, not for what Sage said back: Sage
/// repeats what it recalled, and reading that would name the same people again
/// and say the same lines again with the chat as their source.
fn userWords(job: *const Job) []const u8 {
    return switch (job.source) {
        .entry => job.text,
        .conversation => job.user_text,
    };
}

/// Whether the names step has words to send to the model. A source with none
/// still writes its mentions, which come out empty, and needs no model for it.
fn needsNamesCall(job: *const Job) bool {
    return job.scan_names and std.mem.trim(u8, userWords(job), " \t\r\n").len > 0;
}

/// Whether the About you step has words to send to the model. A source with none
/// still writes, and ends with no support for any line, and needs no model for it.
fn needsAboutCall(job: *const Job) bool {
    return job.scan_about and std.mem.trim(u8, userWords(job), " \t\r\n").len > 0;
}

fn itemNeedsSummaryModel(job: *const Job) bool {
    return job.need_summary or job.need_title or needsNamesCall(job) or needsAboutCall(job);
}

fn itemNeedsEmbeddingModel(job: *const Job) bool {
    return job.need_embed or job.need_summary or needsAboutCall(job);
}

/// Asks, before each model call of a worker, whether the run was stopped.
fn jobCancel(job: *const Job) topics.Cancel {
    return .{ .epoch = &live_epoch, .expected = job.epoch };
}

/// The arena for what a job builds for lines. Made on first use.
fn jobArena(allocator: std.mem.Allocator, job: *Job) std.mem.Allocator {
    if (job.line_arena == null) job.line_arena = std.heap.ArenaAllocator.init(allocator);
    return job.line_arena.?.allocator();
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
        if (itemNeedsSummaryModel(job)) job.think = summaryThink(io, allocator, job.summary_model_name);
        runItemPhases(io, allocator, job) catch |err| {
            job.err = err;
        };
    }
    queue.push(io, job);
    services.wake() catch {};
}

/// Dream thinks whenever the summary model can. A model `/api/show` cannot
/// read gets no `think` field, which Ollama accepts from any model.
fn summaryThink(io: std.Io, allocator: std.mem.Allocator, model_name: []const u8) ollama.Think {
    var show_abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&show_abort, status_timeout_ms);
    defer ollama.finishWatchdog(&show_abort, watchdog);
    const info = ollama.showModel(io, allocator, model_name, &show_abort) catch return .model_default;
    return ollama.dreamThink(info);
}

fn runItemPhases(io: std.Io, allocator: std.mem.Allocator, job: *Job) !void {
    const cancel = jobCancel(job);
    if (job.need_embed) {
        switch (job.source) {
            .entry => {
                const chunks = try ollama.chunkText(allocator, job.text);
                job.chunks = chunks;
                if (chunks.len > 0) {
                    job.vectors = try ollama.embedInBatches(io, allocator, chunks, job.model_name, .document, embed_chunks_per_call, embed_timeout_ms);
                }
            },
            .conversation => {
                const texts = try job.chat_batch.texts(allocator);
                defer allocator.free(texts);
                job.vectors = try ollama.embedInBatches(io, allocator, texts, job.model_name, .document, journal.chat_index_batch_messages, embed_timeout_ms);
            },
        }
    }

    if (job.need_summary) {
        if (cancel.stopped()) return error.DreamStopped;
        var summarize_abort: ollama.Abort = .{ .io = io };
        const summarize_watch = ollama.startStopWatch(&summarize_abort, cancel);
        const summary = switch (job.source) {
            .entry => ollama.summarize(io, allocator, job.text, job.summary_model_name, job.think, &summarize_abort),
            .conversation => ollama.summarizeChat(io, allocator, job.text, job.summary_model_name, job.think, &summarize_abort),
        };
        ollama.finishWatchdog(&summarize_abort, summarize_watch);
        if (cancel.stopped()) {
            if (summary) |value| allocator.free(value) else |_| {}
            return error.DreamStopped;
        }
        job.summary = try summary;
        const chunks = [_][]const u8{job.summary};
        var embed_abort: ollama.Abort = .{ .io = io };
        const embed_watchdog = ollama.startWatchdog(&embed_abort, embed_timeout_ms);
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

    if (job.need_title) {
        const trimmed_recent = std.mem.trim(u8, job.recent_text, " \t\r\n");
        if (trimmed_recent.len > 0 and !cancel.stopped()) {
            var title_abort: ollama.Abort = .{ .io = io };
            const title_watch = ollama.startStopWatch(&title_abort, cancel);
            const titled = ollama.titleChat(io, allocator, job.recent_text, job.summary_model_name, job.think, &title_abort);
            ollama.finishWatchdog(&title_abort, title_watch);
            if (titled) |value| {
                job.title = value;
            } else |_| {}
        }
    }

    if (needsNamesCall(job)) {
        job.names = try topics.findNames(io, allocator, userWords(job), job.summary_model_name, job.think, cancel);
    }

    if (needsAboutCall(job)) try findAbout(io, allocator, job, cancel);
}

/// The About you step: what the user's own words say about the writer, as lines
/// that passed the checks, with a vector for each. The lines and vectors live in
/// the job's arena.
fn findAbout(io: std.Io, allocator: std.mem.Allocator, job: *Job, cancel: topics.Cancel) !void {
    const arena = jobArena(allocator, job);
    const days: topics.Days = .{
        .spans = job.user_days,
        .fallback = if (job.source == .entry) job.source_date else job.mentioned_on,
    };
    job.found_lines = try topics.findAboutLines(io, arena, userWords(job), days, job.source_date, job.summary_model_name, job.think, cancel);
    job.found_vectors = try embedFound(io, arena, job.found_lines, job.model_name, cancel);
}

/// One vector for each line, made as a stored passage. The vectors live in
/// `arena`.
fn embedFound(io: std.Io, arena: std.mem.Allocator, found: []const topics.FoundLine, model_name: []const u8, cancel: topics.Cancel) ![][]f32 {
    if (found.len == 0) return &.{};
    if (cancel.stopped()) return error.DreamStopped;
    const texts = try arena.alloc([]const u8, found.len);
    for (found, texts) |line, *slot| slot.* = line.text;
    return ollama.embedInBatches(io, arena, texts, model_name, .document, embed_chunks_per_call, embed_timeout_ms);
}

/// A worker for one mention's lines: the model lists lines from the topic's
/// excerpt of one source, code checks them, and the lines are embedded for the
/// write.
fn runLinesJob(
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
    } else if (!status.summary_pulled or status.summary_model_name.len == 0) {
        job.err = error.SummaryModelNotPulled;
        freeStatusNames(allocator, status);
    } else if (!status.embed_pulled or status.embed_model_name.len == 0) {
        job.err = error.ModelNotPulled;
        freeStatusNames(allocator, status);
    } else {
        job.model_name = status.embed_model_name;
        job.summary_model_name = status.summary_model_name;
        job.think = summaryThink(io, allocator, job.summary_model_name);
        runLinePhases(io, job) catch |err| {
            job.err = err;
        };
    }
    queue.push(io, job);
    services.wake() catch {};
}

fn runLinePhases(io: std.Io, job: *Job) !void {
    const arena = job.line_arena.?.allocator();
    const cancel = jobCancel(job);
    job.found_lines = try topics.findTopicLines(
        io,
        arena,
        job.line_input,
        job.line_label,
        job.line_names,
        job.source_date,
        job.summary_model_name,
        job.think,
        cancel,
    );
    job.found_vectors = try embedFound(io, arena, job.found_lines, job.model_name, cancel);
}

fn complete(host: Host, job: *Job) void {
    const allocator = host.allocator();
    defer destroyJob(allocator, job);
    if (job.epoch != host.runner.epoch) return;
    switch (job.kind) {
        .status => completeStatus(host, job),
        .item => completeItem(host, job),
        .lines => completeLines(host, job),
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
    runner.topics = 0;
    runner.lines = 0;
    runner.failures = 0;
    runner.next_index = 0;
    runner.phase = .sources;
    runner.line_items = &.{};
    runner.line_next = 0;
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
        runner.topics += written.topics;
        runner.lines += written.lines;
    }
    runner.done += 1;
    emitProgress(host);
    processNext(host);
}

/// A lines job came back. The write is dropped, and the mention stays pending, if
/// the source was saved, the topic was edited or hidden, or the data was deleted
/// while the model read. A lock or a delete drops the job before this.
fn completeLines(host: Host, job: *Job) void {
    const runner = host.runner;
    runner.in_flight = false;
    if (!runner.running) return;
    if (job.generation != host.store.data_generation) {
        abort(host, "Journal data was deleted.");
        return;
    }
    if (job.err) |_| {
        runner.failures += 1;
    } else if (writeLines(host.store, job)) |written| {
        runner.lines += written;
    } else |_| {
        runner.failures += 1;
    }
    runner.done += 1;
    emitProgress(host);
    processNext(host);
}

/// Write one mention's lines. Returns how many new lines it made.
fn writeLines(store: *journal.Store, job: *Job) !usize {
    const candidates = try lineCandidates(store.allocator, job.found_lines, job.found_vectors);
    defer store.allocator.free(candidates);
    const written = try store.replaceLines(
        .{ .topic = .{ .id = job.line_topic, .version = job.line_version } },
        job.source,
        job.source_id,
        job.source_updated_at,
        candidates,
    );
    return written.inserted;
}

/// The sentences that passed the checks, with their vectors, as the store writes
/// them. A sentence with no vector, which a reply of the wrong length leaves, is
/// left out. Caller frees the slice.
fn lineCandidates(allocator: std.mem.Allocator, found: []const topics.FoundLine, vectors: []const []f32) ![]journal.LineCandidate {
    const candidates = try allocator.alloc(journal.LineCandidate, found.len);
    var count: usize = 0;
    errdefer allocator.free(candidates);
    for (found, 0..) |line, index| {
        if (index >= vectors.len) break;
        candidates[count] = .{ .text = line.text, .said_on = line.said_on, .vector = vectors[index] };
        count += 1;
    }
    return allocator.realloc(candidates, count);
}

fn processNext(host: Host) void {
    const runner = host.runner;
    while (runner.running and !runner.in_flight) {
        if (runner.phase == .sources) {
            if (runner.next_index >= runner.items.len) {
                const listed_more = listNextBatch(host) catch {
                    finish(host, false, "Could not look up what to dream.");
                    return;
                };
                if (listed_more) {
                    emitProgress(host);
                    continue;
                }
                // The sources are read. Now the lines of the mentions they made.
                startLinePhase(host) catch {
                    finish(host, false, "Could not look up what to dream.");
                    return;
                };
                emitProgress(host);
                continue;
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
            continue;
        }

        if (runner.line_next >= runner.line_items.len) {
            const listed_more = listNextLineBatch(host) catch {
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
        const item = runner.line_items[runner.line_next];
        runner.line_next += 1;
        switch (spawnLines(host, item)) {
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

/// Move on to the mentions whose lines are due. The sources may have made new
/// topics and new mentions, so the work is listed now, and the total grows to
/// hold it.
fn startLinePhase(host: Host) !void {
    const runner = host.runner;
    runner.phase = .lines;
    runner.line_next = 0;
    runner.line_items = try host.store.listPendingLines(host.memory_enabled);
    if (runner.line_items.len == 0) return;
    const pending = try host.store.countPendingLines(host.memory_enabled);
    runner.total = @max(runner.total, runner.done + @max(pending, runner.line_items.len));
}

/// As `listNextBatch`, for mentions.
fn listNextLineBatch(host: Host) !bool {
    const runner = host.runner;
    if (runner.line_items.len < journal.dream_pending_limit) return false;
    const allocator = host.allocator();
    const next = try host.store.listPendingLinesAfter(runner.line_items[runner.line_items.len - 1], host.memory_enabled);
    if (next.len == 0) {
        allocator.free(next);
        return false;
    }
    allocator.free(runner.line_items);
    runner.line_items = next;
    runner.line_next = 0;
    runner.total = @max(runner.total, runner.done + next.len);
    return true;
}

fn spawnItem(host: Host, item: journal.DreamItem) SpawnResult {
    const services = host.services orelse return .failed;
    const allocator = host.allocator();
    var text: []u8 = &.{};
    var user_text: []u8 = &.{};
    var user_days: []topics.DaySpan = &.{};
    var date: []u8 = &.{};
    var recent: []u8 = &.{};
    var need_embed = false;
    var need_summary = false;
    var need_title = false;
    const scan_names = host.memory_enabled and item.needs_names;
    const scan_about = host.memory_enabled and item.needs_about;
    const reads_topics = scan_names or scan_about;

    // A job writes only if the source has not changed since its text was read,
    // so the time is read first.
    const updated_at = host.store.sourceUpdatedAt(item.source, item.id) catch |err| switch (err) {
        error.NotFound => return .skipped,
        else => return .failed,
    };
    var mentioned_on: []u8 = &.{};
    var handed_off = false;
    defer if (!handed_off) {
        allocator.free(updated_at);
        if (mentioned_on.len > 0) allocator.free(mentioned_on);
    };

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
            if (reads_topics) {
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
            user_days = loaded.user_days;
            date = loaded.date;
            recent = loaded.recent;
            if (reads_topics) {
                mentioned_on = loaded.mentioned_on;
            } else {
                allocator.free(loaded.mentioned_on);
            }
            need_title = item.needs_memory_extraction and !loaded.title_locked;
            need_embed = host.store.chatIndexDue(item.id) catch {
                freeLoaded(allocator, text, user_text, user_days, date, recent);
                return .failed;
            };
            need_summary = host.store.chatSummaryStale(item.id) catch {
                freeLoaded(allocator, text, user_text, user_days, date, recent);
                return .failed;
            };
        },
    }

    const trimmed = std.mem.trim(u8, text, " \t\r\n");
    if (trimmed.len == 0) {
        freeLoaded(allocator, text, user_text, user_days, date, recent);
        switch (item.source) {
            .entry => host.store.clearEntryIndex(item.id) catch return .failed,
            .conversation => host.store.markChatIndexSkipped(item.id) catch return .failed,
        }
        host.store.markDreamed(item.source, item.id) catch return .failed;
        if (scan_names) writeNoNames(host.store, item, updated_at, mentioned_on) catch return .failed;
        if (scan_about) writeNoAbout(host.store, item, updated_at) catch return .failed;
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
            freeLoaded(allocator, text, user_text, user_days, date, recent);
            return .failed;
        };
        // Every message already has a row, so only the index state is behind.
        if (chat_batch.messages.len == 0) {
            defer chat_batch.deinit(allocator);
            _ = host.store.addChatMessageEmbeddings(item.id, chat_batch, &.{}, "") catch {
                freeLoaded(allocator, text, user_text, user_days, date, recent);
                return .failed;
            };
            need_embed = false;
        }
    }

    // A source with nothing the model must read, and no other work, ends here.
    // Its names step, if it has one, has no words to read and writes no mentions.
    const reads_names_text = std.mem.trim(u8, switch (item.source) {
        .entry => text,
        .conversation => user_text,
    }, " \t\r\n").len > 0;
    const reads_names = scan_names and reads_names_text;
    const reads_about = scan_about and reads_names_text;
    if (!need_embed and !need_summary and !need_title and !reads_names and !reads_about) {
        freeLoaded(allocator, text, user_text, user_days, date, recent);
        host.store.markDreamed(item.source, item.id) catch return .failed;
        if (scan_names) writeNoNames(host.store, item, updated_at, mentioned_on) catch return .failed;
        if (scan_about) writeNoAbout(host.store, item, updated_at) catch return .failed;
        return .skipped;
    }

    const job = allocator.create(Job) catch {
        chat_batch.deinit(allocator);
        freeLoaded(allocator, text, user_text, user_days, date, recent);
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
        .scan_names = scan_names,
        .scan_about = scan_about,
        .user_days = user_days,
        .source_updated_at = updated_at,
        .mentioned_on = mentioned_on,
        .generation = host.runner.generation,
    };
    live_epoch.store(host.runner.epoch, .release);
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

/// Start the lines job for one mention. On the loop thread it reads the topic and
/// the source's words, builds the topic's excerpt, and hands the model call to a
/// worker. A mention with nothing to read, its topic hidden or gone, or its source
/// gone, needs no model:
///
/// - A source or topic that is gone is skipped, and the mention is not pending.
/// - An excerpt with no words, because no paragraph names the topic, is marked
///   read, with no lines, so the mention is not pending forever.
fn spawnLines(host: Host, item: journal.LineItem) SpawnResult {
    const services = host.services orelse return .failed;
    const allocator = host.allocator();
    const store = host.store;

    const updated_at = store.sourceUpdatedAt(item.source, item.id) catch |err| switch (err) {
        error.NotFound => return .skipped,
        else => return .failed,
    };
    var handed_off = false;
    defer if (!handed_off) allocator.free(updated_at);

    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer if (!handed_off) arena_state.deinit();
    const arena = arena_state.allocator();

    const head = (store.lineHead(arena, item) catch return .failed) orelse return .skipped;

    // The source's own words, and the day each was written.
    var days: topics.Days = .{ .fallback = head.mentioned_on };
    var source_date: []const u8 = head.mentioned_on;
    var user_text: []const u8 = "";
    switch (item.source) {
        .entry => {
            const loaded = store.loadBody(item.id) catch |err| switch (err) {
                error.NotFound => return .skipped,
                else => return .failed,
            };
            defer allocator.free(loaded.format);
            defer allocator.free(loaded.body);
            const plain = ollama.extractPlainText(arena, loaded.body, loaded.format) catch return .failed;
            user_text = plain;
            const date = store.entryDate(item.id) catch |err| switch (err) {
                error.NotFound => return .skipped,
                else => return .failed,
            };
            defer allocator.free(date);
            source_date = arena.dupe(u8, date) catch return .failed;
            days.fallback = source_date;
        },
        .conversation => {
            const loaded = store.loadConversationText(item.id) catch |err| switch (err) {
                error.NotFound => return .skipped,
                else => return .failed,
            };
            defer allocator.free(loaded.text);
            defer allocator.free(loaded.recent);
            defer allocator.free(loaded.mentioned_on);
            defer allocator.free(loaded.user_days);
            defer allocator.free(loaded.user_text);
            defer allocator.free(loaded.date);
            user_text = arena.dupe(u8, loaded.user_text) catch return .failed;
            days.spans = arena.dupe(topics.DaySpan, loaded.user_days) catch return .failed;
            source_date = arena.dupe(u8, loaded.date) catch return .failed;
        },
    }

    const names = arena.alloc([]const u8, head.others.len + 1) catch return .failed;
    names[0] = head.name;
    @memcpy(names[1..], head.others);
    const input = topics.buildExcerpt(arena, user_text, names, days, topics.max_excerpt_bytes) catch return .failed;
    const scope: journal.LineScope = .{ .topic = .{ .id = item.topic_id, .version = head.version } };
    if (std.mem.trim(u8, input.text, " \t\r\n").len == 0) {
        // No paragraph names the topic, so there is nothing for a model to read.
        const written = store.replaceLines(scope, item.source, item.id, updated_at, &.{}) catch return .failed;
        _ = written;
        return .skipped;
    }
    const label = topics.topicLabel(arena, head.name, head.others) catch return .failed;

    const job = allocator.create(Job) catch return .failed;
    job.* = .{
        .kind = .lines,
        .epoch = host.runner.epoch,
        .source = item.source,
        .source_id = item.id,
        .source_date = allocator.dupe(u8, source_date) catch {
            allocator.destroy(job);
            return .failed;
        },
        .source_updated_at = updated_at,
        .line_arena = arena_state,
        .line_topic = item.topic_id,
        .line_version = head.version,
        .line_label = label,
        .line_names = names,
        .line_input = input,
        .generation = host.runner.generation,
    };
    handed_off = true;
    live_epoch.store(host.runner.epoch, .release);
    host.runner.in_flight = true;
    const thread = std.Thread.spawn(.{}, runLinesJob, .{ host.io, allocator, host.queue, services, job, host.models }) catch {
        host.runner.in_flight = false;
        destroyJob(allocator, job);
        return .failed;
    };
    thread.detach();
    return .spawned;
}

/// Mark a source read by the About you step when it has no words to read: write
/// no lines, and drop the support it gave. A save since its time was read leaves
/// it pending.
fn writeNoAbout(store: *journal.Store, item: journal.DreamItem, updated_at: []const u8) !void {
    const written = try store.replaceLines(.about, item.source, item.id, updated_at, &.{});
    if (written.outcome == .stale) try store.resetAbout(item.source, item.id);
}

fn freeLoaded(allocator: std.mem.Allocator, text: []u8, user_text: []u8, user_days: []topics.DaySpan, date: []u8, recent: []u8) void {
    if (text.len > 0) allocator.free(text);
    if (user_text.len > 0) allocator.free(user_text);
    if (user_days.len > 0) allocator.free(user_days);
    if (date.len > 0) allocator.free(date);
    if (recent.len > 0) allocator.free(recent);
}

/// What one item saved: the topics the names step made, and the lines the
/// About you step made.
const Written = struct { topics: usize = 0, lines: usize = 0 };

/// Write what an item job made. When the source was saved while the model
/// worked, none of it is written: the job read text the save may have removed,
/// and a row stamped now would hide the change from the next Dream. The source
/// keeps its old Dream mark, so it stays pending.
fn writeItem(store: *journal.Store, job: *Job) !Written {
    if (!try store.sourceExists(job.source, job.source_id)) return .{};
    if (try store.sourceChangedSince(job.source, job.source_id, job.source_updated_at)) {
        // Both drop their own write, and set the source back to unread.
        _ = try writeNames(store, job);
        _ = try writeAbout(store, job);
        return .{};
    }
    if (job.source == .conversation and job.title.len > 0) {
        store.applyDreamChatTitle(job.source_id, job.title) catch {};
    }
    if (job.need_embed) {
        switch (job.source) {
            .entry => if (job.chunks.len > 0) {
                try store.replaceEmbeddings(job.source_id, job.chunks, job.vectors, job.model_name);
            },
            // A chat converted since the batch was read stays due for the next pass.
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
    var written: Written = .{};
    try store.markDreamed(job.source, job.source_id);
    // The names go in after the source is marked dreamed, so the mark is not
    // what makes a source with no mentions look finished.
    written.topics = try writeNames(store, job);
    // About you goes in last, because its mark lives on the Dream state row that
    // the mark above makes.
    written.lines = try writeAbout(store, job);
    return written;
}

/// Record which topics the source mentions. The write is dropped when the source
/// has changed since its text was read, and the source then goes back to unread,
/// since the mark of an earlier Dream can be newer than the change. A write that
/// fails does the same, so a source never keeps mentions from a text it no longer
/// holds.
fn writeNames(store: *journal.Store, job: *Job) !usize {
    if (!job.scan_names) return 0;
    const before = try store.topicLastId();
    const outcome = store.replaceMentions(job.source, job.source_id, job.source_updated_at, job.mentioned_on, job.names.items) catch |err| {
        store.resetScan(job.source, job.source_id) catch {};
        return err;
    };
    if (outcome == .stale) {
        try store.resetScan(job.source, job.source_id);
        return 0;
    }
    // A topic takes the next id, and no id is given out twice, so the ids that
    // came after `before` are the topics this write made.
    return @intCast(@max(try store.topicLastId() - before, 0));
}

/// Write the lines the About you step found. As with names, the write is dropped
/// when the source has changed since its text was read, and the source then goes
/// back to unread. A write that fails does the same. Returns how many new lines
/// it made.
fn writeAbout(store: *journal.Store, job: *Job) !usize {
    if (!job.scan_about) return 0;
    const candidates = try lineCandidates(store.allocator, job.found_lines, job.found_vectors);
    defer store.allocator.free(candidates);
    const written = store.replaceLines(.about, job.source, job.source_id, job.source_updated_at, candidates) catch |err| {
        store.resetAbout(job.source, job.source_id) catch {};
        return err;
    };
    if (written.outcome == .stale) {
        try store.resetAbout(job.source, job.source_id);
        return 0;
    }
    return written.inserted;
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
    const made = runner.topics;
    const lines = runner.lines;
    const failures = runner.failures;
    resetRunner(host);
    if (ok) {
        emitFinished(host, made, lines, failures);
    } else {
        emitFailed(host, message);
    }
}

fn resetRunner(host: Host) void {
    const runner = host.runner;
    const allocator = host.allocator();
    const epoch = runner.epoch;
    if (runner.items.len > 0) allocator.free(runner.items);
    if (runner.line_items.len > 0) allocator.free(runner.line_items);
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

fn emitFinished(host: Host, topics_made: usize, lines: usize, failures: usize) void {
    var buffer: [128]u8 = undefined;
    const payload = finishedPayload(&buffer, topics_made, lines, failures);
    host.emit("dream:finished", payload);
}

/// The `dream:finished` payload: the topics Dream made, the lines it saved, and
/// how many items failed.
fn finishedPayload(buffer: []u8, topics_made: usize, lines: usize, failures: usize) []const u8 {
    return std.fmt.bufPrint(
        buffer,
        "{{\"topics\":{d},\"lines\":{d},\"failures\":{d}}}",
        .{ topics_made, lines, failures },
    ) catch "{\"topics\":0,\"lines\":0,\"failures\":0}";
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
        error.SummaryModelNotPulled => ollama.summaryNotPulledMessage(buffer, &models.summary),
        error.ModelNotPulled => ollama.embedNotPulledMessage(buffer, &models.embed),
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
    if (job.user_days.len > 0) allocator.free(job.user_days);
    if (job.line_arena) |*arena| arena.deinit();
    job.names.deinit(allocator);
    for (job.chunks) |chunk| allocator.free(chunk);
    if (job.chunks.len > 0) allocator.free(job.chunks);
    job.chat_batch.deinit(allocator);
    for (job.vectors) |vec| allocator.free(vec);
    if (job.vectors.len > 0) allocator.free(job.vectors);
    if (job.summary.len > 0) allocator.free(job.summary);
    if (job.summary_vector.len > 0) allocator.free(job.summary_vector);
    if (job.title.len > 0) allocator.free(job.title);
    if (job.model_name.len > 0) allocator.free(job.model_name);
    if (job.summary_model_name.len > 0) allocator.free(job.summary_model_name);
    allocator.destroy(job);
}

test "the names and About you steps read an entry whole and a chat's User messages alone" {
    const chat = Job{
        .kind = .item,
        .source = .conversation,
        .text = @constCast("User: I moved to Austin.\n\nSage: You moved to Austin, and your sister lives in Boston."),
        .user_text = @constCast("User: I moved to Austin."),
    };
    try std.testing.expectEqualStrings("User: I moved to Austin.", userWords(&chat));

    const entry = Job{
        .kind = .item,
        .source = .entry,
        .text = @constCast("I moved to Austin."),
    };
    try std.testing.expectEqualStrings("I moved to Austin.", userWords(&entry));

    // A chat with no User messages gives the steps nothing to read.
    const greeting = Job{
        .kind = .item,
        .source = .conversation,
        .text = @constCast("Sage: Hello."),
    };
    try std.testing.expectEqual(@as(usize, 0), userWords(&greeting).len);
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

    // The About you step lists lines and embeds each, so it needs both models.
    const about = Job{
        .kind = .item,
        .source = .entry,
        .scan_about = true,
        .text = @constCast("I like tea."),
    };
    try std.testing.expect(itemNeedsSummaryModel(&about));
    try std.testing.expect(itemNeedsEmbeddingModel(&about));
}

test "index-only Dream repairs a summary and writes no names or lines" {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &journal.migrations);
    var db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    try journal.insertFixtureEntries(&db);
    var store = journal.Store.init(std.testing.allocator, db);
    defer store.deinit();

    const summary = try std.testing.allocator.dupe(u8, "A refreshed summary.");
    defer std.testing.allocator.free(summary);
    var vector = [_]f32{ 0.1, 0.2, 0.3 };
    const read_at = try store.sourceUpdatedAt(.entry, 1);
    defer store.allocator.free(read_at);
    var job = Job{
        .kind = .item,
        .source = .entry,
        .source_id = 1,
        .source_updated_at = read_at,
        .need_summary = true,
        .summary = summary,
        .summary_vector = &vector,
        .summary_model_name = "qwen3:8b",
        .model_name = "nomic-embed-text:v1.5",
    };
    const written = try writeItem(&store, &job);
    try std.testing.expectEqual(@as(usize, 0), written.topics);
    try std.testing.expectEqual(@as(usize, 0), written.lines);
    try std.testing.expect(!(try store.entrySummaryStale(1)));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_line;"));
}

/// Start the job for `item` and wait for its worker. No local AI runs for a test,
/// so the job comes back with nothing made, and `fillIndex` puts in what the
/// models would have. Caller frees the job with `destroyJob`.
fn spawnedJob(host: Host, item: journal.DreamItem) !*Job {
    try std.testing.expectEqual(SpawnResult.spawned, spawnItem(host, item));
    var waited_ms: usize = 0;
    while (waited_ms < 20_000) : (waited_ms += 5) {
        const jobs = host.queue.takeAll(host.io);
        defer if (jobs.len > 0) std.heap.page_allocator.free(jobs);
        if (jobs.len > 0) return jobs[0];
        std.Io.sleep(host.io, .fromMilliseconds(5), .awake) catch {};
    }
    return error.TestTimedOut;
}

/// Put a summary into `job` that repeats the text it read, and the index rows
/// for that text, as the models would have made them.
fn fillIndex(allocator: std.mem.Allocator, job: *Job) !void {
    job.err = null;
    job.model_name = try allocator.dupe(u8, "nomic-embed-text:v1.5");
    job.summary_model_name = try allocator.dupe(u8, "qwen3:8b");
    job.summary = try allocator.dupe(u8, job.text);
    job.summary_vector = try allocator.dupe(f32, &.{ 1, 0, 0 });
    if (job.source == .entry) job.chunks = try ollama.chunkText(allocator, job.text);
    const count = if (job.source == .entry) job.chunks.len else job.chat_batch.messages.len;
    job.vectors = try allocator.alloc([]f32, count);
    for (job.vectors) |*vector| vector.* = try allocator.dupe(f32, &.{ 1, 0, 0 });
}

test "an entry saved while Dream reads it keeps its old text out of the chunks and the summary, and stays pending" {
    var store = try namesTestStore();
    defer store.deinit();
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) VALUES (1, '2026-09-01', 'Entry', 'I walked. The keeper told me a secret.', 8, '2026-09-01T10:00:00.000Z');",
    }}) == .ok);
    var queue: Queue = .{};
    defer queue.jobs.deinit(std.heap.page_allocator);
    var runner: Runner = .{};
    const host = lineTestHost(&store, &queue, &runner, false);

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 1), pending.len);
    const late = try spawnedJob(host, pending[0]);
    defer destroyJob(store.allocator, late);
    try fillIndex(store.allocator, late);
    try std.testing.expectEqualStrings("I walked. The keeper told me a secret.", late.text);

    // The user takes the second sentence out while the model works.
    var output: [256]u8 = undefined;
    _ = try store.save("{\"id\":1,\"title\":\"Entry\",\"date\":\"2026-09-01\",\"format\":\"plain\",\"chunk\":\"I walked.\",\"done\":true,\"wordCount\":2}", &output);
    _ = try writeItem(&store, late);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_summary;"));
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(false));

    // The next Dream reads the new text and finishes the entry.
    const next = try spawnedJob(host, pending[0]);
    defer destroyJob(store.allocator, next);
    try fillIndex(store.allocator, next);
    _ = try writeItem(&store, next);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE chunk_text = 'I walked.';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_summary WHERE summary = 'I walked.';"));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));
}

test "Dream clears the chunks and the summary an older version left for an emptied entry" {
    var store = try namesTestStore();
    defer store.deinit();
    // What 0.6.10 left: the text is gone, and rows made from it are not.
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) VALUES (1, '2026-09-01', 'Entry', '', 0, '2026-09-01T10:00:00.000Z');",
    }}) == .ok);
    try store.replaceEmbeddings(1, &.{"The keeper told me a secret."}, &.{&.{ 1, 0, 0 }}, "nomic-embed-text:v1.5");
    try store.replaceSummary(1, "A secret from the keeper.", &.{ 1, 0, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    var queue: Queue = .{};
    defer queue.jobs.deinit(std.heap.page_allocator);
    var runner: Runner = .{};
    const host = lineTestHost(&store, &queue, &runner, false);

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 1), pending.len);
    try std.testing.expectEqual(SpawnResult.skipped, spawnItem(host, pending[0]));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_summary;"));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));
}

test "a save during a Dream leaves the chunks and the summary an entry already had" {
    var store = try namesTestStore();
    defer store.deinit();
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) VALUES (1, '2026-09-01', 'Entry', 'I walked. The keeper told me a secret.', 8, '2026-09-01T10:00:00.000Z');",
    }}) == .ok);
    var queue: Queue = .{};
    defer queue.jobs.deinit(std.heap.page_allocator);
    var runner: Runner = .{};
    const host = lineTestHost(&store, &queue, &runner, false);
    const item = journal.DreamItem{ .source = .entry, .id = 1, .needs_memory_extraction = true, .needs_names = false, .needs_about = false };
    const late = try spawnedJob(host, item);
    defer destroyJob(store.allocator, late);
    try fillIndex(store.allocator, late);

    // The page embeds the new text after the save, before Dream is done.
    var output: [256]u8 = undefined;
    _ = try store.save("{\"id\":1,\"title\":\"Entry\",\"date\":\"2026-09-01\",\"format\":\"plain\",\"chunk\":\"I walked.\",\"done\":true,\"wordCount\":2}", &output);
    try store.replaceEmbeddings(1, &.{"I walked."}, &.{&.{ 0, 1, 0 }}, "nomic-embed-text:v1.5");
    _ = try writeItem(&store, late);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE chunk_text = 'I walked.';"));
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(false));
}

test "a chat saved while Dream reads it gets no summary, title, or Dream mark from its old text" {
    var store = try namesTestStore();
    defer store.deinit();
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (id, title, events, updated_at) VALUES (1, 'Chat', '', '2026-09-01T10:00:00.000Z');" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{\"type\":\"message.received\",\"data\":{\"message\":\"I walked.\"}}');" },
    }) == .ok);
    var queue: Queue = .{};
    defer queue.jobs.deinit(std.heap.page_allocator);
    var runner: Runner = .{};
    const host = lineTestHost(&store, &queue, &runner, false);

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 1), pending.len);
    const late = try spawnedJob(host, pending[0]);
    defer destroyJob(store.allocator, late);
    try fillIndex(store.allocator, late);
    late.title = try store.allocator.dupe(u8, "An old title");

    // Another message arrives while the model works.
    var output: [256]u8 = undefined;
    _ = try store.chatSave("{\"id\":1,\"title\":\"Chat\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":null,\"thinking\":null,\"contextLength\":32768,\"baseSeq\":1,\"offset\":0,\"chunk\":\"[{\\\"type\\\":\\\"message.received\\\",\\\"data\\\":{\\\"message\\\":\\\"Then I cooked.\\\"}}]\",\"done\":true}", &output);
    _ = try writeItem(&store, late);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_summary;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM dream_state;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE title = 'Chat';"));

    // The next Dream summarizes the whole chat.
    const next = try spawnedJob(host, pending[0]);
    defer destroyJob(store.allocator, next);
    try std.testing.expect(std.mem.indexOf(u8, next.text, "Then I cooked.") != null);
    try fillIndex(store.allocator, next);
    _ = try writeItem(&store, next);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_summary WHERE summary LIKE '%Then I cooked.%';"));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));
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

test "a names-only item writes its mentions and no lines" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "Lunch with Priya.");
    try store.markDreamed(.entry, 1);
    // Only its names are due. The About you step has read it.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE dream_state SET about_version = 1 WHERE source_type = 'entry' AND source_id = 1;" }}) == .ok);
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(true));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    var job = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya.");
    defer {
        std.testing.allocator.free(job.source_updated_at);
        std.testing.allocator.free(job.mentioned_on);
        job.names.deinit(std.testing.allocator);
    }
    const written = try writeItem(&store, &job);
    try std.testing.expectEqual(@as(usize, 1), written.topics);

    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Priya' AND kind = 'person';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE source_type = 'entry' AND source_id = 1 AND mentioned_on = '2026-09-01';"));
    try std.testing.expectEqual(@as(i64, 1), try scanVersion(&store, "entry", 1));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_line;"));
}

test "a memory build's Dream item writes names and lines and no facts or events" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "Lunch with Priya. I like tea.");
    // The source has never been dreamed.
    const pending = try store.listPendingDream(true);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 1), pending.len);
    try std.testing.expect(pending[0].needs_memory_extraction and pending[0].needs_names and pending[0].needs_about);

    var job = try namesJob(&store, 1, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}", "Lunch with Priya. I like tea.");
    defer {
        std.testing.allocator.free(job.source_updated_at);
        std.testing.allocator.free(job.mentioned_on);
        job.names.deinit(std.testing.allocator);
    }
    job.scan_about = true;
    const written = try writeItem(&store, &job);
    try std.testing.expectEqual(@as(usize, 1), written.topics);

    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM semantic_fact;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM episodic_event;"));
    // The source is marked read, so nothing about it is pending.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM dream_state WHERE source_type = 'entry' AND source_id = 1 AND dreamed_at IS NOT NULL;"));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));

    // A job with no names or About you step still marks the source, and writes no memories.
    var plain = Job{ .kind = .item, .source = .entry, .source_id = 1, .source_updated_at = job.source_updated_at };
    _ = try writeItem(&store, &plain);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM semantic_fact;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM episodic_event;"));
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

    // The save is newer than anything the job read, so the next Dream reads its
    // names again.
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
        .{ .source = .entry, .id = 1, .needs_memory_extraction = false, .needs_names = true, .needs_about = true },
        .{ .source = .conversation, .id = 1, .needs_memory_extraction = false, .needs_names = true, .needs_about = true },
        .{ .source = .conversation, .id = 2, .needs_memory_extraction = false, .needs_names = true, .needs_about = true },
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

// --- The lines step and the About you step ---

/// A Dream host for a test. No local AI runs, so an item that needs a model comes
/// back with nothing made.
fn lineTestHost(store: *journal.Store, queue: *Queue, runner: *Runner, memory: bool) Host {
    return .{
        .store = store,
        .io = std.testing.io,
        .queue = queue,
        .runner = runner,
        .services = .{},
        .runtime = null,
        .memory_enabled = memory,
    };
}

/// Three entries, none of which names Priya in a paragraph, and the mentions the
/// names step would have written for them. Priya has a page.
fn insertPriyaMentions(store: *journal.Store) !void {
    for ([_]i64{ 1, 2, 3 }) |id| {
        try addWordlessEntry(store, id, "A quiet day.");
        try store.markDreamed(.entry, id);
        var buf: [32]u8 = undefined;
        const day = try std.fmt.bufPrint(&buf, "2026-09-0{d}", .{id});
        const stamp = try store.sourceUpdatedAt(.entry, id);
        defer store.allocator.free(stamp);
        _ = try store.replaceMentions(.entry, id, stamp, day, &.{.{ .name = "Priya", .kind = .person }});
        _ = try store.replaceLines(.about, .entry, id, stamp, &.{});
    }
}

test "a mention whose excerpt is empty is read with no model, so nothing is pending for ever" {
    var store = try namesTestStore();
    defer store.deinit();
    try insertPriyaMentions(&store);
    try std.testing.expectEqual(@as(usize, 3), try store.countPendingDream(true));

    var queue: Queue = .{};
    var runner: Runner = .{};
    const host = lineTestHost(&store, &queue, &runner, true);
    const due = try store.listPendingLines(true);
    defer store.allocator.free(due);
    for (due) |item| try std.testing.expectEqual(SpawnResult.skipped, spawnLines(host, item));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE lines_at IS NOT NULL;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expect(!runner.in_flight);

    // A source that is gone, or a topic that is hidden, is skipped.
    try std.testing.expectEqual(SpawnResult.skipped, spawnLines(host, .{ .topic_id = 1, .source = .entry, .id = 99 }));
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(SpawnResult.skipped, spawnLines(host, .{ .topic_id = 1, .source = .entry, .id = 1 }));
}

test "a Dream run turns the mentions of topics with a page into lines after the sources, and finishes" {
    var store = try namesTestStore();
    defer store.deinit();
    try insertPriyaMentions(&store);
    // Make them pending again, as a source read by the names step leaves them.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_mention SET lines_at = NULL;" }}) == .ok);

    var queue: Queue = .{};
    var runner: Runner = .{ .running = true };
    const host = lineTestHost(&store, &queue, &runner, true);
    runner.items = try store.listPendingDream(true);
    try std.testing.expectEqual(@as(usize, 0), runner.items.len);
    runner.total = try store.countPendingDream(true);
    try std.testing.expectEqual(@as(usize, 3), runner.total);
    processNext(host);

    // The run reached the line phase, skipped each mention, and finished.
    try std.testing.expect(!runner.running);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
}

test "the line phase grows the total to hold the work the sources made" {
    var store = try namesTestStore();
    defer store.deinit();
    try insertPriyaMentions(&store);
    var queue: Queue = .{};
    var runner: Runner = .{ .running = true, .done = 4, .total = 4 };
    const host = lineTestHost(&store, &queue, &runner, true);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_mention SET lines_at = NULL;" }}) == .ok);
    try startLinePhase(host);
    defer store.allocator.free(runner.line_items);
    try std.testing.expectEqual(Runner.Phase.lines, runner.phase);
    try std.testing.expectEqual(@as(usize, 3), runner.line_items.len);
    // Four sources were done, and three mentions wait.
    try std.testing.expectEqual(@as(usize, 7), runner.total);
}

test "a build with memory off does no line work and leaves the mentions as they are" {
    var store = try namesTestStore();
    defer store.deinit();
    try insertPriyaMentions(&store);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_mention SET lines_at = NULL;" }}) == .ok);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    var queue: Queue = .{};
    var runner: Runner = .{ .running = true };
    const host = lineTestHost(&store, &queue, &runner, false);
    processNext(host);
    try std.testing.expect(!runner.running);
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE lines_at IS NULL;"));
}

/// A lines job as the worker leaves it: one line, with its vector, in the job's
/// arena.
fn linesJobFor(store: *journal.Store, topic_id: i64, source_id: i64) !*Job {
    const allocator = store.allocator;
    const job = try allocator.create(Job);
    var arena = std.heap.ArenaAllocator.init(allocator);
    const a = arena.allocator();
    const found = try a.alloc(topics.FoundLine, 1);
    found[0] = .{ .text = "Priya runs a bakery.", .said_on = "2026-09-01" };
    const vectors = try a.alloc([]f32, 1);
    vectors[0] = try a.dupe(f32, &.{ 0, 1, 0, 0 });
    const version = try store.countDataRows("SELECT version AS n FROM topic WHERE id = 1;");
    job.* = .{
        .kind = .lines,
        .source = .entry,
        .source_id = source_id,
        .source_updated_at = try store.sourceUpdatedAt(.entry, source_id),
        .line_arena = arena,
        .line_topic = topic_id,
        .line_version = version,
        .found_lines = found,
        .found_vectors = vectors,
        .generation = store.data_generation,
    };
    return job;
}

test "a lines job writes its lines, and the write is dropped when the topic was edited since" {
    var store = try namesTestStore();
    defer store.deinit();
    try insertPriyaMentions(&store);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_mention SET lines_at = NULL;" }}) == .ok);

    const job = try linesJobFor(&store, 1, 1);
    defer destroyJob(store.allocator, job);
    try std.testing.expectEqual(@as(usize, 1), try writeLines(&store, job));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_line WHERE topic_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_line_source WHERE source_type = 'entry' AND source_id = 1 AND said_on = '2026-09-01';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE source_id = 1 AND lines_at IS NOT NULL;"));

    // The person edits the topic while the model reads the next source.
    const late = try linesJobFor(&store, 1, 2);
    defer destroyJob(store.allocator, late);
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"note\":\"Changed.\"}", &output);
    try std.testing.expectEqual(@as(usize, 0), try writeLines(&store, late));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_line_source;"));
    // That mention is still waiting for its lines.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE source_id = 2 AND lines_at IS NULL;"));
}

test "a lines job that comes back after the data was deleted stops the run and writes nothing" {
    var store = try namesTestStore();
    defer store.deinit();
    try insertPriyaMentions(&store);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_mention SET lines_at = NULL;" }}) == .ok);

    var queue: Queue = .{};
    var runner: Runner = .{ .running = true, .in_flight = true, .total = 1 };
    const host = lineTestHost(&store, &queue, &runner, true);
    const job = try linesJobFor(&store, 1, 1);
    defer destroyJob(store.allocator, job);
    // Delete all memories bumps the generation, as the Settings action does.
    var output: [256]u8 = undefined;
    _ = try store.deleteMemories(&output);
    completeLines(host, job);
    try std.testing.expect(!runner.running);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_line;"));
}

test "a stopped run is seen by the workers it had, between their model calls" {
    var store = try namesTestStore();
    defer store.deinit();
    var queue: Queue = .{};
    var runner: Runner = .{ .running = true };
    const host = lineTestHost(&store, &queue, &runner, true);
    runner.bumpEpoch();
    const job = Job{ .kind = .lines, .epoch = runner.epoch };
    try std.testing.expect(!jobCancel(&job).stopped());

    // Locking or deleting data stops the run, and a worker sees it before its
    // next call.
    abort(host, "Dream stopped because Sage locked.");
    try std.testing.expect(!runner.running);
    try std.testing.expect(jobCancel(&job).stopped());

    runner.running = true;
    runner.bumpEpoch();
    const next = Job{ .kind = .lines, .epoch = runner.epoch };
    try std.testing.expect(!jobCancel(&next).stopped());
    abortSilent(host);
    try std.testing.expect(jobCancel(&next).stopped());

    // A lock on its own, before the run knows, stops it too.
    runner.bumpEpoch();
    const third = Job{ .kind = .lines, .epoch = runner.epoch };
    try std.testing.expect(!jobCancel(&third).stopped());
    ollama.unload_after_request.store(true, .release);
    defer ollama.unload_after_request.store(false, .release);
    try std.testing.expect(jobCancel(&third).stopped());
}

test "the finish payload names the topics, the lines, and the failures" {
    var buffer: [128]u8 = undefined;
    try std.testing.expectEqualStrings("{\"topics\":2,\"lines\":9,\"failures\":1}", finishedPayload(&buffer, 2, 9, 1));
    try std.testing.expectEqualStrings("{\"topics\":0,\"lines\":0,\"failures\":0}", finishedPayload(&buffer, 0, 0, 0));
}

test "the About you step needs both models, and only when the source has the user's words" {
    const reads = Job{
        .kind = .item,
        .source = .entry,
        .scan_about = true,
        .text = @constCast("I like tea."),
    };
    try std.testing.expect(needsAboutCall(&reads));
    try std.testing.expect(itemNeedsSummaryModel(&reads));
    try std.testing.expect(itemNeedsEmbeddingModel(&reads));

    // A chat of Sage's lines alone has none of the user's, so no model is needed.
    const quiet = Job{
        .kind = .item,
        .source = .conversation,
        .scan_about = true,
        .text = @constCast("Sage: Hello."),
    };
    try std.testing.expect(!needsAboutCall(&quiet));
    try std.testing.expect(!itemNeedsSummaryModel(&quiet));
    try std.testing.expect(!itemNeedsEmbeddingModel(&quiet));

    // A build with memory off never sets the flag.
    const off = Job{ .kind = .item, .source = .entry, .text = @constCast("I like tea.") };
    try std.testing.expect(!needsAboutCall(&off));
}

test "an item with About you work and no words writes no lines and marks the source read" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "");
    try store.markDreamed(.entry, 1);
    // Its names are read, so About you is the only work it has.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE dream_state SET scan_version = 1 WHERE source_id = 1;" }}) == .ok);
    // A line the source gave once, which a re-read with no words removes.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic_line (id, topic_id, text, origin) VALUES (1, NULL, 'Likes tea.', 'dream');" },
        .{ .sql = "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES (1, 'entry', 1, '2026-09-01', 'I like tea.');" },
    }) == .ok);

    var queue: Queue = .{};
    var runner: Runner = .{};
    var host = lineTestHost(&store, &queue, &runner, false);
    const item = journal.DreamItem{ .source = .entry, .id = 1, .needs_memory_extraction = false, .needs_names = false, .needs_about = true };
    // Memory off: nothing is read.
    try std.testing.expectEqual(SpawnResult.skipped, spawnItem(host, item));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_line_source;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT about_version AS n FROM dream_state WHERE source_id = 1;"));

    host.memory_enabled = true;
    try std.testing.expectEqual(SpawnResult.skipped, spawnItem(host, item));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT about_version AS n FROM dream_state WHERE source_id = 1;"));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
}

test "an About you write is dropped, and the source goes back to unread, when the source was saved since" {
    var store = try namesTestStore();
    defer store.deinit();
    try addWordlessEntry(&store, 1, "I like tea.");
    try store.markDreamed(.entry, 1);
    const stamp = try store.sourceUpdatedAt(.entry, 1);
    var job = Job{
        .kind = .item,
        .source = .entry,
        .source_id = 1,
        .scan_about = true,
        .source_updated_at = stamp,
    };
    defer store.allocator.free(job.source_updated_at);
    // Saved while the model read.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    // The mark says it was read, which the save makes untrue.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE dream_state SET about_version = 1 WHERE source_id = 1;" }}) == .ok);
    try std.testing.expectEqual(@as(usize, 0), try writeAbout(&store, &job));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT about_version AS n FROM dream_state WHERE source_id = 1;"));
}
