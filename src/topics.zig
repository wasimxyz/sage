//! Topics: the people, places, pets, and projects that entries and chats name.
//!
//! Dream asks the summary model to list the names in what the user wrote. The
//! model reads one window of text at a time and may name what the text does not
//! hold, so code checks every name against the window it came from and keeps
//! only the ones found there. Code then matches the names to the topics Sage
//! already has and decides which are new.
//!
//! Nothing here touches SQLite. `journal.zig` reads and writes the rows, and
//! this file holds the rest: the windows, the checks, the matching, and the
//! cache of decrypted names.

const std = @import("std");
const ollama = @import("ollama.zig");
const search = @import("search.zig");

/// The version of the names step. A source whose `dream_state.scan_version` is
/// below this is pending as names-only work in a memory build. Raise it when a
/// change to the step means every source should be read again.
pub const names_version: i64 = 1;

/// A source is read in windows of at most this many bytes, split on paragraphs.
/// About 2,000 tokens, so the model reads each window whole.
pub const window_bytes: usize = 8 * 1024;
/// A source with more text than this many windows hold is read up to there.
pub const max_windows: usize = 32;
/// One source records at most this many topics, which keeps its write inside
/// the store's 64 statements.
pub const max_names: usize = 64;
/// A name longer than this is a sentence, not a name.
pub const max_name_bytes: usize = 80;

pub const Kind = enum {
    person,
    place,
    pet,
    project,

    pub fn parse(name: []const u8) ?Kind {
        inline for (@typeInfo(Kind).@"enum".fields) |field| {
            if (std.ascii.eqlIgnoreCase(name, field.name)) return @field(Kind, field.name);
        }
        return null;
    }

    pub fn sqlName(self: Kind) []const u8 {
        return @tagName(self);
    }
};

/// A name the text holds, as its window gave it. `also` holds the other names
/// the text gives the same one, each of which the text holds too.
pub const FoundName = struct {
    name: []const u8,
    kind: Kind,
    also: []const []const u8 = &.{},

    fn deinit(self: FoundName, allocator: std.mem.Allocator) void {
        allocator.free(self.name);
        for (self.also) |alias| allocator.free(alias);
        if (self.also.len > 0) allocator.free(self.also);
    }
};

pub const Names = struct {
    items: []FoundName = &.{},

    pub fn deinit(self: Names, allocator: std.mem.Allocator) void {
        for (self.items) |item| item.deinit(allocator);
        if (self.items.len > 0) allocator.free(self.items);
    }
};

// --- Windows ---

/// Cut `text` into windows of at most `max_bytes`, packed from whole
/// paragraphs. A paragraph longer than that is cut at a space, or at a
/// character boundary when it has none. Each window is a slice of `text`, so
/// the caller frees only the outer slice. Empty paragraphs make no window.
pub fn splitWindows(allocator: std.mem.Allocator, text: []const u8, max_bytes: usize) ![][]const u8 {
    var windows = std.ArrayList([]const u8).empty;
    errdefer windows.deinit(allocator);
    if (max_bytes == 0) return windows.toOwnedSlice(allocator);

    // The window under construction is text[start..end]. It is empty when
    // start == end.
    var start: usize = 0;
    var end: usize = 0;
    var at: usize = 0;
    while (at < text.len) {
        const paragraph_end = std.mem.indexOfPos(u8, text, at, "\n\n") orelse text.len;
        const paragraph = text[at..paragraph_end];
        const next = if (paragraph_end < text.len) paragraph_end + 2 else text.len;
        const paragraph_at = at;
        at = next;
        if (std.mem.trim(u8, paragraph, " \t\r\n").len == 0) continue;

        if (paragraph.len > max_bytes) {
            if (end > start) try windows.append(allocator, text[start..end]);
            start = 0;
            end = 0;
            var piece_at = paragraph_at;
            while (piece_at < paragraph_end) {
                const piece_end = cutPoint(text, piece_at, paragraph_end, max_bytes);
                if (std.mem.trim(u8, text[piece_at..piece_end], " \t\r\n").len > 0) {
                    try windows.append(allocator, text[piece_at..piece_end]);
                }
                piece_at = piece_end;
            }
            continue;
        }

        if (end == start) {
            start = paragraph_at;
            end = paragraph_end;
        } else if (paragraph_end - start > max_bytes) {
            try windows.append(allocator, text[start..end]);
            start = paragraph_at;
            end = paragraph_end;
        } else {
            end = paragraph_end;
        }
    }
    if (end > start) try windows.append(allocator, text[start..end]);
    return windows.toOwnedSlice(allocator);
}

/// Where a piece that starts at `from` ends, at most `max_bytes` on and not past
/// `limit`: at the last space or newline inside the piece, so a name is not cut
/// in two, or at a character boundary when the piece has none.
fn cutPoint(text: []const u8, from: usize, limit: usize, max_bytes: usize) usize {
    if (limit - from <= max_bytes) return limit;
    const hard = ollama.utf8SafeEnd(text[0..limit], from, max_bytes);
    var at = hard;
    while (at > from) : (at -= 1) {
        const byte = text[at - 1];
        if (byte == ' ' or byte == '\n' or byte == '\t' or byte == '\r') return at;
    }
    return if (hard > from) hard else limit;
}

// --- Names ---

/// A name as it is stored: white space collapsed and trimmed, and the marks
/// around it and a possessive cut off, so "Mom's" and "\"Mom\"" are both Mom.
/// Caller owns the result.
pub fn cleanName(allocator: std.mem.Allocator, raw: []const u8) ![]u8 {
    var collapsed = std.ArrayList(u8).empty;
    defer collapsed.deinit(allocator);
    var in_space = false;
    for (raw) |byte| {
        if (byte == ' ' or byte == '\t' or byte == '\r' or byte == '\n') {
            in_space = true;
            continue;
        }
        if (in_space and collapsed.items.len > 0) try collapsed.append(allocator, ' ');
        in_space = false;
        try collapsed.append(allocator, byte);
    }

    var text: []const u8 = collapsed.items;
    while (true) {
        const before = text.len;
        text = trimMarks(text);
        text = stripPossessive(text);
        if (text.len == before) break;
    }
    return allocator.dupe(u8, text);
}

const leading_marks = [_][]const u8{ " ", "\"", "'", "(", "[", "\u{201C}", "\u{201D}", "\u{2018}", "\u{2019}" };
const trailing_marks = [_][]const u8{ ".", ",", ";", ":", "!", "?", "\"", "'", ")", "]", "\u{201C}", "\u{201D}", "\u{2018}", "\u{2019}", " " };

fn trimMarks(text: []const u8) []const u8 {
    var cut = text;
    var changed = true;
    while (changed) {
        changed = false;
        for (leading_marks) |mark| {
            if (std.mem.startsWith(u8, cut, mark)) {
                cut = cut[mark.len..];
                changed = true;
            }
        }
        for (trailing_marks) |mark| {
            if (std.mem.endsWith(u8, cut, mark)) {
                cut = cut[0 .. cut.len - mark.len];
                changed = true;
            }
        }
    }
    return cut;
}

/// "Mom's" is Mom. The text keeps a name that ends in s, such as "Chris".
fn stripPossessive(text: []const u8) []const u8 {
    for ([_][]const u8{ "'s", "'S", "\u{2019}s", "\u{2019}S" }) |ending| {
        if (text.len > ending.len and std.mem.endsWith(u8, text, ending)) return text[0 .. text.len - ending.len];
    }
    return text;
}

/// The key two spellings of a name share: cleaned, in lower case, with the
/// typographic apostrophe made plain. Caller owns the result.
pub fn normalizeName(allocator: std.mem.Allocator, raw: []const u8) ![]u8 {
    const cleaned = try cleanName(allocator, raw);
    defer allocator.free(cleaned);
    var out = std.ArrayList(u8).empty;
    errdefer out.deinit(allocator);
    var at: usize = 0;
    while (at < cleaned.len) {
        const decoded = search.decodeAt(cleaned, at);
        if (!decoded.valid) {
            try out.append(allocator, cleaned[at]);
            at += 1;
            continue;
        }
        var buffer: [4]u8 = undefined;
        const length = std.unicode.utf8Encode(foldCodepoint(decoded.cp, true), &buffer) catch {
            try out.appendSlice(allocator, cleaned[at..][0..decoded.width]);
            at += decoded.width;
            continue;
        };
        try out.appendSlice(allocator, buffer[0..length]);
        at += decoded.width;
    }
    return out.toOwnedSlice(allocator);
}

/// A code point for comparison. The typographic apostrophe is the plain one
/// always, and `lower` also folds case.
fn foldCodepoint(cp: u21, lower: bool) u21 {
    if (cp == 0x2019 or cp == 0x2018) return '\'';
    return if (lower) search.lowerCodepoint(cp) else cp;
}

/// Words that name the writer or the chat, not anyone in it.
fn isNotAName(key: []const u8) bool {
    if (key.len == 0) return true;
    for ([_][]const u8{ "i", "me", "sage", "user" }) |word| {
        if (std.mem.eql(u8, key, word)) return true;
    }
    return false;
}

/// Whether `name` is in `text` as a whole word or words. A name that starts
/// with a capital must match its capitals, so "Will" is not the verb in "I will
/// go". A name that starts in lower case matches any case. A possessive such as
/// "Mom's" has the word Mom in it, because the apostrophe ends the word. Han
/// characters and kana are each a word of their own, as search reads them, so
/// a Chinese or Japanese name needs no spaces around it. A space in the name
/// matches any run of spaces and line breaks.
pub fn appearsInText(text: []const u8, name: []const u8) bool {
    return findInText(text, name) != null;
}

/// Where `name` first appears in `text`, by the rules of `appearsInText`, or
/// null.
pub fn findInText(text: []const u8, name: []const u8) ?usize {
    if (name.len == 0 or text.len < name.len) return null;
    const first = search.decodeAt(name, 0);
    const exact = first.valid and search.lowerCodepoint(first.cp) != first.cp;
    const first_cp: ?u21 = if (first.valid) first.cp else null;
    const last_cp = lastCodepoint(name);

    var at: usize = 0;
    while (at < text.len) {
        const decoded = search.decodeAt(text, at);
        const width: usize = decoded.width;
        defer at += width;
        if (!startsWord(text, at, first_cp)) continue;
        const end = matchAt(text, at, name, !exact) orelse continue;
        if (!endsWord(text, end, last_cp)) continue;
        return at;
    }
    return null;
}

/// Whether a word could start at `at`, where the name's first character
/// `first` is.
fn startsWord(text: []const u8, at: usize, first: ?u21) bool {
    if (at == 0) return true;
    var back = at - 1;
    var steps: usize = 0;
    while (back > 0 and (text[back] & 0xC0) == 0x80 and steps < 3) : (steps += 1) back -= 1;
    const before = search.decodeAt(text, back);
    if (!before.valid or back + before.width != at) return true;
    return wordBreak(before.cp, first);
}

/// Whether a word ends at `end`, where the name's last character `last` ends.
fn endsWord(text: []const u8, end: usize, last: ?u21) bool {
    if (end >= text.len) return true;
    const after = search.decodeAt(text, end);
    if (!after.valid) return true;
    return wordBreak(after.cp, last);
}

/// Whether a word ends between the text's character `outside` and the name's
/// character `inside`: one of them is not part of a word, or one is a Han
/// character or kana. An `inside` that is not valid UTF-8 is null, and only
/// `outside` counts.
fn wordBreak(outside: u21, inside: ?u21) bool {
    if (!search.isWordCodepoint(outside) or search.isIdeograph(outside)) return true;
    const cp = inside orelse return false;
    return !search.isWordCodepoint(cp) or search.isIdeograph(cp);
}

/// The last code point of `text`, or null when it does not end in valid UTF-8.
fn lastCodepoint(text: []const u8) ?u21 {
    if (text.len == 0) return null;
    var back = text.len - 1;
    var steps: usize = 0;
    while (back > 0 and (text[back] & 0xC0) == 0x80 and steps < 3) : (steps += 1) back -= 1;
    const decoded = search.decodeAt(text, back);
    if (!decoded.valid or back + decoded.width != text.len) return null;
    return decoded.cp;
}

fn isSpace(byte: u8) bool {
    return byte == ' ' or byte == '\t' or byte == '\r' or byte == '\n';
}

/// Where a match of `name` that starts at `at` ends in `text`, or null. A space
/// in `name` matches one or more spaces or line breaks in `text`.
fn matchAt(text: []const u8, at: usize, name: []const u8, fold: bool) ?usize {
    var text_at = at;
    var name_at: usize = 0;
    while (name_at < name.len) {
        if (text_at >= text.len) return null;
        if (isSpace(name[name_at])) {
            if (!isSpace(text[text_at])) return null;
            while (name_at < name.len and isSpace(name[name_at])) name_at += 1;
            while (text_at < text.len and isSpace(text[text_at])) text_at += 1;
            continue;
        }
        const wanted = search.decodeAt(name, name_at);
        const found = search.decodeAt(text, text_at);
        if (!wanted.valid or !found.valid) {
            if (name[name_at] != text[text_at]) return null;
            name_at += 1;
            text_at += 1;
            continue;
        }
        if (foldCodepoint(wanted.cp, fold) != foldCodepoint(found.cp, fold)) return null;
        name_at += wanted.width;
        text_at += found.width;
    }
    return text_at;
}

/// Read one window's reply and keep the names the window holds. A reply that
/// holds no JSON object has no names. A name is dropped when it is empty, is
/// the writer or the chat ("I", "me", "Sage", "User"), is too long, has a kind
/// Sage does not list, or is not in the window. An other name is kept only when
/// the window holds it too. Caller owns the result.
pub fn parseNames(allocator: std.mem.Allocator, reply: []const u8, window: []const u8) !Names {
    const json_text = ollama.salvageJsonObject(reply) orelse return .{};
    var parsed = std.json.parseFromSlice(std.json.Value, allocator, json_text, .{ .allocate = .alloc_always }) catch return .{};
    defer parsed.deinit();
    if (parsed.value != .object) return .{};
    const list = parsed.value.object.get("names") orelse return .{};
    if (list != .array) return .{};

    var kept = std.ArrayList(FoundName).empty;
    errdefer {
        for (kept.items) |item| item.deinit(allocator);
        kept.deinit(allocator);
    }
    for (list.array.items) |item| {
        if (kept.items.len >= ollama.names_per_window) break;
        if (item != .object) continue;
        const raw_name = switch (item.object.get("name") orelse continue) {
            .string => |text| text,
            else => continue,
        };
        const kind_text = switch (item.object.get("kind") orelse continue) {
            .string => |text| text,
            else => continue,
        };
        const kind = Kind.parse(std.mem.trim(u8, kind_text, " \t\r\n")) orelse continue;

        const name = try cleanName(allocator, raw_name);
        var name_owned = true;
        errdefer if (name_owned) allocator.free(name);
        if (!(try nameIsGrounded(allocator, window, name))) {
            allocator.free(name);
            name_owned = false;
            continue;
        }
        const name_key = try normalizeName(allocator, name);
        defer allocator.free(name_key);

        var aliases = std.ArrayList([]const u8).empty;
        errdefer {
            for (aliases.items) |alias| allocator.free(alias);
            aliases.deinit(allocator);
        }
        if (item.object.get("also")) |also| if (also == .array) {
            for (also.array.items) |entry| {
                if (aliases.items.len >= ollama.names_aliases_per_name) break;
                const raw_alias = switch (entry) {
                    .string => |text| text,
                    else => continue,
                };
                const alias = try cleanName(allocator, raw_alias);
                var alias_owned = true;
                defer if (alias_owned) allocator.free(alias);
                if (!(try nameIsGrounded(allocator, window, alias))) continue;
                const alias_key = try normalizeName(allocator, alias);
                defer allocator.free(alias_key);
                if (std.mem.eql(u8, alias_key, name_key)) continue;
                var repeated = false;
                for (aliases.items) |earlier| {
                    const earlier_key = try normalizeName(allocator, earlier);
                    defer allocator.free(earlier_key);
                    if (std.mem.eql(u8, earlier_key, alias_key)) repeated = true;
                }
                if (repeated) continue;
                try aliases.append(allocator, alias);
                alias_owned = false;
            }
        };

        const owned_aliases = try aliases.toOwnedSlice(allocator);
        errdefer {
            for (owned_aliases) |alias| allocator.free(alias);
            if (owned_aliases.len > 0) allocator.free(owned_aliases);
        }
        try kept.append(allocator, .{ .name = name, .kind = kind, .also = owned_aliases });
        name_owned = false;
    }
    return .{ .items = try kept.toOwnedSlice(allocator) };
}

/// Whether a cleaned name is worth keeping and is in the window.
fn nameIsGrounded(allocator: std.mem.Allocator, window: []const u8, name: []const u8) !bool {
    if (name.len == 0 or name.len > max_name_bytes) return false;
    const key = try normalizeName(allocator, name);
    defer allocator.free(key);
    if (isNotAName(key)) return false;
    return appearsInText(window, name);
}

/// Stops Dream's model calls. A worker thread asks before each call, so a lock
/// or a wipe ends a source's later calls instead of letting them load a model:
/// Sage locked, or the run's epoch moved on.
pub const Cancel = struct {
    /// The run's live epoch, which the loop thread moves when it stops the run.
    epoch: ?*const std.atomic.Value(u64) = null,
    /// The epoch this work started in.
    expected: u64 = 0,

    pub fn stopped(self: Cancel) bool {
        if (ollama.unload_after_request.load(.acquire)) return true;
        const live = self.epoch orelse return false;
        return live.load(.acquire) != self.expected;
    }
};

/// Every name that `text` holds, found by the summary model one window at a
/// time. A window that fails fails the whole call, so a source is never marked
/// read after half its text. `timeout_ms` is the limit for each window's call.
/// `cancel` is asked before each window, and a stop ends the call with
/// `error.DreamStopped`. Caller owns the result.
pub fn findNames(
    io: std.Io,
    allocator: std.mem.Allocator,
    text: []const u8,
    model_name: []const u8,
    timeout_ms: i64,
    cancel: Cancel,
) !Names {
    const caller = NamesCaller{ .io = io, .allocator = allocator, .model_name = model_name, .timeout_ms = timeout_ms };
    return findNamesWith(allocator, text, cancel, caller);
}

/// One window's reply from the summary model, under its own time limit.
const NamesCaller = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    model_name: []const u8,
    timeout_ms: i64,

    fn call(self: NamesCaller, window: []const u8) ![]u8 {
        var abort: ollama.Abort = .{ .io = self.io };
        const watchdog = ollama.startWatchdog(&abort, self.timeout_ms);
        const reply = ollama.listNames(self.io, self.allocator, window, self.model_name, &abort);
        ollama.finishWatchdog(&abort, watchdog);
        return reply;
    }
};

/// `findNames` with the model call given as `caller.call(window)`, which returns
/// the reply owned by `allocator`.
fn findNamesWith(allocator: std.mem.Allocator, text: []const u8, cancel: Cancel, caller: anytype) !Names {
    const trimmed = std.mem.trim(u8, text, " \t\r\n");
    if (trimmed.len == 0) return .{};
    const windows = try splitWindows(allocator, trimmed, window_bytes);
    defer allocator.free(windows);

    var all = std.ArrayList(FoundName).empty;
    errdefer {
        for (all.items) |item| item.deinit(allocator);
        all.deinit(allocator);
    }
    for (windows[0..@min(windows.len, max_windows)]) |window| {
        if (cancel.stopped()) return error.DreamStopped;
        const raw = try caller.call(window);
        defer allocator.free(raw);

        const found = try parseNames(allocator, raw, window);
        defer if (found.items.len > 0) allocator.free(found.items);
        for (found.items, 0..) |item, index| {
            all.append(allocator, item) catch |err| {
                for (found.items[index..]) |rest| rest.deinit(allocator);
                return err;
            };
        }
    }
    return .{ .items = try all.toOwnedSlice(allocator) };
}

// --- Matching to the topics Sage has ---

pub const Known = struct {
    id: i64,
    hidden: bool,
};

/// Every topic's name and other names, decrypted and normalized, for matching a
/// name to a topic. It holds plain text, so the store clears it when Sage locks,
/// when data is deleted, and when a topic is written.
pub const NameCache = struct {
    allocator: std.mem.Allocator,
    keys: std.StringHashMapUnmanaged(Known) = .empty,

    pub fn init(allocator: std.mem.Allocator) NameCache {
        return .{ .allocator = allocator };
    }

    /// Zero each name and free it.
    pub fn deinit(self: *NameCache) void {
        var keys = self.keys.keyIterator();
        while (keys.next()) |key| {
            std.crypto.secureZero(u8, @constCast(key.*));
            self.allocator.free(key.*);
        }
        self.keys.deinit(self.allocator);
        self.* = NameCache.init(self.allocator);
    }

    /// Record a name or other name of topic `id`. A name two topics share goes
    /// to the first one, unless that one is hidden and this one is not.
    pub fn put(self: *NameCache, name: []const u8, id: i64, hidden: bool) !void {
        const key = try normalizeName(self.allocator, name);
        errdefer self.allocator.free(key);
        if (key.len == 0) {
            self.allocator.free(key);
            return;
        }
        const entry = try self.keys.getOrPut(self.allocator, key);
        if (entry.found_existing) {
            std.crypto.secureZero(u8, key);
            self.allocator.free(key);
            if (entry.value_ptr.hidden and !hidden) entry.value_ptr.* = .{ .id = id, .hidden = hidden };
            return;
        }
        entry.value_ptr.* = .{ .id = id, .hidden = hidden };
    }

    /// The topic that goes by this normalized name, if any.
    pub fn find(self: *const NameCache, key: []const u8) ?Known {
        return self.keys.get(key);
    }
};

/// A topic the write will create.
pub const NewTopic = struct {
    kind: Kind,
    name: []const u8,
    aliases: std.ArrayList([]const u8) = .empty,
};

pub const Target = union(enum) {
    /// A topic Sage already has.
    existing: i64,
    /// An index into `Plan.new_topics`.
    created: usize,
};

/// What one source's names come to: the topics to create, and the topics the
/// source mentions, each once.
pub const Plan = struct {
    new_topics: []NewTopic,
    targets: []Target,
};

/// Match names to topics. A name goes to the topic that has it as a name or an
/// other name, hidden or not. A name of a hidden topic is skipped: its mention
/// is not recorded and no new topic stands in for it. A name no topic has, and
/// none of whose other names a topic has, becomes a new topic, with the other
/// names the text gives it. A second name for the same new topic joins it. Each
/// topic is a target once, and a source records at most `max_names`. Everything
/// the plan holds lives in `arena`.
pub fn plan(arena: std.mem.Allocator, cache: *const NameCache, names: []const FoundName) !Plan {
    var new_topics = std.ArrayList(NewTopic).empty;
    var targets = std.ArrayList(Target).empty;
    var new_keys = std.StringHashMapUnmanaged(usize).empty;

    for (names) |found| {
        if (targets.items.len >= max_names) break;
        const key = try normalizeName(arena, found.name);
        if (key.len == 0) continue;

        if (cache.find(key)) |known| {
            if (!known.hidden) try addTarget(arena, &targets, .{ .existing = known.id });
            continue;
        }
        if (new_keys.get(key)) |index| {
            try addTarget(arena, &targets, .{ .created = index });
            try addAliases(arena, cache, &new_topics.items[index], &new_keys, index, found);
            continue;
        }

        // The name is new, but the text may give another name the same one that
        // a topic has.
        var matched = false;
        for (found.also) |alias| {
            const alias_key = try normalizeName(arena, alias);
            if (cache.find(alias_key)) |known| {
                if (!known.hidden) try addTarget(arena, &targets, .{ .existing = known.id });
                matched = true;
                break;
            }
            if (new_keys.get(alias_key)) |index| {
                try addTarget(arena, &targets, .{ .created = index });
                matched = true;
                break;
            }
        }
        if (matched) continue;

        const index = new_topics.items.len;
        try new_topics.append(arena, .{ .kind = found.kind, .name = try arena.dupe(u8, found.name) });
        try new_keys.put(arena, key, index);
        try addAliases(arena, cache, &new_topics.items[index], &new_keys, index, found);
        try addTarget(arena, &targets, .{ .created = index });
    }
    return .{
        .new_topics = try new_topics.toOwnedSlice(arena),
        .targets = try targets.toOwnedSlice(arena),
    };
}

fn addTarget(arena: std.mem.Allocator, targets: *std.ArrayList(Target), target: Target) !void {
    for (targets.items) |existing| {
        if (std.meta.eql(existing, target)) return;
    }
    try targets.append(arena, target);
}

/// Give a new topic the other names `found` brings, up to the cap, skipping one
/// that another topic already goes by, new or old.
fn addAliases(
    arena: std.mem.Allocator,
    cache: *const NameCache,
    topic: *NewTopic,
    new_keys: *std.StringHashMapUnmanaged(usize),
    index: usize,
    found: FoundName,
) !void {
    for (found.also) |alias| {
        if (topic.aliases.items.len >= ollama.names_aliases_per_name) return;
        const key = try normalizeName(arena, alias);
        if (new_keys.contains(key) or cache.find(key) != null) continue;
        try new_keys.put(arena, key, index);
        try topic.aliases.append(arena, try arena.dupe(u8, alias));
    }
}

// --- Lines ---

/// The version of the About you step. A source whose `dream_state.about_version`
/// is below this is pending as About you work in a memory build. Raise it when a
/// change to the step means every source should be read again.
pub const about_version: i64 = 1;

/// A new line that this close in meaning to a line a topic already has joins
/// that line as one more source that says it, and makes no line of its own.
/// Cosine similarity of two vectors made with the document prefix. 0.90 is a
/// starting value from the plan, not a measured one. Measure it against the dev
/// seed before it is trusted: too low folds different things into one line, and
/// too high leaves the same thing as many lines.
pub const merge_similarity: f32 = 0.90;

/// A topic has a page when a person pinned it, or this many sources name it.
/// Dream turns only the mentions of such a topic into lines.
pub const page_min_sources: usize = 3;

/// A topic's excerpt of one source is at most this many bytes: the paragraphs
/// that name the topic, in order.
pub const max_excerpt_bytes: usize = 1500;
/// The longest line and the longest quote Sage keeps. A longer one is a
/// paragraph, not a line.
pub const max_line_bytes: usize = 240;
pub const max_quote_bytes: usize = 400;
/// A quote of fewer words than this cannot say much, so a line it backs is
/// dropped.
const min_quote_words: usize = 2;
/// About you reads a source in windows like the names step does, and stops after
/// this many, so one source writes at most `about_windows * lines_per_call`
/// lines and its write stays inside the store's 64 statements.
pub const about_windows: usize = 3;
pub const max_lines_per_source: usize = about_windows * ollama.lines_per_call;
/// A page shows this many of the lines with the newest day, and this many more of
/// the lines that the most sources say.
pub const page_newest_lines: usize = 12;
pub const page_most_supported_lines: usize = 4;
/// A line of About you needs this many sources, unless a person wrote or pinned
/// it.
pub const about_min_sources: usize = 2;

/// The local day of each stretch of a source's text. A chat's messages are sent
/// on different days, and a line's day is the day its quote was written.
pub const DaySpan = struct {
    /// The offset in the text where this stretch ends.
    end: usize,
    day: [10]u8,
};

pub const Days = struct {
    spans: []const DaySpan = &.{},
    /// The day of any text no span covers: an entry's date, or the day a chat's
    /// mention is dated.
    fallback: []const u8 = "",

    /// The day of the character at `offset`.
    pub fn at(self: *const Days, offset: usize) []const u8 {
        for (self.spans) |*span| {
            if (offset < span.end) return &span.day;
        }
        return self.fallback;
    }
};

/// A stretch of an input's text, and where it came from in the source text.
pub const Piece = struct {
    start: usize,
    end: usize,
    /// The offset in the source text that `start` stands for.
    origin: usize,
};

/// The text a lines call reads, and what code needs to say when each part of it
/// was written.
pub const Input = struct {
    text: []const u8,
    pieces: []const Piece,
    days: Days,

    /// The offset in the source text of the character at `at` in `text`.
    pub fn originOf(self: Input, at: usize) usize {
        for (self.pieces) |piece| {
            if (at >= piece.start and at < piece.end) return piece.origin + (at - piece.start);
        }
        return if (self.pieces.len > 0) self.pieces[self.pieces.len - 1].origin else at;
    }

    /// The day the character at `at` in `text` was written.
    pub fn dayAt(self: Input, at: usize) []const u8 {
        return self.days.at(self.originOf(at));
    }
};

/// One window of a source, as a lines call reads it. `window` is a slice of
/// `source`.
pub fn windowInput(arena: std.mem.Allocator, source: []const u8, window: []const u8, days: Days) !Input {
    const origin = @intFromPtr(window.ptr) - @intFromPtr(source.ptr);
    const pieces = try arena.alloc(Piece, 1);
    pieces[0] = .{ .start = 0, .end = window.len, .origin = origin };
    return .{ .text = window, .pieces = pieces, .days = days };
}

/// The paragraphs of `source` that name the topic, in order, joined with a blank
/// line, up to `max_bytes`. `names` are the topic's name and other names, found
/// by the same rules the names step uses. A User label at the start of a
/// paragraph is left out. A first paragraph longer than the room is cut to a
/// window around the name, and a later one that does not fit is skipped. The
/// result lives in `arena`, and is empty when no paragraph names the topic.
pub fn buildExcerpt(
    arena: std.mem.Allocator,
    source: []const u8,
    names: []const []const u8,
    days: Days,
    max_bytes: usize,
) !Input {
    var out = std.ArrayList(u8).empty;
    var pieces = std.ArrayList(Piece).empty;
    var at: usize = 0;
    while (at < source.len) {
        const end = std.mem.indexOfPos(u8, source, at, "\n\n") orelse source.len;
        const paragraph_at = at;
        at = if (end < source.len) end + 2 else source.len;

        var start = paragraph_at;
        var stop = end;
        while (start < stop and isSpace(source[start])) start += 1;
        while (stop > start and isSpace(source[stop - 1])) stop -= 1;
        if (std.mem.startsWith(u8, source[start..stop], "User:")) {
            start += "User:".len;
            while (start < stop and isSpace(source[start])) start += 1;
        }
        if (start >= stop) continue;
        const paragraph = source[start..stop];

        var hit: ?usize = null;
        for (names) |name| {
            if (findInText(paragraph, name)) |position| {
                if (hit == null or position < hit.?) hit = position;
            }
        }
        const first_hit = hit orelse continue;

        const separator: usize = if (out.items.len > 0) 2 else 0;
        const room = if (max_bytes > out.items.len + separator) max_bytes - out.items.len - separator else 0;
        var from: usize = 0;
        var to: usize = paragraph.len;
        if (paragraph.len > room) {
            // Only the first paragraph is cut. A later one waits for the room.
            if (out.items.len > 0 or room == 0) continue;
            const window = windowAround(paragraph, first_hit, room);
            from = window.from;
            to = window.to;
        }
        if (separator > 0) try out.appendSlice(arena, "\n\n");
        const piece_start = out.items.len;
        try out.appendSlice(arena, paragraph[from..to]);
        try pieces.append(arena, .{
            .start = piece_start,
            .end = out.items.len,
            .origin = start + from,
        });
    }
    return .{ .text = try out.toOwnedSlice(arena), .pieces = try pieces.toOwnedSlice(arena), .days = days };
}

const Window = struct { from: usize, to: usize };

/// A window of `paragraph` of at most `room` bytes that holds the character at
/// `hit`, cut at spaces so no word is split.
fn windowAround(paragraph: []const u8, hit: usize, room: usize) Window {
    var from = if (hit > room / 2) hit - room / 2 else 0;
    if (from + room > paragraph.len) from = paragraph.len - room;
    var to = from + room;
    if (from > 0) {
        // Start after the next space, unless the hit comes first.
        while (from < hit and !isSpace(paragraph[from - 1])) from += 1;
    }
    if (to < paragraph.len) {
        var cut = to;
        while (cut > hit + 1 and !isSpace(paragraph[cut])) cut -= 1;
        to = if (cut > hit + 1) cut else ollama.utf8SafeEnd(paragraph, from, to - from);
    }
    return .{ .from = from, .to = @max(to, from) };
}

/// The topic as the prompt names it: its name, then its other names.
pub fn topicLabel(arena: std.mem.Allocator, name: []const u8, others: []const []const u8) ![]u8 {
    var out = std.ArrayList(u8).empty;
    try out.appendSlice(arena, name);
    if (others.len > 0) {
        try out.appendSlice(arena, " (also called ");
        for (others, 0..) |other, index| {
            if (index > 0) try out.appendSlice(arena, ", ");
            try out.appendSlice(arena, other);
        }
        try out.append(arena, ')');
    }
    return out.toOwnedSlice(arena);
}

/// A line that passed every check, with the day code gave it. All three live in
/// the arena the parse used.
pub const FoundLine = struct {
    text: []const u8,
    quote: []const u8,
    said_on: []const u8,
};

/// Read one reply and keep the lines that pass the checks. `input` is the text
/// the model read, and `names` are the topic's names, which a line may use
/// without its quote holding them (empty for About you). A line is dropped when:
///
/// - its text or quote is empty, or too long, or the quote has fewer than two
///   words,
/// - the quote is not in the input, ignoring case, spacing, and punctuation,
/// - a number in the text, or a capitalized word that does not start a sentence
///   or belong to the topic, is not a word of the quote. A capitalized word that
///   starts a sentence counts too when the input uses it as a name, or
/// - the sentence the quote is in has a not, never, maybe, might, if, or similar
///   word, and the text has none. The sentence, not the quote, so a quote cut
///   short of its "might" does not hide it.
///
/// The day is `input`'s day for the place the quote was found, never the
/// model's. At most `ollama.lines_per_call` lines are read, and a line the text
/// of an earlier one repeats is dropped. A reply that holds no JSON object has no
/// lines. Everything lives in `arena`.
pub fn parseLines(
    arena: std.mem.Allocator,
    reply: []const u8,
    input: Input,
    names: []const []const u8,
) ![]FoundLine {
    const json_text = ollama.salvageJsonObject(reply) orelse return &.{};
    var parsed = std.json.parseFromSlice(std.json.Value, arena, json_text, .{ .allocate = .alloc_always }) catch return &.{};
    defer parsed.deinit();
    if (parsed.value != .object) return &.{};
    const list = parsed.value.object.get("lines") orelse return &.{};
    if (list != .array) return &.{};

    const haystack = try foldText(arena, input.text);
    var kept = std.ArrayList(FoundLine).empty;
    for (list.array.items, 0..) |item, index| {
        if (index >= ollama.lines_per_call) break;
        if (item != .object) continue;
        const raw_text = switch (item.object.get("text") orelse continue) {
            .string => |value| value,
            else => continue,
        };
        const raw_quote = switch (item.object.get("quote") orelse continue) {
            .string => |value| value,
            else => continue,
        };
        const text = try collapseSpaces(arena, raw_text);
        const quote = try collapseSpaces(arena, raw_quote);
        if (text.len < 3 or text.len > max_line_bytes) continue;
        if (quote.len == 0 or quote.len > max_quote_bytes) continue;
        if (wordCount(quote) < min_quote_words) continue;

        const found = quoteAt(haystack, try foldText(arena, quote)) orelse continue;
        if (!isGrounded(text, quote, names, input.text)) continue;
        if (!(try keepsHedge(arena, text, sentenceAround(input.text, found.start, found.end)))) continue;

        var repeated = false;
        for (kept.items) |earlier| {
            if (try sameIdea(arena, earlier.text, text)) repeated = true;
        }
        if (repeated) continue;
        try kept.append(arena, .{ .text = text, .quote = quote, .said_on = input.dayAt(found.start) });
    }
    return kept.toOwnedSlice(arena);
}

/// Text with white space collapsed to single spaces and trimmed.
fn collapseSpaces(arena: std.mem.Allocator, raw: []const u8) ![]u8 {
    var out = std.ArrayList(u8).empty;
    var in_space = false;
    for (raw) |byte| {
        if (isSpace(byte)) {
            in_space = true;
            continue;
        }
        if (in_space and out.items.len > 0) try out.append(arena, ' ');
        in_space = false;
        try out.append(arena, byte);
    }
    return out.toOwnedSlice(arena);
}

/// The number of words in `text`, as `isWordCodepoint` counts them, where a Han
/// character or a kana is a word of its own.
fn wordCount(text: []const u8) usize {
    var count: usize = 0;
    var in_word = false;
    var at: usize = 0;
    while (at < text.len) {
        const decoded = search.decodeAt(text, at);
        at += decoded.width;
        const is_word = decoded.valid and search.isWordCodepoint(decoded.cp);
        if (is_word and search.isIdeograph(decoded.cp)) {
            count += 1;
            in_word = false;
        } else if (is_word) {
            if (!in_word) count += 1;
            in_word = true;
        } else {
            in_word = false;
        }
    }
    return count;
}

/// Text with every character that is not part of a word dropped, and the rest
/// in lower case, so two spellings of a passage that differ only in case,
/// spacing, or punctuation fold to the same bytes. `origin[i]` is where byte `i`
/// came from in the text.
const Folded = struct {
    bytes: []const u8,
    origin: []const usize,
};

fn foldText(arena: std.mem.Allocator, text: []const u8) !Folded {
    var bytes = std.ArrayList(u8).empty;
    var origin = std.ArrayList(usize).empty;
    var at: usize = 0;
    while (at < text.len) {
        const decoded = search.decodeAt(text, at);
        const start = at;
        at += decoded.width;
        if (!decoded.valid or !search.isWordCodepoint(decoded.cp)) continue;
        var buffer: [4]u8 = undefined;
        const length = std.unicode.utf8Encode(search.lowerCodepoint(decoded.cp), &buffer) catch continue;
        for (buffer[0..length]) |byte| {
            try bytes.append(arena, byte);
            try origin.append(arena, start);
        }
    }
    return .{ .bytes = try bytes.toOwnedSlice(arena), .origin = try origin.toOwnedSlice(arena) };
}

/// Where the folded quote is in the folded text, as offsets in the original
/// text: `start` is its first character and `end` is past the start of its
/// last one. Null when the text does not hold it.
fn quoteAt(haystack: Folded, needle: Folded) ?struct { start: usize, end: usize } {
    if (needle.bytes.len == 0) return null;
    const index = std.mem.indexOf(u8, haystack.bytes, needle.bytes) orelse return null;
    return .{ .start = haystack.origin[index], .end = haystack.origin[index + needle.bytes.len - 1] + 1 };
}

/// The sentence of `text` that holds `text[start..end]`, from the end of the
/// sentence before it to the end of the last one it reaches.
fn sentenceAround(text: []const u8, start: usize, end: usize) []const u8 {
    var from = @min(start, text.len);
    while (from > 0 and !endsSentenceAt(text[from - 1])) from -= 1;
    var to = @max(@min(end, text.len), from);
    while (to < text.len and !endsSentenceAt(text[to])) to += 1;
    return text[from..to];
}

fn endsSentenceAt(byte: u8) bool {
    return byte == '.' or byte == '!' or byte == '?' or byte == '\n';
}

const Token = struct { start: usize, end: usize };

/// Walks the words of a text: runs of word characters, with each Han character
/// or kana a word of its own.
const Tokens = struct {
    text: []const u8,
    at: usize = 0,

    fn next(self: *Tokens) ?Token {
        // Skip what is not a word.
        while (self.at < self.text.len) {
            const decoded = search.decodeAt(self.text, self.at);
            if (decoded.valid and search.isWordCodepoint(decoded.cp)) break;
            self.at += decoded.width;
        }
        if (self.at >= self.text.len) return null;
        const start = self.at;
        while (self.at < self.text.len) {
            const decoded = search.decodeAt(self.text, self.at);
            if (!decoded.valid or !search.isWordCodepoint(decoded.cp)) break;
            if (search.isIdeograph(decoded.cp)) {
                // An ideograph is a word alone.
                if (self.at == start) self.at += decoded.width;
                break;
            }
            self.at += decoded.width;
        }
        return .{ .start = start, .end = self.at };
    }
};

/// Whether two words are the same, ignoring case.
fn sameWord(left: []const u8, right: []const u8) bool {
    var left_at: usize = 0;
    var right_at: usize = 0;
    while (left_at < left.len and right_at < right.len) {
        const a = search.decodeAt(left, left_at);
        const b = search.decodeAt(right, right_at);
        if (!a.valid or !b.valid) {
            if (left[left_at] != right[right_at]) return false;
            left_at += 1;
            right_at += 1;
            continue;
        }
        if (search.lowerCodepoint(a.cp) != search.lowerCodepoint(b.cp)) return false;
        left_at += a.width;
        right_at += b.width;
    }
    return left_at == left.len and right_at == right.len;
}

fn textHasWord(text: []const u8, word: []const u8) bool {
    var tokens = Tokens{ .text = text };
    while (tokens.next()) |token| {
        if (sameWord(text[token.start..token.end], word)) return true;
    }
    return false;
}

fn hasDigit(word: []const u8) bool {
    for (word) |byte| {
        if (std.ascii.isDigit(byte)) return true;
    }
    return false;
}

/// Whether the word starts with a capital letter.
fn startsCapital(word: []const u8) bool {
    if (word.len == 0) return false;
    const first = search.decodeAt(word, 0);
    return first.valid and search.lowerCodepoint(first.cp) != first.cp;
}

/// Whether the text between two words ends a sentence.
fn endsSentence(gap: []const u8) bool {
    for (gap) |byte| {
        if (endsSentenceAt(byte)) return true;
    }
    return false;
}

/// Whether `passage` uses `word` as a name: with a capital, where no sentence
/// starts. "I" is a capital everywhere, so it is no name.
fn usedAsName(passage: []const u8, word: []const u8) bool {
    if (std.mem.eql(u8, word, "I")) return false;
    var tokens = Tokens{ .text = passage };
    var previous_end: ?usize = null;
    while (tokens.next()) |token| {
        const candidate = passage[token.start..token.end];
        const starts_sentence = previous_end == null or endsSentence(passage[previous_end.?..token.start]);
        previous_end = token.end;
        if (starts_sentence or !startsCapital(candidate)) continue;
        if (sameWord(candidate, word)) return true;
    }
    return false;
}

/// Whether the line brings in no name, number, or date its quote lacks. Every
/// number must be a word of the quote. A word that starts with a capital must be
/// a word of the quote too, or a word of one of the topic's names. Where it
/// starts a sentence the capital says nothing, unless `passage`, the text the
/// model read, uses the word as a name: "Sam is moving" from a quote that says
/// "She is moving" names someone the quote does not. The prompt asks for a verb
/// or the topic's name there.
fn isGrounded(text: []const u8, quote: []const u8, names: []const []const u8, passage: []const u8) bool {
    var tokens = Tokens{ .text = text };
    var previous_end: ?usize = null;
    while (tokens.next()) |token| {
        const word = text[token.start..token.end];
        const starts_sentence = previous_end == null or endsSentence(text[previous_end.?..token.start]);
        previous_end = token.end;

        const is_number = hasDigit(word);
        if (!is_number and !startsCapital(word)) continue;
        if (textHasWord(quote, word)) continue;
        if (!is_number) {
            var of_topic = false;
            for (names) |name| {
                if (textHasWord(name, word)) of_topic = true;
            }
            if (of_topic) continue;
            if (starts_sentence and !usedAsName(passage, word)) continue;
        }
        return false;
    }
    return true;
}

/// Words a quote holds when the writer is not sure or says no.
const quote_hedge_words = [_][]const u8{ "not", "never", "cannot", "might", "maybe", "perhaps", "if" };
/// Words and pairs of words that keep that doubt in a line, beyond the first.
const line_hedge_words = [_][]const u8{
    "may",       "could",       "would",    "possibly",  "probably", "unless",
    "plans",     "plan",        "planning", "hopes",     "hope",     "hoping",
    "considers", "considering", "wonders",  "wondering", "unsure",   "uncertain",
    "thinking",  "want",        "wants",    "wanted",    "wish",     "wishes",
};
const quote_hedge_pairs = [_][2][]const u8{
    .{ "thinking", "about" },
    .{ "want", "to" },
    .{ "wants", "to" },
    .{ "wanted", "to" },
};

/// Which words `hasHedge` counts. `quote` counts the words of
/// `quote_hedge_words` and the pairs. `line` also counts the words a line can
/// use to keep the doubt in other words, but not May with a capital where no
/// sentence starts, which is the month. `compare` counts those too, but never
/// may, which a line may spell in either case.
const HedgeWords = enum { quote, line, compare };

/// Whether `text` holds one of the words or pairs of words that say a thing is
/// not so, or not sure, as `kind` counts them.
fn hasHedge(arena: std.mem.Allocator, text: []const u8, kind: HedgeWords) !bool {
    // Lower-case words, with an apostrophe kept inside a word so n't is found.
    var words = std.ArrayList([]const u8).empty;
    // Whether each word has a capital where no sentence starts, which makes
    // May the month and not a doubt.
    var mid_capital = std.ArrayList(bool).empty;
    var current = std.ArrayList(u8).empty;
    var current_capital = false;
    var sentence_start = true;
    var at: usize = 0;
    while (at <= text.len) {
        const decoded: search.Decoded = if (at < text.len) search.decodeAt(text, at) else .{ .cp = ' ', .width = 1, .valid = true };
        at += decoded.width;
        const is_apostrophe = decoded.valid and (decoded.cp == '\'' or decoded.cp == 0x2019 or decoded.cp == 0x2018);
        if (decoded.valid and search.isWordCodepoint(decoded.cp)) {
            if (current.items.len == 0) current_capital = search.lowerCodepoint(decoded.cp) != decoded.cp;
            var buffer: [4]u8 = undefined;
            const length = std.unicode.utf8Encode(search.lowerCodepoint(decoded.cp), &buffer) catch continue;
            try current.appendSlice(arena, buffer[0..length]);
        } else if (is_apostrophe and current.items.len > 0) {
            try current.append(arena, '\'');
        } else {
            if (current.items.len > 0) {
                try words.append(arena, try current.toOwnedSlice(arena));
                try mid_capital.append(arena, current_capital and !sentence_start);
                current = .empty;
                sentence_start = false;
            }
            if (decoded.valid and decoded.cp < 0x80 and endsSentenceAt(@intCast(decoded.cp))) sentence_start = true;
        }
    }
    for (words.items, mid_capital.items, 0..) |word, is_named, index| {
        if (std.mem.endsWith(u8, word, "n't")) return true;
        for (quote_hedge_words) |marker| {
            if (std.mem.eql(u8, word, marker)) return true;
        }
        const skip_may = kind == .compare or is_named;
        if (kind != .quote and !(skip_may and std.mem.eql(u8, word, "may"))) {
            for (line_hedge_words) |marker| {
                if (std.mem.eql(u8, word, marker)) return true;
            }
        }
        if (index + 1 < words.items.len) {
            for (quote_hedge_pairs) |pair| {
                if (std.mem.eql(u8, word, pair[0]) and std.mem.eql(u8, words.items[index + 1], pair[1])) return true;
            }
        }
    }
    return false;
}

/// False when `source`, the sentence the quote came from, says a thing is not
/// so, or not sure, and the line says it flat out: "I might move to Austin" must
/// not become "Moved to Austin".
fn keepsHedge(arena: std.mem.Allocator, text: []const u8, source: []const u8) !bool {
    if (!(try hasHedge(arena, source, .quote))) return true;
    return hasHedge(arena, text, .line);
}

/// Whether two lines cannot be one line, whatever their vectors or most of their
/// words say: one says a thing is not so, or not sure, and the other does not,
/// or both hold numbers and the numbers differ. A vector puts "is moving" and
/// "is not moving" close together, and their words differ by one.
pub fn contradicts(arena: std.mem.Allocator, left: []const u8, right: []const u8) !bool {
    if ((try hasHedge(arena, left, .compare)) != (try hasHedge(arena, right, .compare))) return true;
    if (!hasNumber(left) or !hasNumber(right)) return false;
    return numberMissing(left, right) or numberMissing(right, left);
}

fn hasNumber(text: []const u8) bool {
    var tokens = Tokens{ .text = text };
    while (tokens.next()) |token| {
        if (hasDigit(text[token.start..token.end])) return true;
    }
    return false;
}

/// Whether `from` has a number that `in` does not. A number is the digits of a
/// word, so 3rd is 3.
fn numberMissing(from: []const u8, in: []const u8) bool {
    var tokens = Tokens{ .text = from };
    while (tokens.next()) |token| {
        const word = from[token.start..token.end];
        if (!hasDigit(word)) continue;
        var found = false;
        var others = Tokens{ .text = in };
        while (others.next()) |other| {
            if (sameDigits(word, in[other.start..other.end])) found = true;
        }
        if (!found) return true;
    }
    return false;
}

/// Whether two words hold the same digits in the same order, and some.
fn sameDigits(left: []const u8, right: []const u8) bool {
    var left_at: usize = 0;
    var right_at: usize = 0;
    var any = false;
    while (true) {
        while (left_at < left.len and !std.ascii.isDigit(left[left_at])) left_at += 1;
        while (right_at < right.len and !std.ascii.isDigit(right[right_at])) right_at += 1;
        if (left_at == left.len or right_at == right.len) return any and left_at == left.len and right_at == right.len;
        if (left[left_at] != right[right_at]) return false;
        any = true;
        left_at += 1;
        right_at += 1;
    }
}

/// The lower-case words of `text`, each once.
fn wordSet(arena: std.mem.Allocator, text: []const u8) ![][]const u8 {
    var set = std.ArrayList([]const u8).empty;
    var tokens = Tokens{ .text = text };
    while (tokens.next()) |token| {
        const folded = try foldText(arena, text[token.start..token.end]);
        var seen = false;
        for (set.items) |earlier| {
            if (std.mem.eql(u8, earlier, folded.bytes)) seen = true;
        }
        if (!seen) try set.append(arena, folded.bytes);
    }
    return set.toOwnedSlice(arena);
}

/// Whether two lines say the same thing in words: the same words, or nearly all
/// of them, and neither `contradicts` the other. It has no vectors, so it also
/// compares a line a person wrote, which has none, and the original wording of
/// a line a person edited.
pub fn sameIdea(arena: std.mem.Allocator, left: []const u8, right: []const u8) !bool {
    if (try contradicts(arena, left, right)) return false;
    const a = try wordSet(arena, left);
    const b = try wordSet(arena, right);
    if (a.len == 0 or b.len == 0) return false;
    var shared: usize = 0;
    for (a) |word| {
        for (b) |other| {
            if (std.mem.eql(u8, word, other)) {
                shared += 1;
                break;
            }
        }
    }
    const total = a.len + b.len - shared;
    if (shared == a.len and shared == b.len) return true;
    // Short lines must match whole. A longer one may differ by a word or two.
    if (@min(a.len, b.len) < 4) return false;
    return @as(f32, @floatFromInt(shared)) / @as(f32, @floatFromInt(total)) >= 0.8;
}

/// Cosine similarity of two vectors. Zero when either has no length.
pub fn cosine(left: []const f32, right: []const f32) f32 {
    const n = @min(left.len, right.len);
    var dot: f32 = 0;
    var left_norm: f32 = 0;
    var right_norm: f32 = 0;
    for (0..n) |index| {
        dot += left[index] * right[index];
        left_norm += left[index] * left[index];
        right_norm += right[index] * right[index];
    }
    const denominator = @sqrt(left_norm) * @sqrt(right_norm);
    if (denominator == 0) return 0;
    return dot / denominator;
}

// --- Finding lines with the model ---

/// What one topic's lines call reads: the topic's excerpt of one source. The
/// call is one model request under `timeout_ms`, and `cancel` is asked first.
/// Caller owns the result through `arena`.
pub fn findTopicLines(
    io: std.Io,
    arena: std.mem.Allocator,
    input: Input,
    label: []const u8,
    names: []const []const u8,
    source_date: []const u8,
    model_name: []const u8,
    timeout_ms: i64,
    cancel: Cancel,
) ![]FoundLine {
    if (std.mem.trim(u8, input.text, " \t\r\n").len == 0) return &.{};
    if (cancel.stopped()) return error.DreamStopped;
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, timeout_ms);
    const reply = ollama.listTopicLines(io, arena, label, source_date, input.text, model_name, &abort);
    ollama.finishWatchdog(&abort, watchdog);
    return parseLines(arena, try reply, input, names);
}

/// The lines of About you that `text`, the user's own words, holds. It reads
/// windows like the names step does, up to `about_windows`, one model call
/// each, and asks `cancel` before every call. A source of one window, which is
/// most of them, is one call. Caller owns the result through `arena`.
pub fn findAboutLines(
    io: std.Io,
    arena: std.mem.Allocator,
    text: []const u8,
    days: Days,
    source_date: []const u8,
    model_name: []const u8,
    timeout_ms: i64,
    cancel: Cancel,
) ![]FoundLine {
    const caller = AboutCaller{ .io = io, .arena = arena, .source_date = source_date, .model_name = model_name, .timeout_ms = timeout_ms };
    return findAboutLinesWith(arena, text, days, cancel, caller);
}

const AboutCaller = struct {
    io: std.Io,
    arena: std.mem.Allocator,
    source_date: []const u8,
    model_name: []const u8,
    timeout_ms: i64,

    fn call(self: AboutCaller, window: []const u8) ![]u8 {
        var abort: ollama.Abort = .{ .io = self.io };
        const watchdog = ollama.startWatchdog(&abort, self.timeout_ms);
        const reply = ollama.listAboutLines(self.io, self.arena, self.source_date, window, self.model_name, &abort);
        ollama.finishWatchdog(&abort, watchdog);
        return reply;
    }
};

/// `findAboutLines` with the model call given as `caller.call(window)`.
fn findAboutLinesWith(arena: std.mem.Allocator, text: []const u8, days: Days, cancel: Cancel, caller: anytype) ![]FoundLine {
    if (std.mem.trim(u8, text, " \t\r\n").len == 0) return &.{};
    const windows = try splitWindows(arena, text, window_bytes);
    var all = std.ArrayList(FoundLine).empty;
    for (windows[0..@min(windows.len, about_windows)]) |window| {
        if (cancel.stopped()) return error.DreamStopped;
        const reply = try caller.call(window);
        const input = try windowInput(arena, text, window, days);
        const found = try parseLines(arena, reply, input, &.{});
        for (found) |line| {
            var repeated = false;
            for (all.items) |earlier| {
                if (try sameIdea(arena, earlier.text, line.text)) repeated = true;
            }
            if (!repeated) try all.append(arena, line);
        }
    }
    return all.toOwnedSlice(arena);
}

// --- Merging lines ---

/// A line a topic, or About you, already has, as the merge sees it.
pub const ExistingLine = struct {
    id: i64,
    hidden: bool,
    text: []const u8,
    /// Dream's wording before a person edited the line, or empty.
    origin_text: []const u8 = "",
    /// The vector of Dream's wording, or null for a line a person wrote.
    vector: ?[]const f32 = null,
    /// Dream wrote it and no person has pinned or edited it.
    plain: bool = true,
};

/// A line that passed the checks, with its vector.
pub const NewLine = struct {
    text: []const u8,
    vector: []const f32,
};

pub const MergeAction = union(enum) {
    /// The line repeats one a person hid, or one this source already gave.
    drop,
    /// Add the source as support for an existing line, by id.
    support: i64,
    /// The line is new.
    insert,
};

/// Decide what each new line becomes, in order. All from one source, which
/// supports a line at most once:
///
/// - A line close to a hidden line, or to the original wording of one, is
///   dropped, so what a person hid does not come back.
/// - A line close to a visible line, by vector at `merge_similarity` or by its
///   words, adds this source as support for that line, the closest one.
/// - A line close to an earlier new line of this source is dropped.
/// - Any other line is new.
///
/// The model never sees an existing line, and nothing here changes one.
pub fn planMerge(arena: std.mem.Allocator, existing: []const ExistingLine, fresh: []const NewLine) ![]MergeAction {
    const actions = try arena.alloc(MergeAction, fresh.len);
    var supported = std.ArrayList(i64).empty;
    for (fresh, 0..) |line, index| {
        actions[index] = try planOne(arena, existing, fresh[0..index], actions[0..index], &supported, line);
    }
    return actions;
}

fn planOne(
    arena: std.mem.Allocator,
    existing: []const ExistingLine,
    earlier: []const NewLine,
    earlier_actions: []const MergeAction,
    supported: *std.ArrayList(i64),
    line: NewLine,
) !MergeAction {
    for (existing) |other| {
        if (!other.hidden) continue;
        if (try closeTo(arena, other, line)) return .drop;
    }

    var best: ?i64 = null;
    var best_score: f32 = 0;
    for (existing) |other| {
        if (other.hidden) continue;
        const score = try closeness(arena, other, line);
        if (score > best_score) {
            best_score = score;
            best = other.id;
        }
    }
    if (best) |id| {
        for (supported.items) |used| {
            if (used == id) return .drop;
        }
        try supported.append(arena, id);
        return .{ .support = id };
    }

    for (earlier, earlier_actions) |other, action| {
        if (action != .insert) continue;
        if ((try vectorSimilarity(arena, other.text, other.vector, line.text, line.vector)) != null) return .drop;
        if (try sameIdea(arena, other.text, line.text)) return .drop;
    }
    return .insert;
}

/// The cosine similarity of two lines' vectors when it reaches
/// `merge_similarity` and the lines do not `contradict` each other, or null.
/// Vectors from another embedding model, of another length, are not comparable.
pub fn vectorSimilarity(
    arena: std.mem.Allocator,
    left_text: []const u8,
    left_vector: []const f32,
    right_text: []const u8,
    right_vector: []const f32,
) !?f32 {
    if (left_vector.len == 0 or left_vector.len != right_vector.len) return null;
    const similarity = cosine(left_vector, right_vector);
    if (similarity < merge_similarity) return null;
    if (try contradicts(arena, left_text, right_text)) return null;
    return similarity;
}

/// How close a new line is to an existing one, from 0, or 0 when it is not close
/// enough to count as the same line.
fn closeness(arena: std.mem.Allocator, other: ExistingLine, line: NewLine) !f32 {
    var score: f32 = 0;
    if (other.vector) |vector| {
        // The vector is of Dream's wording, which is the first wording of a line
        // a person edited.
        const wording = if (other.origin_text.len > 0) other.origin_text else other.text;
        if (try vectorSimilarity(arena, wording, vector, line.text, line.vector)) |similarity| score = similarity;
    }
    if (try sameIdea(arena, other.text, line.text)) score = @max(score, 1.0);
    if (other.origin_text.len > 0 and try sameIdea(arena, other.origin_text, line.text)) score = @max(score, 1.0);
    return score;
}

fn closeTo(arena: std.mem.Allocator, other: ExistingLine, line: NewLine) !bool {
    return (try closeness(arena, other, line)) > 0;
}

// --- Page text ---

/// A line as a page shows it. `written` is the newest day a source said it, or
/// for a line a person wrote, the day it was last changed. `sources` counts the
/// distinct sources that say it.
pub const PageLine = struct {
    id: i64,
    text: []const u8,
    written: []const u8,
    sources: usize,
    /// A person wrote it, or edited it.
    by_you: bool,
};

fn newestFirst(_: void, left: PageLine, right: PageLine) bool {
    const order = std.mem.order(u8, left.written, right.written);
    if (order != .eq) return order == .gt;
    if (left.sources != right.sources) return left.sources > right.sources;
    return left.id > right.id;
}

fn mostSupportedFirst(_: void, left: PageLine, right: PageLine) bool {
    if (left.sources != right.sources) return left.sources > right.sources;
    return newestFirst({}, left, right);
}

/// The lines a page shows: the 12 with the newest day, and the 4 more that the
/// most sources say, each once, newest first. About you leaves out a Dream line
/// that fewer than two sources say, unless a person wrote or pinned it
/// (`by_you`). Lives in `arena`.
pub fn selectPageLines(arena: std.mem.Allocator, lines: []const PageLine, about: bool) ![]PageLine {
    var eligible = std.ArrayList(PageLine).empty;
    for (lines) |line| {
        if (about and !line.by_you and line.sources < about_min_sources) continue;
        try eligible.append(arena, line);
    }
    const by_day = try arena.dupe(PageLine, eligible.items);
    std.mem.sort(PageLine, by_day, {}, newestFirst);
    const by_support = try arena.dupe(PageLine, eligible.items);
    std.mem.sort(PageLine, by_support, {}, mostSupportedFirst);

    var chosen = std.ArrayList(PageLine).empty;
    for (by_day[0..@min(by_day.len, page_newest_lines)]) |line| try chosen.append(arena, line);
    var added: usize = 0;
    for (by_support) |line| {
        if (added >= page_most_supported_lines) break;
        var already = false;
        for (chosen.items) |other| {
            if (other.id == line.id) already = true;
        }
        if (already) continue;
        try chosen.append(arena, line);
        added += 1;
    }
    std.mem.sort(PageLine, chosen.items, {}, newestFirst);
    return chosen.toOwnedSlice(arena);
}

/// The text of a page, built from its lines and the person's note, with no model:
///
///     written 2026-03-10, from 3 sources: Priya is moving to Austin in June.
///     written 2026-02-01, from 1 source: Priya works at a bakery.
///     written 2026-01-04, by you: Priya's birthday is in May.
///
///     Your notes:
///     <the note>
///
/// The lines are chosen by `selectPageLines`. Hidden lines never reach it.
/// Empty when there is nothing to show. Lives in `arena`.
pub fn pageText(arena: std.mem.Allocator, lines: []const PageLine, note: []const u8, about: bool) ![]u8 {
    const chosen = try selectPageLines(arena, lines, about);
    var out = std.ArrayList(u8).empty;
    for (chosen) |line| {
        if (out.items.len > 0) try out.append(arena, '\n');
        if (line.sources == 0) {
            try out.print(arena, "written {s}, by you: {s}", .{ line.written, line.text });
        } else if (line.sources == 1) {
            try out.print(arena, "written {s}, from 1 source: {s}", .{ line.written, line.text });
        } else {
            try out.print(arena, "written {s}, from {d} sources: {s}", .{ line.written, line.sources, line.text });
        }
    }
    const trimmed_note = std.mem.trim(u8, note, " \t\r\n");
    if (trimmed_note.len > 0) {
        if (out.items.len > 0) try out.appendSlice(arena, "\n\n");
        try out.appendSlice(arena, "Your notes:\n");
        try out.appendSlice(arena, trimmed_note);
    }
    return out.toOwnedSlice(arena);
}

// --- Tests ---

fn expectWindows(text: []const u8, max_bytes: usize, expected: []const []const u8) !void {
    const windows = try splitWindows(std.testing.allocator, text, max_bytes);
    defer std.testing.allocator.free(windows);
    try std.testing.expectEqual(expected.len, windows.len);
    for (expected, windows) |want, got| try std.testing.expectEqualStrings(want, got);
}

test "short text is one window" {
    try expectWindows("One paragraph.", 100, &.{"One paragraph."});
    try expectWindows("", 100, &.{});
    try expectWindows("  \n\n \n\n", 100, &.{});
}

test "windows pack whole paragraphs and start a new one when the next does not fit" {
    try expectWindows("aaaa\n\nbbbb\n\ncccc", 10, &.{ "aaaa\n\nbbbb", "cccc" });
    try expectWindows("aaaa\n\nbbbb\n\ncccc", 4, &.{ "aaaa", "bbbb", "cccc" });
    try expectWindows("aaaa\n\n\n\nbbbb", 100, &.{"aaaa\n\n\n\nbbbb"});
    // The text between two paragraphs stays inside a window that holds both.
    try expectWindows("one\n\ntwo\n\nthree\n\nfour", 12, &.{ "one\n\ntwo", "three\n\nfour" });
}

test "a paragraph longer than a window is cut at a space, and no name is split" {
    try expectWindows("Lunch with Priya Raman today", 20, &.{ "Lunch with Priya ", "Raman today" });
    // A paragraph that follows a long one starts a window of its own.
    try expectWindows("aaaa bbbb cccc dddd\n\neeee", 10, &.{ "aaaa bbbb ", "cccc dddd", "eeee" });
}

test "a long word with no space is cut on a character boundary" {
    // Each é is two bytes, so a cut at 5 would split one.
    const text = "ééééééééé";
    const windows = try splitWindows(std.testing.allocator, text, 5);
    defer std.testing.allocator.free(windows);
    try std.testing.expectEqual(@as(usize, 5), windows.len);
    var total: usize = 0;
    for (windows) |window| {
        try std.testing.expect(std.unicode.utf8ValidateSlice(window));
        try std.testing.expect(window.len <= 5);
        total += window.len;
    }
    try std.testing.expectEqual(text.len, total);
}

test "every window of long text fits and together they hold every word" {
    var text = std.ArrayList(u8).empty;
    defer text.deinit(std.testing.allocator);
    for (0..400) |index| {
        try text.print(std.testing.allocator, "Paragraph {d} says Priya went to Austin with Sam.", .{index});
        try text.appendSlice(std.testing.allocator, if (index % 3 == 0) "\n\n" else " ");
    }
    const windows = try splitWindows(std.testing.allocator, text.items, window_bytes);
    defer std.testing.allocator.free(windows);
    try std.testing.expect(windows.len > 2);
    var priyas: usize = 0;
    for (windows) |window| {
        try std.testing.expect(window.len <= window_bytes);
        priyas += std.mem.count(u8, window, "Priya");
    }
    try std.testing.expectEqual(@as(usize, 400), priyas);
}

fn expectCleaned(raw: []const u8, expected: []const u8) !void {
    const cleaned = try cleanName(std.testing.allocator, raw);
    defer std.testing.allocator.free(cleaned);
    try std.testing.expectEqualStrings(expected, cleaned);
}

test "a cleaned name has no possessive, marks, or extra spaces" {
    try expectCleaned("Mom's", "Mom");
    try expectCleaned("Mom\u{2019}s", "Mom");
    try expectCleaned("  Garden   Shed ", "Garden Shed");
    try expectCleaned("\"Biscuit\"", "Biscuit");
    try expectCleaned("Priya.", "Priya");
    try expectCleaned("James'", "James");
    try expectCleaned("Chris", "Chris");
    try expectCleaned("O'Brien's", "O'Brien");
    try expectCleaned("", "");
    try expectCleaned("   ", "");
}

test "two spellings of a name share a key" {
    const allocator = std.testing.allocator;
    const first = try normalizeName(allocator, "MOM's");
    defer allocator.free(first);
    const second = try normalizeName(allocator, "mom");
    defer allocator.free(second);
    try std.testing.expectEqualStrings(first, second);

    const accented = try normalizeName(allocator, "\u{00C9}lodie");
    defer allocator.free(accented);
    try std.testing.expectEqualStrings("\u{00E9}lodie", accented);

    const curly = try normalizeName(allocator, "O\u{2019}Brien");
    defer allocator.free(curly);
    try std.testing.expectEqualStrings("o'brien", curly);
}

test "a capitalized name matches its capitals and a lower case name matches any case" {
    // The verb is not the name.
    try std.testing.expect(!appearsInText("I will go to the park.", "Will"));
    try std.testing.expect(appearsInText("Will came by for lunch.", "Will"));
    try std.testing.expect(appearsInText("I saw Will at noon.", "Will"));
    try std.testing.expect(!appearsInText("WILL IS HERE", "Will"));
    // A name written in lower case matches any case, as it may have been typed.
    try std.testing.expect(appearsInText("Called Mom today.", "mom"));
    try std.testing.expect(appearsInText("called mom today.", "mom"));
    try std.testing.expect(appearsInText("called MOM today.", "mom"));
}

test "a name matches whole words, with a possessive, at either end of the text" {
    try std.testing.expect(appearsInText("Mom's birthday is Friday.", "Mom"));
    try std.testing.expect(appearsInText("Mom\u{2019}s birthday is Friday.", "Mom"));
    try std.testing.expect(appearsInText("Priya", "Priya"));
    try std.testing.expect(appearsInText("Lunch with Priya.", "Priya"));
    try std.testing.expect(appearsInText("\"Priya,\" she said.", "Priya"));
    // Part of a longer word is not the name.
    try std.testing.expect(!appearsInText("Priyanka came by.", "Priya"));
    try std.testing.expect(!appearsInText("Sampson came by.", "Sam"));
    try std.testing.expect(!appearsInText("The Samurai film.", "Sam"));
    try std.testing.expect(!appearsInText("Mama called.", "Mom"));
    // A name of several words.
    try std.testing.expect(appearsInText("Still stuck on the Garden Shed project.", "Garden Shed"));
    try std.testing.expect(!appearsInText("Still stuck on the garden shed project.", "Garden Shed"));
    try std.testing.expect(appearsInText("Dinner at Caf\u{00E9} Rouge.", "Caf\u{00E9} Rouge"));
    try std.testing.expect(!appearsInText("Dinner at Cafe Rouge.", "Caf\u{00E9} Rouge"));
    try std.testing.expect(!appearsInText("", "Priya"));
    try std.testing.expect(!appearsInText("Priya", ""));
}

test "a Chinese or Japanese name is found with no spaces around it" {
    // Han characters and kana have no spaces between words, so each one ends a
    // word, as search reads them.
    try std.testing.expect(appearsInText("昨日は田中さんと会った。", "田中"));
    try std.testing.expect(appearsInText("我和王伟去了北京。", "王伟"));
    try std.testing.expect(appearsInText("我和王伟去了北京。", "北京"));
    try std.testing.expect(appearsInText("マイクさんが来た", "マイク"));
    try std.testing.expect(!appearsInText("我和王伟去了北京。", "上海"));
    // A Latin name next to Han characters still needs its whole word.
    try std.testing.expect(appearsInText("和Sam去了", "Sam"));
    try std.testing.expect(!appearsInText("和Samuel去了", "Sam"));
}

test "a name of several words is found across a line break or extra spaces" {
    try std.testing.expect(appearsInText("Walked by Lake\nUnion today.", "Lake Union"));
    try std.testing.expect(appearsInText("Walked by Lake  Union today.", "Lake Union"));
    try std.testing.expect(!appearsInText("Walked by LakeUnion today.", "Lake Union"));
    try std.testing.expect(!appearsInText("Walked by Lake.Union today.", "Lake Union"));
}

fn expectNames(names: Names, expected: []const []const u8) !void {
    try std.testing.expectEqual(expected.len, names.items.len);
    for (expected, names.items) |want, got| try std.testing.expectEqualStrings(want, got.name);
}

test "names the window does not hold are dropped" {
    const allocator = std.testing.allocator;
    const window = "Lunch with Priya today. She is moving to Austin in June. I will tell Mom's friend.";
    const reply =
        \\{"names":[
        \\{"name":"Priya","kind":"person","also":[]},
        \\{"name":"Austin","kind":"place","also":[]},
        \\{"name":"Boston","kind":"place","also":[]},
        \\{"name":"Will","kind":"person","also":[]},
        \\{"name":"Mom's","kind":"person","also":[]}
        \\]}
    ;
    const names = try parseNames(allocator, reply, window);
    defer names.deinit(allocator);
    // Boston is not in the text, and Will is only the verb. Mom's is Mom.
    try expectNames(names, &.{ "Priya", "Austin", "Mom" });
    try std.testing.expectEqual(Kind.person, names.items[0].kind);
    try std.testing.expectEqual(Kind.place, names.items[1].kind);
}

test "the writer, the chat, and empty names are dropped" {
    const allocator = std.testing.allocator;
    const window = "User: I told Sage about it. Sage said me too. Then Priya called.";
    const reply =
        \\{"names":[
        \\{"name":"I","kind":"person","also":[]},
        \\{"name":"me","kind":"person","also":[]},
        \\{"name":"Sage","kind":"person","also":[]},
        \\{"name":"User","kind":"person","also":[]},
        \\{"name":"  ","kind":"person","also":[]},
        \\{"name":"","kind":"person","also":[]},
        \\{"name":"Priya","kind":"person","also":[]}
        \\]}
    ;
    const names = try parseNames(allocator, reply, window);
    defer names.deinit(allocator);
    try expectNames(names, &.{"Priya"});
}

test "an other name stays only when the window holds it too" {
    const allocator = std.testing.allocator;
    const window = "My brother Daniel called. Everyone calls him Danny, but Dan is what Mom says.";
    const reply =
        \\{"names":[{"name":"Daniel","kind":"person","also":["Danny","Danielle","Daniel","Dan","dan","Mom's"]}]}
    ;
    const names = try parseNames(allocator, reply, window);
    defer names.deinit(allocator);
    try expectNames(names, &.{"Daniel"});
    // Danielle is not in the text. Daniel is the name itself, and dan repeats Dan.
    // The cap is three.
    try std.testing.expectEqual(@as(usize, 3), names.items[0].also.len);
    try std.testing.expectEqualStrings("Danny", names.items[0].also[0]);
    try std.testing.expectEqualStrings("Dan", names.items[0].also[1]);
    try std.testing.expectEqualStrings("Mom", names.items[0].also[2]);
}

test "a name of a kind Sage does not list is dropped" {
    const allocator = std.testing.allocator;
    const reply =
        \\{"names":[{"name":"Acme","kind":"company","also":[]},{"name":"Priya","kind":"Person","also":[]},{"name":"Austin","also":[]}]}
    ;
    const names = try parseNames(allocator, reply, "Priya works at Acme in Austin.");
    defer names.deinit(allocator);
    try expectNames(names, &.{"Priya"});
}

test "a reply that is not names has none" {
    const allocator = std.testing.allocator;
    for ([_][]const u8{ "", "I could not find any.", "{\"names\":\"Priya\"}", "{\"other\":[]}", "[1,2]", "{\"names\":[1,\"Priya\",{\"name\":3}]}" }) |reply| {
        const names = try parseNames(allocator, reply, "Priya called.");
        defer names.deinit(allocator);
        try std.testing.expectEqual(@as(usize, 0), names.items.len);
    }
    // A reply in a code fence still parses.
    const fenced = try parseNames(allocator, "```json\n{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}\n```", "Priya called.");
    defer fenced.deinit(allocator);
    try expectNames(fenced, &.{"Priya"});
}

test "a window's reply holds at most as many names as the schema allows" {
    const allocator = std.testing.allocator;
    var text = std.ArrayList(u8).empty;
    defer text.deinit(allocator);
    var reply = std.ArrayList(u8).empty;
    defer reply.deinit(allocator);
    try reply.appendSlice(allocator, "{\"names\":[");
    for (0..30) |index| {
        try text.print(allocator, "Person{d} ", .{index});
        if (index > 0) try reply.append(allocator, ',');
        try reply.print(allocator, "{{\"name\":\"Person{d}\",\"kind\":\"person\",\"also\":[]}}", .{index});
    }
    try reply.appendSlice(allocator, "]}");
    const names = try parseNames(allocator, reply.items, text.items);
    defer names.deinit(allocator);
    try std.testing.expectEqual(ollama.names_per_window, names.items.len);
}

fn cacheOf(cache: *NameCache, entries: []const struct { []const u8, i64, bool }) !void {
    for (entries) |entry| try cache.put(entry[0], entry[1], entry[2]);
}

fn named(name: []const u8, kind: Kind, also: []const []const u8) FoundName {
    return .{ .name = name, .kind = kind, .also = also };
}

test "a name matches a topic by its name or an other name, however it is cased" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    var cache = NameCache.init(std.testing.allocator);
    defer cache.deinit();
    try cacheOf(&cache, &.{ .{ "Priya", 7, false }, .{ "Mom", 3, false }, .{ "Mother", 3, false }, .{ "Biscuit", 9, false } });

    const plan_result = try plan(arena.allocator(), &cache, &.{
        named("priya", .person, &.{}),
        named("Mother", .person, &.{}),
        named("Biscuit's", .pet, &.{}),
    });
    try std.testing.expectEqual(@as(usize, 0), plan_result.new_topics.len);
    try std.testing.expectEqual(@as(usize, 3), plan_result.targets.len);
    try std.testing.expectEqual(@as(i64, 7), plan_result.targets[0].existing);
    try std.testing.expectEqual(@as(i64, 3), plan_result.targets[1].existing);
    try std.testing.expectEqual(@as(i64, 9), plan_result.targets[2].existing);
}

test "a name goes to a topic that has one of its other names" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    var cache = NameCache.init(std.testing.allocator);
    defer cache.deinit();
    try cacheOf(&cache, &.{.{ "Danny", 4, false }});

    const plan_result = try plan(arena.allocator(), &cache, &.{named("Daniel", .person, &.{"Danny"})});
    try std.testing.expectEqual(@as(usize, 0), plan_result.new_topics.len);
    try std.testing.expectEqual(@as(i64, 4), plan_result.targets[0].existing);
}

test "a hidden topic is never made again and its mention is not recorded" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    var cache = NameCache.init(std.testing.allocator);
    defer cache.deinit();
    try cacheOf(&cache, &.{ .{ "Sam", 5, true }, .{ "Samuel", 5, true } });

    const plan_result = try plan(arena.allocator(), &cache, &.{
        named("Sam", .person, &.{}),
        named("Samuel's", .person, &.{}),
        named("Sammy", .person, &.{"Samuel"}),
        named("Priya", .person, &.{}),
    });
    // Only Priya is new. Nothing stands in for Sam, however he is named.
    try std.testing.expectEqual(@as(usize, 1), plan_result.new_topics.len);
    try std.testing.expectEqualStrings("Priya", plan_result.new_topics[0].name);
    try std.testing.expectEqual(@as(usize, 1), plan_result.targets.len);
    try std.testing.expectEqual(@as(usize, 0), plan_result.targets[0].created);
}

test "a visible topic wins over a hidden one that goes by the same name" {
    var cache = NameCache.init(std.testing.allocator);
    defer cache.deinit();
    try cacheOf(&cache, &.{ .{ "Sam", 2, true }, .{ "sam", 8, false }, .{ "SAM", 11, false } });
    try std.testing.expectEqual(@as(i64, 8), cache.find("sam").?.id);
    try std.testing.expect(!cache.find("sam").?.hidden);
}

test "new names become new topics once, with the other names the text gives them" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    var cache = NameCache.init(std.testing.allocator);
    defer cache.deinit();
    try cacheOf(&cache, &.{.{ "Austin", 1, false }});

    const plan_result = try plan(arena.allocator(), &cache, &.{
        named("Daniel", .person, &.{"Danny"}),
        named("Austin", .place, &.{}),
        named("danny", .person, &.{}),
        named("Daniel", .person, &.{ "Dan", "Danny" }),
        named("Biscuit", .pet, &.{}),
    });
    try std.testing.expectEqual(@as(usize, 2), plan_result.new_topics.len);
    try std.testing.expectEqualStrings("Daniel", plan_result.new_topics[0].name);
    try std.testing.expectEqual(Kind.person, plan_result.new_topics[0].kind);
    try std.testing.expectEqual(@as(usize, 2), plan_result.new_topics[0].aliases.items.len);
    try std.testing.expectEqualStrings("Danny", plan_result.new_topics[0].aliases.items[0]);
    try std.testing.expectEqualStrings("Dan", plan_result.new_topics[0].aliases.items[1]);
    try std.testing.expectEqualStrings("Biscuit", plan_result.new_topics[1].name);
    // Daniel, the old Austin, and Biscuit. Danny joined Daniel.
    try std.testing.expectEqual(@as(usize, 3), plan_result.targets.len);
    try std.testing.expectEqual(@as(usize, 0), plan_result.targets[0].created);
    try std.testing.expectEqual(@as(i64, 1), plan_result.targets[1].existing);
    try std.testing.expectEqual(@as(usize, 1), plan_result.targets[2].created);
}

test "a source records at most max_names topics" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var cache = NameCache.init(std.testing.allocator);
    defer cache.deinit();
    var names = std.ArrayList(FoundName).empty;
    for (0..max_names + 20) |index| {
        const name = try std.fmt.allocPrint(a, "Person{d}", .{index});
        try names.append(a, .{ .name = name, .kind = .person });
    }
    const plan_result = try plan(a, &cache, names.items);
    try std.testing.expectEqual(max_names, plan_result.new_topics.len);
    try std.testing.expectEqual(max_names, plan_result.targets.len);
}

// --- Lines: excerpts, checks, merging, pages ---

fn entryInput(arena: std.mem.Allocator, text: []const u8, day: []const u8) !Input {
    const pieces = try arena.alloc(Piece, 1);
    pieces[0] = .{ .start = 0, .end = text.len, .origin = 0 };
    return .{ .text = text, .pieces = pieces, .days = .{ .fallback = day } };
}

fn expectLines(reply: []const u8, text: []const u8, names: []const []const u8, expected_texts: []const []const u8) !void {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const input = try entryInput(arena.allocator(), text, "2026-03-14");
    const found = try parseLines(arena.allocator(), reply, input, names);
    try std.testing.expectEqual(expected_texts.len, found.len);
    for (expected_texts, found) |want, got| try std.testing.expectEqualStrings(want, got.text);
}

const priya_text = "Lunch with Priya today. She is moving to Austin in June. I might visit her in the fall.";

test "an excerpt is the paragraphs that name the topic, in order, with the label cut" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const text = "User: Called Mom today.\n\nUser: Work was long.\n\nUser: Mom's birthday is Friday.\nWe need a cake.\n\nA paragraph about Sam.";
    const excerpt = try buildExcerpt(a, text, &.{ "Mom", "Mother" }, .{ .fallback = "2026-09-01" }, max_excerpt_bytes);
    try std.testing.expectEqualStrings("Called Mom today.\n\nMom's birthday is Friday.\nWe need a cake.", excerpt.text);
    try std.testing.expectEqual(@as(usize, 2), excerpt.pieces.len);

    // A topic no paragraph names has an empty excerpt.
    const none = try buildExcerpt(a, text, &.{"Priya"}, .{ .fallback = "2026-09-01" }, max_excerpt_bytes);
    try std.testing.expectEqual(@as(usize, 0), none.text.len);
    try std.testing.expectEqual(@as(usize, 0), none.pieces.len);

    // A name matches by the same rules as the names step: a capitalized name
    // keeps its capitals, so the verb is not Will.
    const verb = try buildExcerpt(a, "I will go.\n\nWill came by.", &.{"Will"}, .{}, max_excerpt_bytes);
    try std.testing.expectEqualStrings("Will came by.", verb.text);
}

test "an excerpt stops at the byte limit and cuts a first paragraph that is too long around the name" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    // Three paragraphs of 40 bytes. A limit of 100 holds two of them.
    const forty = "Priya said something about the trip, ok.";
    const text = forty ++ "\n\n" ++ forty ++ "\n\n" ++ forty;
    const excerpt = try buildExcerpt(a, text, &.{"Priya"}, .{}, 100);
    try std.testing.expectEqual(@as(usize, 2), excerpt.pieces.len);
    try std.testing.expect(excerpt.text.len <= 100);

    // One long paragraph, with the name in the middle, is cut to a window that
    // holds the name and starts and ends at spaces.
    var long = std.ArrayList(u8).empty;
    for (0..300) |_| try long.appendSlice(a, "filler words ");
    try long.appendSlice(a, "then Priya called. ");
    for (0..300) |_| try long.appendSlice(a, "more words ");
    const cut = try buildExcerpt(a, long.items, &.{"Priya"}, .{}, 200);
    try std.testing.expect(cut.text.len <= 200);
    try std.testing.expect(std.mem.indexOf(u8, cut.text, "Priya") != null);
    try std.testing.expect(cut.text[0] != ' ' and cut.text[cut.text.len - 1] != ' ');
    // The window says where it came from in the source.
    try std.testing.expectEqual(@as(usize, 1), cut.pieces.len);
    const piece = cut.pieces[0];
    try std.testing.expect(std.mem.eql(u8, long.items[piece.origin..][0 .. piece.end - piece.start], cut.text));
}

test "a line whose quote is in the text is kept, ignoring case, spacing, and punctuation" {
    const reply =
        \\{"lines":[
        \\{"text":"Priya is moving to Austin in June.","quote":"she is moving to AUSTIN in june"},
        \\{"text":"Priya is moving to Austin in June.","quote":"She is moving to Austin in June."}
        \\]}
    ;
    // The second repeats the first, so one line stays.
    try expectLines(reply, priya_text, &.{"Priya"}, &.{"Priya is moving to Austin in June."});
}

test "a line is dropped when its quote is not in the text" {
    const reply =
        \\{"lines":[
        \\{"text":"Priya is moving to Boston in June.","quote":"She is moving to Boston in June."},
        \\{"text":"Priya lives in Austin.","quote":""},
        \\{"text":"","quote":"She is moving to Austin in June."},
        \\{"text":"Priya works at a bakery.","quote":"Austin"},
        \\{"text":"Priya is moving to Austin in June.","quote":"She is moving to Austin in June."}
        \\]}
    ;
    // A quote the text does not hold, an empty quote, an empty line, and a quote
    // of one word, all drop.
    try expectLines(reply, priya_text, &.{"Priya"}, &.{"Priya is moving to Austin in June."});
}

test "a line is dropped when a name, a number, or a date is not in its quote" {
    const text = "Dinner with Priya on Friday. She started at Acme in 2024. We met at 7.";
    const reply =
        \\{"lines":[
        \\{"text":"Priya started at Acme in 2025.","quote":"She started at Acme in 2024."},
        \\{"text":"Priya started at Globex in 2024.","quote":"She started at Acme in 2024."},
        \\{"text":"Priya started at Acme in March.","quote":"She started at Acme in 2024."},
        \\{"text":"Priya started at Acme in 2024.","quote":"She started at Acme in 2024."},
        \\{"text":"Priya met them at 8.","quote":"We met at 7."},
        \\{"text":"Priya met them on 2026-03-10.","quote":"We met at 7."}
        \\]}
    ;
    // The number, the company, and the month are not in the quote, and neither
    // is a date the model made up. The line that matches its quote stays.
    try expectLines(reply, text, &.{"Priya"}, &.{"Priya started at Acme in 2024."});
}

test "the topic's own names need not be in the quote, and a capital that starts a sentence says nothing" {
    const text = "Mom called. She is retiring in June. Biscuit needs a vet visit.";
    const reply =
        \\{"lines":[
        \\{"text":"Mom is retiring in June.","quote":"She is retiring in June."},
        \\{"text":"Mother is retiring in June.","quote":"She is retiring in June."},
        \\{"text":"Retiring in June, says Biscuit.","quote":"She is retiring in June."}
        \\]}
    ;
    // Mother is one of the topic's other names. Biscuit is not, and not in the
    // quote, so the last line drops.
    try expectLines(reply, text, &.{ "Mom", "Mother" }, &.{ "Mom is retiring in June.", "Mother is retiring in June." });

    // A capital at the start of a sentence says nothing, so it is not checked.
    const initial =
        \\{"lines":[{"text":"Retires in June. Soon.","quote":"She is retiring in June."}]}
    ;
    try expectLines(initial, text, &.{"Mom"}, &.{"Retires in June. Soon."});
}

test "a line drops a not, never, maybe, might, or if that its quote has" {
    const text = "I might move to Austin. I am not vegetarian. I never drink coffee. I will go if it rains. I don't smoke. I am thinking about a new job. I want to learn Spanish.";
    const reply =
        \\{"lines":[
        \\{"text":"Moved to Austin.","quote":"I might move to Austin."},
        \\{"text":"Is vegetarian.","quote":"I am not vegetarian."},
        \\{"text":"Drinks coffee.","quote":"I never drink coffee."},
        \\{"text":"Will go.","quote":"I will go if it rains."},
        \\{"text":"Smokes.","quote":"I don't smoke."},
        \\{"text":"Has a new job.","quote":"I am thinking about a new job."}
        \\]}
    ;
    try expectLines(reply, text, &.{}, &.{});
    try expectLines(
        \\{"lines":[{"text":"Learns Spanish.","quote":"I want to learn Spanish."}]}
    , text, &.{}, &.{});

    // The same lines, with the doubt kept, stay. A reply holds at most six.
    const kept =
        \\{"lines":[
        \\{"text":"Might move to Austin.","quote":"I might move to Austin."},
        \\{"text":"Is not vegetarian.","quote":"I am not vegetarian."},
        \\{"text":"Never drinks coffee.","quote":"I never drink coffee."},
        \\{"text":"Will go if it rains.","quote":"I will go if it rains."},
        \\{"text":"Doesn't smoke.","quote":"I don't smoke."},
        \\{"text":"Is thinking about a new job.","quote":"I am thinking about a new job."}
        \\]}
    ;
    try expectLines(kept, text, &.{}, &.{
        "Might move to Austin.",
        "Is not vegetarian.",
        "Never drinks coffee.",
        "Will go if it rains.",
        "Doesn't smoke.",
        "Is thinking about a new job.",
    });
    const wants =
        \\{"lines":[{"text":"Wants to learn Spanish.","quote":"I want to learn Spanish."}]}
    ;
    try expectLines(wants, text, &.{}, &.{"Wants to learn Spanish."});
}

test "a quote cut short of the sentence's not, might, or if does not drop the doubt" {
    const text = "I might move to Austin next year. I don't think Sam will sell the house. Priya is moving to Denver.";
    const reply =
        \\{"lines":[
        \\{"text":"Moving to Austin next year.","quote":"move to Austin next year"},
        \\{"text":"Sam will sell the house.","quote":"Sam will sell the house"},
        \\{"text":"Priya is moving to Denver.","quote":"Priya is moving to Denver"}
        \\]}
    ;
    try expectLines(reply, text, &.{"Priya"}, &.{"Priya is moving to Denver."});
    // With the doubt kept, the line stays.
    try expectLines(
        \\{"lines":[{"text":"Might move to Austin next year.","quote":"move to Austin next year"}]}
    , text, &.{}, &.{"Might move to Austin next year."});

    // May the month keeps no doubt. May at the start of a line does.
    const month = "I might move to Austin in May.";
    try expectLines(
        \\{"lines":[{"text":"Moving to Austin in May.","quote":"I might move to Austin in May."}]}
    , month, &.{}, &.{});
    try expectLines(
        \\{"lines":[{"text":"May move to Austin in May.","quote":"I might move to Austin in May."}]}
    , month, &.{}, &.{"May move to Austin in May."});
}

test "a line cannot start with a name the text gives someone else" {
    const text = "Dinner with Priya and Sam. She is moving to Austin in June.";
    const reply =
        \\{"lines":[
        \\{"text":"Sam is moving to Austin in June.","quote":"She is moving to Austin in June."},
        \\{"text":"Priya is moving to Austin in June.","quote":"She is moving to Austin in June."}
        \\]}
    ;
    try expectLines(reply, text, &.{"Priya"}, &.{"Priya is moving to Austin in June."});
    // A word that starts a line and that the text never uses as a name still
    // says nothing, and neither does I.
    try expectLines(
        \\{"lines":[{"text":"Moving to Austin in June.","quote":"She is moving to Austin in June."}]}
    , text, &.{"Priya"}, &.{"Moving to Austin in June."});
    try expectLines(
        \\{"lines":[{"text":"I like tea.","quote":"like tea and coffee"}]}
    , "Mom and I like tea and coffee.", &.{}, &.{"I like tea."});
}

test "a reply keeps at most as many lines as the schema allows, and a reply that is not lines has none" {
    var reply = std.ArrayList(u8).empty;
    defer reply.deinit(std.testing.allocator);
    var text = std.ArrayList(u8).empty;
    defer text.deinit(std.testing.allocator);
    try reply.appendSlice(std.testing.allocator, "{\"lines\":[");
    for (0..10) |index| {
        try text.print(std.testing.allocator, "Priya visited place{d} alone. ", .{index});
        if (index > 0) try reply.append(std.testing.allocator, ',');
        try reply.print(std.testing.allocator, "{{\"text\":\"Priya visited place{d} alone.\",\"quote\":\"Priya visited place{d} alone.\"}}", .{ index, index });
    }
    try reply.appendSlice(std.testing.allocator, "]}");
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const input = try entryInput(arena.allocator(), text.items, "2026-03-14");
    const found = try parseLines(arena.allocator(), reply.items, input, &.{"Priya"});
    try std.testing.expectEqual(ollama.lines_per_call, found.len);

    for ([_][]const u8{ "", "none", "{\"lines\":\"x\"}", "{\"other\":[]}", "[1]", "{\"lines\":[1,{\"text\":3}]}" }) |bad| {
        try expectLines(bad, priya_text, &.{"Priya"}, &.{});
    }
    // A reply in a code fence still parses.
    try expectLines(
        "```json\n{\"lines\":[{\"text\":\"Priya is moving to Austin in June.\",\"quote\":\"She is moving to Austin in June.\"}]}\n```",
        priya_text,
        &.{"Priya"},
        &.{"Priya is moving to Austin in June."},
    );
}

test "a line's day is set by code: the entry's day, or the day of the message the quote is in" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const reply =
        \\{"lines":[
        \\{"text":"Priya got a dog.","quote":"Priya got a dog on the weekend.","said_on":"1999-01-01"},
        \\{"text":"Priya moved to Austin.","quote":"Priya moved to Austin last summer."}
        \\]}
    ;
    // An entry is one day, whatever the model says.
    const entry_text = "Priya got a dog on the weekend. Priya moved to Austin last summer.";
    const entry = try parseLines(a, reply, try entryInput(a, entry_text, "2026-03-10"), &.{"Priya"});
    try std.testing.expectEqual(@as(usize, 2), entry.len);
    for (entry) |line| try std.testing.expectEqualStrings("2026-03-10", line.said_on);

    // A chat's messages were written on different days. The excerpt keeps where
    // each paragraph came from.
    const chat = "User: Priya got a dog on the weekend.\n\nUser: Hi.\n\nUser: Priya moved to Austin last summer.";
    const spans = [_]DaySpan{
        .{ .end = "User: Priya got a dog on the weekend.".len, .day = "2026-02-01".* },
        .{ .end = "User: Priya got a dog on the weekend.\n\nUser: Hi.".len, .day = "2026-02-02".* },
        .{ .end = chat.len, .day = "2026-02-03".* },
    };
    const days: Days = .{ .spans = &spans, .fallback = "2026-02-03" };
    const excerpt = try buildExcerpt(a, chat, &.{"Priya"}, days, max_excerpt_bytes);
    const lines = try parseLines(a, reply, excerpt, &.{"Priya"});
    try std.testing.expectEqual(@as(usize, 2), lines.len);
    try std.testing.expectEqualStrings("2026-02-01", lines[0].said_on);
    try std.testing.expectEqualStrings("2026-02-03", lines[1].said_on);

    // A chat with no time on a message uses the fallback day.
    const untimed = try buildExcerpt(a, chat, &.{"Priya"}, .{ .fallback = "2026-01-15" }, max_excerpt_bytes);
    const fallback = try parseLines(a, reply, untimed, &.{"Priya"});
    for (fallback) |line| try std.testing.expectEqualStrings("2026-01-15", line.said_on);
}

test "About you reads windows, asks before each call, and stops when it is told to" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    // Three windows of text, so a source this long would get three calls.
    var text = std.ArrayList(u8).empty;
    for (0..3) |window| {
        for (0..130) |_| try text.print(a, "I like walking in the evening number {d}. ", .{window});
        try text.appendSlice(a, "\n\n");
    }

    const Caller = struct {
        calls: usize = 0,
        stop_after: usize,
        epoch: *std.atomic.Value(u64),
        arena: std.mem.Allocator,

        fn call(self: *@This(), window: []const u8) ![]u8 {
            _ = window;
            self.calls += 1;
            if (self.calls == self.stop_after) _ = self.epoch.fetchAdd(1, .acq_rel);
            return self.arena.dupe(u8, "{\"lines\":[]}");
        }
    };
    // `call` takes the caller by value in the real code, so wrap the pointer.
    const ByPointer = struct {
        inner: *Caller,
        fn call(self: @This(), window: []const u8) ![]u8 {
            return self.inner.call(window);
        }
    };

    var epoch = std.atomic.Value(u64).init(7);
    var running: Caller = .{ .stop_after = 100, .epoch = &epoch, .arena = a };
    const all = try findAboutLinesWith(a, text.items, .{}, .{ .epoch = &epoch, .expected = 7 }, ByPointer{ .inner = &running });
    try std.testing.expectEqual(@as(usize, 0), all.len);
    try std.testing.expectEqual(@as(usize, 3), running.calls);

    // The run is stopped while the first call is out: no second call is made.
    var stopped: Caller = .{ .stop_after = 1, .epoch = &epoch, .arena = a };
    try std.testing.expectError(error.DreamStopped, findAboutLinesWith(a, text.items, .{}, .{ .epoch = &epoch, .expected = 8 }, ByPointer{ .inner = &stopped }));
    try std.testing.expectEqual(@as(usize, 0), stopped.calls);

    epoch.store(10, .release);
    var late: Caller = .{ .stop_after = 1, .epoch = &epoch, .arena = a };
    try std.testing.expectError(error.DreamStopped, findAboutLinesWith(a, text.items, .{}, .{ .epoch = &epoch, .expected = 10 }, ByPointer{ .inner = &late }));
    try std.testing.expectEqual(@as(usize, 1), late.calls);
}

test "the names step asks before each window, and a lock stops it" {
    const allocator = std.testing.allocator;
    var text = std.ArrayList(u8).empty;
    defer text.deinit(allocator);
    for (0..3) |window| {
        for (0..160) |_| try text.print(allocator, "Priya went out with Sam on walk {d}. ", .{window});
        try text.appendSlice(allocator, "\n\n");
    }

    const Caller = struct {
        calls: usize = 0,
        lock_after: usize,

        fn call(self: *@This(), window: []const u8) ![]u8 {
            _ = window;
            self.calls += 1;
            // Locking sets this flag, and each call from then on unloads its model.
            if (self.calls == self.lock_after) ollama.unload_after_request.store(true, .release);
            return std.testing.allocator.dupe(u8, "{\"names\":[{\"name\":\"Priya\",\"kind\":\"person\",\"also\":[]}]}");
        }
    };
    const ByPointer = struct {
        inner: *Caller,
        fn call(self: @This(), window: []const u8) ![]u8 {
            return self.inner.call(window);
        }
    };

    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);
    var running: Caller = .{ .lock_after = 100 };
    const names = try findNamesWith(allocator, text.items, .{}, ByPointer{ .inner = &running });
    defer names.deinit(allocator);
    try std.testing.expectEqual(@as(usize, 3), running.calls);
    try std.testing.expectEqual(@as(usize, 3), names.items.len);

    var locking: Caller = .{ .lock_after = 1 };
    try std.testing.expectError(error.DreamStopped, findNamesWith(allocator, text.items, .{}, ByPointer{ .inner = &locking }));
    // The window in flight finished, and no other window was sent.
    try std.testing.expectEqual(@as(usize, 1), locking.calls);
    // A lock that is already on sends nothing at all.
    var after_lock: Caller = .{ .lock_after = 100 };
    try std.testing.expectError(error.DreamStopped, findNamesWith(allocator, text.items, .{}, ByPointer{ .inner = &after_lock }));
    try std.testing.expectEqual(@as(usize, 0), after_lock.calls);
}

fn vec(angle_cos: f32) [2]f32 {
    return .{ angle_cos, @sqrt(1 - angle_cos * angle_cos) };
}

test "a new line joins a line it matches at the merge value, and stands alone below it" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const base = [2]f32{ 1, 0 };
    const existing = [_]ExistingLine{.{ .id = 5, .hidden = false, .text = "Priya is moving to Austin.", .vector = &base }};

    const at = vec(merge_similarity + 0.005);
    const near = vec(merge_similarity - 0.01);
    const actions = try planMerge(a, &existing, &.{
        .{ .text = "Priya will relocate to Texas.", .vector = &at },
        .{ .text = "Priya sells ceramics online.", .vector = &near },
    });
    try std.testing.expectEqual(@as(i64, 5), actions[0].support);
    try std.testing.expect(actions[1] == .insert);

    // A second line for the same existing line adds no second support from the
    // same source.
    const twice = try planMerge(a, &existing, &.{
        .{ .text = "Priya will relocate to Texas.", .vector = &at },
        .{ .text = "Priya is going to live in Texas.", .vector = &at },
    });
    try std.testing.expectEqual(@as(i64, 5), twice[0].support);
    try std.testing.expect(twice[1] == .drop);
}

test "a line with the same words joins a line that has no vector, such as one you wrote" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const unrelated = vec(0.1);
    const existing = [_]ExistingLine{
        .{ .id = 8, .hidden = false, .text = "Priya's birthday is in May.", .vector = null },
        // An edited line keeps Dream's first wording to match on.
        .{ .id = 9, .hidden = false, .text = "Priya's favorite coffee shop", .origin_text = "Priya works near the lake.", .vector = null },
    };
    const actions = try planMerge(a, &existing, &.{
        .{ .text = "priya's birthday is in may", .vector = &unrelated },
        .{ .text = "Priya works near the lake.", .vector = &unrelated },
        .{ .text = "Priya is allergic to nuts.", .vector = &unrelated },
    });
    try std.testing.expectEqual(@as(i64, 8), actions[0].support);
    try std.testing.expectEqual(@as(i64, 9), actions[1].support);
    try std.testing.expect(actions[2] == .insert);
}

test "a line close to a hidden line, or to a hidden line's first wording, is dropped" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const hidden_vector = [2]f32{ 1, 0 };
    const existing = [_]ExistingLine{
        .{ .id = 1, .hidden = true, .text = "Priya hates cilantro.", .vector = &hidden_vector },
        .{ .id = 2, .hidden = true, .text = "Something a person typed", .origin_text = "Priya is moving to Austin in June.", .vector = null },
    };
    const same_meaning = vec(0.95);
    const far = vec(0.2);
    const actions = try planMerge(a, &existing, &.{
        .{ .text = "Priya dislikes cilantro a lot.", .vector = &same_meaning },
        .{ .text = "Priya is moving to Austin in June!", .vector = &far },
        .{ .text = "Priya runs a bakery.", .vector = &far },
    });
    try std.testing.expect(actions[0] == .drop);
    try std.testing.expect(actions[1] == .drop);
    try std.testing.expect(actions[2] == .insert);
}

test "two new lines that say the same thing from one source make one line" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const first = [2]f32{ 1, 0 };
    const close = vec(0.97);
    const other = vec(0.3);
    const actions = try planMerge(a, &.{}, &.{
        .{ .text = "Priya runs a bakery.", .vector = &first },
        .{ .text = "Priya owns a bakery.", .vector = &close },
        .{ .text = "Priya runs a bakery.", .vector = &other },
    });
    try std.testing.expect(actions[0] == .insert);
    try std.testing.expect(actions[1] == .drop);
    try std.testing.expect(actions[2] == .drop);
}

fn pageLine(id: i64, text: []const u8, written: []const u8, sources: usize, by_you: bool) PageLine {
    return .{ .id = id, .text = text, .written = written, .sources = sources, .by_you = by_you };
}

test "a page shows the 12 newest lines and the 4 most supported, once each, newest first" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    var lines = std.ArrayList(PageLine).empty;
    // Twenty lines, one a day, each said by one source. Three old lines are
    // said by many sources.
    for (0..20) |index| {
        const day = try std.fmt.allocPrint(a, "2026-03-{d:0>2}", .{index + 1});
        const text = try std.fmt.allocPrint(a, "Line {d}.", .{index});
        const sources: usize = switch (index) {
            0 => 9,
            1 => 8,
            2 => 7,
            3 => 6,
            4 => 5,
            else => 1,
        };
        try lines.append(a, pageLine(@intCast(index + 1), text, day, sources, false));
    }
    const chosen = try selectPageLines(a, lines.items, false);
    // The 12 newest are lines 8 to 19, and the 4 most supported that are not
    // among them are lines 0 to 3.
    try std.testing.expectEqual(@as(usize, 16), chosen.len);
    try std.testing.expectEqualStrings("Line 19.", chosen[0].text);
    try std.testing.expectEqualStrings("Line 8.", chosen[11].text);
    try std.testing.expectEqualStrings("Line 3.", chosen[12].text);
    try std.testing.expectEqualStrings("Line 0.", chosen[15].text);
    for (chosen, 0..) |line, index| {
        for (chosen[index + 1 ..]) |other| try std.testing.expect(line.id != other.id);
    }
}

test "page text names the day, the sources, and your note" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const lines = [_]PageLine{
        pageLine(1, "Priya is moving to Austin in June.", "2026-03-10", 3, false),
        pageLine(2, "Priya works at a bakery.", "2026-02-01", 1, false),
        pageLine(3, "Priya's birthday is in May.", "2026-01-04", 0, true),
    };
    const text = try pageText(a, &lines, "  Ask about her move.\n", false);
    try std.testing.expectEqualStrings(
        "written 2026-03-10, from 3 sources: Priya is moving to Austin in June.\n" ++
            "written 2026-02-01, from 1 source: Priya works at a bakery.\n" ++
            "written 2026-01-04, by you: Priya's birthday is in May.\n\n" ++
            "Your notes:\nAsk about her move.",
        text,
    );
    // A note alone is a page, and nothing at all is empty.
    try std.testing.expectEqualStrings("Your notes:\nOnly this.", try pageText(a, &.{}, "Only this.", false));
    try std.testing.expectEqual(@as(usize, 0), (try pageText(a, &.{}, "", false)).len);
}

test "About you shows lines that two sources say, and lines you wrote or pinned" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const lines = [_]PageLine{
        pageLine(1, "Has been vegetarian since 2020.", "2026-03-10", 2, false),
        pageLine(2, "Likes tea.", "2026-03-09", 1, false),
        pageLine(3, "Runs in the morning.", "2026-03-08", 5, false),
        pageLine(4, "Plays the cello.", "2026-01-01", 0, true),
        pageLine(5, "Edited by you.", "2026-02-02", 1, true),
    };
    const text = try pageText(a, &lines, "", true);
    try std.testing.expect(std.mem.indexOf(u8, text, "vegetarian") != null);
    try std.testing.expect(std.mem.indexOf(u8, text, "Runs in the morning") != null);
    try std.testing.expect(std.mem.indexOf(u8, text, "cello") != null);
    try std.testing.expect(std.mem.indexOf(u8, text, "Edited by you") != null);
    // One source is not enough for a line Dream wrote and nobody pinned.
    try std.testing.expect(std.mem.indexOf(u8, text, "Likes tea") == null);
    // A topic's page shows it.
    try std.testing.expect(std.mem.indexOf(u8, try pageText(a, &lines, "", false), "Likes tea") != null);
}

test "two words are the same idea when they are the same words or nearly all of them" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expect(try sameIdea(a, "Priya runs a bakery.", "priya RUNS a bakery"));
    try std.testing.expect(try sameIdea(a, "Priya runs a small bakery in Austin near the lake.", "Priya runs a small bakery in Austin near the park."));
    try std.testing.expect(!try sameIdea(a, "Priya runs a bakery.", "Priya sells a bakery."));
    try std.testing.expect(!try sameIdea(a, "", "Priya."));
    try std.testing.expect(!try sameIdea(a, "Priya runs a bakery.", "Sam runs a bakery."));
}

test "lines that differ by a not, a might, or a number are never the same line" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    // By their words: nine of ten words are shared, but one says the opposite.
    try std.testing.expect(!try sameIdea(a, "Priya is moving to Austin with her husband in June.", "Priya is not moving to Austin with her husband in June."));
    try std.testing.expect(!try sameIdea(a, "Priya is moving to Austin with her husband in June.", "Priya might be moving to Austin with her husband in June."));
    try std.testing.expect(!try sameIdea(a, "Priya is moving to Austin with her husband in June 2025.", "Priya is moving to Austin with her husband in June 2026."));
    // A number both say, or a doubt both keep, is the same.
    try std.testing.expect(try sameIdea(a, "Priya turned 30 in May.", "priya turned 30 in may"));
    try std.testing.expect(try sameIdea(a, "Priya is not moving to Austin.", "Priya is not moving to Austin!"));

    // By their vectors: a vector puts a line and its opposite close together,
    // here as the same vector.
    const moving = [4]f32{ 1, 0, 0, 0 };
    const birthday = [4]f32{ 0, 1, 0, 0 };
    const cilantro = [4]f32{ 0, 0, 1, 0 };
    const day = [4]f32{ 0, 0, 0, 1 };
    const existing = [_]ExistingLine{
        .{ .id = 1, .hidden = false, .text = "Priya is moving to Austin.", .vector = &moving },
        .{ .id = 2, .hidden = false, .text = "Priya turned 30 in May.", .vector = &birthday },
        .{ .id = 3, .hidden = true, .text = "Priya likes cilantro.", .vector = &cilantro },
        .{ .id = 4, .hidden = false, .text = "Priya's party is on May 3.", .vector = &day },
    };
    const actions = try planMerge(a, &existing, &.{
        .{ .text = "Priya is not moving to Austin.", .vector = &moving },
        .{ .text = "Priya turned 31 in May.", .vector = &birthday },
        .{ .text = "Priya doesn't like cilantro.", .vector = &cilantro },
    });
    try std.testing.expect(actions[0] == .insert);
    try std.testing.expect(actions[1] == .insert);
    try std.testing.expect(actions[2] == .insert);
    // The same words with the same vector still join, and so does the same
    // number written another way.
    const again = try planMerge(a, &existing, &.{
        .{ .text = "Priya turned 30 in May!", .vector = &birthday },
        .{ .text = "Priya has a party on May 3rd.", .vector = &day },
    });
    try std.testing.expectEqual(@as(i64, 2), again[0].support);
    try std.testing.expectEqual(@as(i64, 4), again[1].support);
    // Two new lines of one source that say opposite things are both kept.
    const fresh = try planMerge(a, &.{}, &.{
        .{ .text = "Sam is moving to Austin.", .vector = &moving },
        .{ .text = "Sam is not moving to Austin.", .vector = &moving },
    });
    try std.testing.expect(fresh[0] == .insert);
    try std.testing.expect(fresh[1] == .insert);
}
