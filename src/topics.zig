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
//
// A line is one of the user's own sentences. The model only picks sentences, by
// quoting them, and it writes nothing of its own: a reworded line can swap its
// subject ("With Marissa, I let myself believe" becomes "Marissa let herself
// believe"), and no code check can catch that. Code finds each quote in the text,
// widens it to the whole sentence it sits in, and keeps that sentence word for
// word if it names the topic, or if it says I, me, or my for About you.

/// The version of the About you step. A source whose `dream_state.about_version`
/// is below this is pending as About you work in a memory build. Raise it when a
/// change to the step means every source should be read again.
pub const about_version: i64 = 1;

/// A topic has a page when a person pinned it, or this many sources name it.
/// Dream turns only the mentions of such a topic into lines.
pub const page_min_sources: usize = 3;

/// A topic's excerpt of one source is at most this many bytes: the paragraphs
/// that name the topic, in order.
pub const max_excerpt_bytes: usize = 1500;
/// The longest sentence Sage keeps whole. A longer one is cut at a word near the
/// quote, and each cut is marked with an ellipsis.
pub const max_sentence_bytes: usize = 400;
/// The longest quote Sage reads from a reply. A longer one is a paragraph, not a
/// sentence.
pub const max_quote_bytes: usize = 1000;
/// A quote of fewer words than this cannot say which sentence it means, so it is
/// dropped.
const min_quote_words: usize = 2;
/// About you reads a source in windows like the names step does, and stops after
/// this many, so one source writes at most `about_windows * quotes_per_call`
/// lines and its write stays inside the store's 64 statements.
pub const about_windows: usize = 3;
pub const max_lines_per_source: usize = about_windows * ollama.quotes_per_call;
/// A page shows this many of the lines with the newest day.
pub const page_newest_lines: usize = 12;

/// The local day of each stretch of a source's text. A chat's messages are sent
/// on different days, and a line's day is the day its sentence was written.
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
    /// The piece was cut out of a line of the source, before its start or after
    /// its end, so the sentence at that edge goes on in the source.
    cut_front: bool = false,
    cut_back: bool = false,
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

    /// Whether `span` is the first sentence of a piece whose start was cut, so
    /// the sentence's own start is not in the text.
    fn cutBefore(self: Input, span: Span) bool {
        for (self.pieces) |piece| {
            if (!piece.cut_front or span.start < piece.start or span.start >= piece.end) continue;
            if (isBlank(self.text[piece.start..span.start])) return true;
        }
        return false;
    }

    /// Whether `span` is the last sentence of a piece whose end was cut, and no
    /// mark ends it, so the sentence goes on past the text.
    fn cutAfter(self: Input, span: Span) bool {
        if (span.closed) return false;
        for (self.pieces) |piece| {
            if (!piece.cut_back or span.end <= piece.start or span.end > piece.end) continue;
            if (isBlank(self.text[span.end..piece.end])) return true;
        }
        return false;
    }
};

fn isBlank(text: []const u8) bool {
    return std.mem.trim(u8, text, " \t\r\n").len == 0;
}

/// Whether a piece of `source` from `start` up to `end` was cut out of a line:
/// at its start, when the text before it does not end a line, and at its end,
/// when the text after it does not start a new one.
fn cutEdges(source: []const u8, start: usize, end: usize) struct { front: bool, back: bool } {
    const front = start > 0 and source[start - 1] != '\n' and source[start - 1] != '\r';
    const back = end > start and end < source.len and source[end] != '\n' and source[end] != '\r' and source[end - 1] != '\n';
    return .{ .front = front, .back = back };
}

/// One window of a source, as a lines call reads it. `window` is a slice of
/// `source`. A window cut out of a long paragraph says so at each cut edge.
pub fn windowInput(arena: std.mem.Allocator, source: []const u8, window: []const u8, days: Days) !Input {
    const origin = @intFromPtr(window.ptr) - @intFromPtr(source.ptr);
    const edges = cutEdges(source, origin, origin + window.len);
    const pieces = try arena.alloc(Piece, 1);
    pieces[0] = .{ .start = 0, .end = window.len, .origin = origin, .cut_front = edges.front, .cut_back = edges.back };
    return .{ .text = window, .pieces = pieces, .days = days };
}

/// The paragraphs of `source` that name the topic, in order, joined with a blank
/// line, up to `max_bytes`. `names` are the topic's name and other names, found
/// by the same rules the names step uses. A User label at the start of a
/// paragraph is left out. A first paragraph longer than the room is cut to a
/// window around the name, and its piece says which edges were cut, so a
/// sentence there reads as cut. A later paragraph that does not fit is skipped.
/// The result lives in `arena`, and is empty when no paragraph names the topic.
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
        const edges = cutEdges(paragraph, from, to);
        try pieces.append(arena, .{
            .start = piece_start,
            .end = out.items.len,
            .origin = start + from,
            .cut_front = edges.front,
            .cut_back = edges.back,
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

/// One of the user's sentences that passed every check, with the day code gave
/// it. Both live in the arena the parse used.
pub const FoundLine = struct {
    /// The sentence, word for word. It is the line, and also the quote stored
    /// with the source that said it.
    text: []const u8,
    said_on: []const u8,
};

/// What a sentence must have to become a line.
pub const Scope = union(enum) {
    /// A topic's page: the sentence names the topic, by one of these names. They
    /// are the topic's name and other names, and match by the rules of
    /// `findInText`: whole words, capitals kept, possessives allowed.
    topic: []const []const u8,
    /// About you: the sentence has a first-person word.
    about,
};

/// Read one reply and turn each quote into a line. `input` is the text the model
/// read. A quote is dropped when:
///
/// - it is empty, too long, or has fewer than two words,
/// - it is not in the input, ignoring case, spacing, and punctuation,
/// - no sentence it sits in passes `scope`: the sentence must name the topic,
///   or for About you it must have I, I'm, I've, I'd, I'll, me, my, mine, or
///   myself. When the input holds the quote more than once, the first place
///   whose sentence passes is the one kept, or
/// - the sentence repeats an earlier one of this reply, ignoring case, spacing,
///   and punctuation.
///
/// A line is the whole sentence the quote sits in, copied from `input` as it was
/// written, with a User label left off. See `sentenceAround` for where a
/// sentence ends, for what happens to one over `max_sentence_bytes`, and for one
/// that runs past an edge where `input` was cut out of its source. The day
/// is `input`'s day for the place the quote was found, never the model's. At most
/// `ollama.quotes_per_call` quotes are read. A reply that holds no JSON object
/// has no lines. Everything lives in `arena`.
pub fn parseQuotes(
    arena: std.mem.Allocator,
    reply: []const u8,
    input: Input,
    scope: Scope,
) ![]FoundLine {
    const json_text = ollama.salvageJsonObject(reply) orelse return &.{};
    var parsed = std.json.parseFromSlice(std.json.Value, arena, json_text, .{ .allocate = .alloc_always }) catch return &.{};
    defer parsed.deinit();
    if (parsed.value != .object) return &.{};
    const list = parsed.value.object.get("quotes") orelse return &.{};
    if (list != .array) return &.{};

    const haystack = try foldText(arena, input.text);
    const spans = try sentenceSpans(arena, input.text);
    var kept = std.ArrayList(FoundLine).empty;
    var keys = std.ArrayList([]const u8).empty;
    for (list.array.items, 0..) |item, index| {
        if (index >= ollama.quotes_per_call) break;
        const raw = switch (item) {
            .string => |value| value,
            else => continue,
        };
        const quote = try collapseSpaces(arena, raw);
        if (quote.len == 0 or quote.len > max_quote_bytes) continue;
        if (wordCount(quote) < min_quote_words) continue;

        // The text may hold the quote more than once, and the first place need
        // not pass: "said she loves the garden" can be Mom's sentence before it
        // is Priya's. Each place is tried in order.
        const needle = try foldText(arena, quote);
        var search_from: usize = 0;
        var chosen: ?struct { sentence: []const u8, start: usize } = null;
        while (quoteAt(haystack, needle, search_from)) |found| {
            search_from = found.next;
            const around = (try sentenceAround(arena, input, spans, found.start, found.end)) orelse continue;
            const sentence = try withoutBold(arena, around);
            if (!passesScope(sentence, scope)) continue;
            chosen = .{ .sentence = sentence, .start = found.start };
            break;
        }
        const sentence = (chosen orelse continue).sentence;

        const key = (try foldText(arena, sentence)).bytes;
        if (key.len == 0) continue;
        var repeated = false;
        for (keys.items) |earlier| {
            if (std.mem.eql(u8, earlier, key)) repeated = true;
        }
        if (repeated) continue;
        try keys.append(arena, key);
        try kept.append(arena, .{ .text = sentence, .said_on = input.dayAt(chosen.?.start) });
    }
    return kept.toOwnedSlice(arena);
}

/// Whether a sentence may become a line under `scope`.
fn passesScope(sentence: []const u8, scope: Scope) bool {
    switch (scope) {
        .topic => |names| {
            for (names) |name| {
                if (findInText(sentence, name) != null) return true;
            }
            return false;
        },
        .about => return hasFirstPerson(sentence),
    }
}

/// Whether the sentence has a first-person word: I, me, my, mine, or myself. The
/// apostrophe ends a word, so I'm, I've, I'd, and I'll each have the word I. A
/// lower-case i counts, because a journal is often written fast, but not the i of
/// "i.e.".
fn hasFirstPerson(sentence: []const u8) bool {
    var tokens = Tokens{ .text = sentence };
    while (tokens.next()) |token| {
        const word = sentence[token.start..token.end];
        for ([_][]const u8{ "i", "me", "my", "mine", "myself" }) |first_person| {
            if (!sameWord(word, first_person)) continue;
            if (word.len == 1 and word[0] == 'i' and token.end < sentence.len and sentence[token.end] == '.') break;
            return true;
        }
    }
    return false;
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

/// Whether two texts are the same sentence, ignoring case, spacing, and
/// punctuation. Two texts with no word in them are not.
pub fn sameSentence(arena: std.mem.Allocator, left: []const u8, right: []const u8) !bool {
    const a = (try foldText(arena, left)).bytes;
    if (a.len == 0) return false;
    return std.mem.eql(u8, a, (try foldText(arena, right)).bytes);
}

/// Where the folded quote is in the folded text, at or after the folded offset
/// `from`, as offsets in the original text: `start` is its first character and
/// `end` is past the start of its last one. `next` is the folded offset to look
/// from for the place after this one. Null when the text does not hold it there.
fn quoteAt(haystack: Folded, needle: Folded, from: usize) ?struct { start: usize, end: usize, next: usize } {
    if (needle.bytes.len == 0 or from >= haystack.bytes.len) return null;
    const index = std.mem.indexOfPos(u8, haystack.bytes, from, needle.bytes) orelse return null;
    return .{
        .start = haystack.origin[index],
        .end = haystack.origin[index + needle.bytes.len - 1] + 1,
        .next = index + 1,
    };
}

// --- Sentences ---

/// A sentence of a text, as offsets: its first byte, and past its last.
/// `closed` says a `.`, `!`, or `?` ends it, not a line break or the end of the
/// text.
const Span = struct { start: usize, end: usize, closed: bool = false };

/// The sentences of `text`, in order. A sentence ends at a `.`, `!`, or `?` that
/// is followed by white space or the end of the text, with any closing quote or
/// bracket after it, and at every line break. A `.` does not end one when it is
/// inside a decimal such as 3.5, or when it ends an abbreviation such as Dr, St,
/// or e.g, or a single capital letter that is an initial. White space between
/// sentences is in none.
fn sentenceSpans(arena: std.mem.Allocator, text: []const u8) ![]Span {
    var spans = std.ArrayList(Span).empty;
    var start: ?usize = null;
    var at: usize = 0;
    while (at < text.len) {
        const byte = text[at];
        if (start == null) {
            if (isSpace(byte)) {
                at += 1;
                continue;
            }
            start = at;
        }
        if (byte == '\n') {
            try pushSpan(arena, &spans, text, start.?, at, false);
            start = null;
            at += 1;
            continue;
        }
        if (byte == '.' or byte == '!' or byte == '?') {
            if (sentenceEndAfter(text, start.?, at)) |end| {
                try pushSpan(arena, &spans, text, start.?, end, true);
                start = null;
                at = end;
                continue;
            }
        }
        at += 1;
    }
    if (start) |from| try pushSpan(arena, &spans, text, from, text.len, false);
    return spans.toOwnedSlice(arena);
}

fn pushSpan(arena: std.mem.Allocator, spans: *std.ArrayList(Span), text: []const u8, start: usize, end: usize, closed: bool) !void {
    var stop = end;
    while (stop > start and isSpace(text[stop - 1])) stop -= 1;
    if (stop > start) try spans.append(arena, .{ .start = start, .end = stop, .closed = closed });
}

/// Where the sentence that started at `start` ends when the `.`, `!`, or `?` at
/// `at` ends it, or null when that mark does not end one.
fn sentenceEndAfter(text: []const u8, start: usize, at: usize) ?usize {
    var end = at + 1;
    while (end < text.len) {
        const byte = text[end];
        if (byte == '.' or byte == '!' or byte == '?' or byte == '"' or byte == '\'' or byte == ')' or byte == ']' or byte == '}') {
            end += 1;
            continue;
        }
        const decoded = search.decodeAt(text, end);
        // Closing quotes, double and single, and a closing guillemet.
        if (decoded.valid and (decoded.cp == 0x201D or decoded.cp == 0x2019 or decoded.cp == 0xBB)) {
            end += decoded.width;
            continue;
        }
        break;
    }
    // A mark with a letter or a digit right after it is inside a word or a
    // number, such as 3.5, example.com, or e.g.
    if (end < text.len and !isSpace(text[end])) return null;
    if (text[at] == '.' and endsAbbreviation(text, start, at)) return null;
    return end;
}

/// Words that end in a `.` without ending a sentence, in lower case. A
/// sentence that does end with one is read as running on, which keeps more of
/// the text and never less.
const abbreviations = [_][]const u8{
    "dr",  "mr",   "mrs", "ms",  "mx",     "st",  "mt",   "jr",  "sr",  "prof",
    "sgt", "capt", "lt",  "col", "gen",    "gov", "sen",  "rep", "rev", "vs",
    "fig", "inc",  "ltd", "co",  "dept",   "ave", "blvd", "e.g", "i.e", "a.m",
    "p.m", "u.s",  "u.k", "cf",  "approx",
};

/// Whether the word before the `.` at `at` is an abbreviation, or a single capital
/// letter that is an initial, as in "J. Smith". The word is the letters and dots
/// back to a space.
fn endsAbbreviation(text: []const u8, start: usize, at: usize) bool {
    var from = at;
    while (from > start and (std.ascii.isAlphabetic(text[from - 1]) or text[from - 1] == '.')) from -= 1;
    const word = text[from..at];
    if (word.len == 0) return false;
    if (word.len == 1 and std.ascii.isUpper(word[0]) and word[0] != 'I') return true;
    if (word.len > 6) return false;
    var lower: [6]u8 = undefined;
    for (word, 0..) |byte, index| lower[index] = std.ascii.toLower(byte);
    for (abbreviations) |abbreviation| {
        if (std.mem.eql(u8, abbreviation, lower[0..word.len])) return true;
    }
    return false;
}

/// The sentence or sentences of `input` that the quote at `quote_start` up to
/// `quote_end` sits in, as `spans` cut it up: from the start of the first to the
/// end of the last. It is copied from the text as it was written, with each User
/// label left off and runs of white space made one space.
///
/// Over `max_sentence_bytes`, the span of whole sentences the quote needs is as
/// short as it gets, so the text is cut instead: a window of about that many
/// bytes around the quote, which starts and ends at a space, with an ellipsis
/// where the text was cut. A sentence that runs past an edge where `input` was
/// cut out of its source gets an ellipsis at that edge too, so a piece of a
/// sentence never reads as the whole of one. Null when nothing is left.
fn sentenceAround(arena: std.mem.Allocator, input: Input, spans: []const Span, quote_start: usize, quote_end: usize) !?[]const u8 {
    const text = input.text;
    var first: ?usize = null;
    var last: usize = 0;
    for (spans, 0..) |span, index| {
        if (first == null and span.end > quote_start) first = index;
        if (span.start < quote_end) last = index;
    }
    const from_index = first orelse return null;
    if (last < from_index) last = from_index;
    const edges: Edges = .{ .front = input.cutBefore(spans[from_index]), .back = input.cutAfter(spans[last]) };

    var joined = std.ArrayList(u8).empty;
    if (edges.front) try joined.appendSlice(arena, ellipsis);
    const words_at = joined.items.len;
    for (spans[from_index .. last + 1]) |span| {
        const piece = try collapseSpaces(arena, lineText(text, span.start, span.end));
        if (piece.len == 0) continue;
        if (joined.items.len > words_at) try joined.append(arena, ' ');
        try joined.appendSlice(arena, piece);
    }
    if (joined.items.len == words_at) return null;
    if (joined.items.len - words_at <= max_sentence_bytes) {
        if (edges.back) try joined.appendSlice(arena, ellipsis);
        return try joined.toOwnedSlice(arena);
    }
    return cutAround(arena, text, spans[from_index].start, spans[last].end, quote_start, quote_end, edges);
}

const ellipsis = "\u{2026}";

/// Whether the text a sentence comes from was cut short at its start or its end.
const Edges = struct { front: bool = false, back: bool = false };

/// `text` without a User label at its start, and the space after it.
fn withoutLabel(text: []const u8) []const u8 {
    if (!std.mem.startsWith(u8, text, "User:")) return text;
    return std.mem.trimStart(u8, text["User:".len..], " \t\r\n");
}

/// `text[from..to]` without a User label, and, when it starts a line, without the
/// Markdown marks a line can start with. An entry body is Markdown, and "- [ ] "
/// is not part of the sentence after it.
fn lineText(text: []const u8, from: usize, to: usize) []const u8 {
    const label_free = withoutLabel(text[from..to]);
    if (!startsLine(text, from)) return label_free;
    return withoutLineMarks(label_free);
}

/// Whether only spaces or tabs come before `at` on its line.
fn startsLine(text: []const u8, at: usize) bool {
    var back = at;
    while (back > 0) : (back -= 1) {
        const byte = text[back - 1];
        if (byte == '\n') return true;
        if (byte != ' ' and byte != '\t') return false;
    }
    return true;
}

/// `text` without the Markdown marks at its start: a heading's #s, a quote's >,
/// a list item's -, *, or +, and a task's [ ] or [x]. A mark is followed by a
/// space, so a hashtag stays.
fn withoutLineMarks(text: []const u8) []const u8 {
    var rest = text;
    while (true) {
        const mark_len = lineMarkLen(rest);
        if (mark_len == 0) return rest;
        rest = std.mem.trimStart(u8, rest[mark_len..], " \t");
    }
}

fn lineMarkLen(text: []const u8) usize {
    if (text.len == 0) return 0;
    var len: usize = 0;
    if (std.mem.startsWith(u8, text, "[ ]") or std.mem.startsWith(u8, text, "[x]") or std.mem.startsWith(u8, text, "[X]")) {
        len = 3;
    } else if (text[0] == '#') {
        while (len < text.len and len < 6 and text[len] == '#') len += 1;
    } else if (text[0] == '>' or text[0] == '-' or text[0] == '*' or text[0] == '+') {
        len = 1;
    } else return 0;
    if (len < text.len and text[len] != ' ' and text[len] != '\t') return 0;
    return len;
}

/// `text` without Markdown's bold marks, `**`, with white space collapsed again.
fn withoutBold(arena: std.mem.Allocator, text: []const u8) ![]const u8 {
    if (std.mem.indexOf(u8, text, "**") == null) return text;
    return collapseSpaces(arena, try std.mem.replaceOwned(u8, arena, text, "**", ""));
}

/// A window of `text[from..to]` of about `max_sentence_bytes` that holds the quote
/// at `quote_start` up to `quote_end`, or its start when it is longer. The window
/// starts after a space and ends at one, unless the quote leaves no choice, and
/// an ellipsis marks each end that is cut, here or where `edges` says the text
/// was already cut.
fn cutAround(arena: std.mem.Allocator, text: []const u8, from: usize, to: usize, quote_start: usize, quote_end: usize, edges: Edges) !?[]const u8 {
    const room = max_sentence_bytes;
    const quote_len = quote_end - quote_start;
    var start = quote_start;
    if (quote_len < room) start -= @min(quote_start - from, (room - quote_len) / 2);
    var stop = @min(start + room, to);
    // The text ends before the window does, so the window moves back to fill.
    if (stop == to and stop - start < room) start = if (to - from > room) to - room else from;

    const cut_front = start > from;
    if (cut_front) {
        // Start after the next space, unless the quote comes first.
        while (start < quote_start and !isSpace(text[start - 1])) start += 1;
    }
    const cut_back = stop < to;
    if (cut_back) {
        // End at the last space before the cut, but keep the quote when it fits.
        const floor = if (quote_end <= stop) quote_end else start;
        var back = stop;
        while (back > floor and !isSpace(text[back])) back -= 1;
        stop = if (back > start and isSpace(text[back])) back else ollama.utf8SafeEnd(text, start, stop - start);
    }

    const label_free = if (cut_front) text[start..stop] else lineText(text, start, stop);
    const middle = try collapseSpaces(arena, label_free);
    if (middle.len == 0) return null;
    var out = std.ArrayList(u8).empty;
    if (cut_front or edges.front) try out.appendSlice(arena, ellipsis);
    try out.appendSlice(arena, middle);
    if (cut_back or edges.back) try out.appendSlice(arena, ellipsis);
    return try out.toOwnedSlice(arena);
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
    return parseQuotes(arena, try reply, input, .{ .topic = names });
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
        const found = try parseQuotes(arena, reply, input, .about);
        for (found) |line| {
            var repeated = false;
            for (all.items) |earlier| {
                if (try sameSentence(arena, earlier.text, line.text)) repeated = true;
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
    /// Dream's sentence before a person edited the line, or empty.
    origin_text: []const u8 = "",
    /// Dream wrote it and no person has pinned or edited it.
    plain: bool = true,
};

pub const MergeAction = union(enum) {
    /// The sentence repeats one a person hid, or one this source already gave.
    drop,
    /// Add the source as support for an existing line, by id.
    support: i64,
    /// The sentence is new.
    insert,
};

/// Decide what each new sentence becomes, in order. All from one source, which
/// supports a line at most once. Sentences are the same when they are equal
/// ignoring case, spacing, and punctuation, and nothing else makes two the same:
///
/// - A sentence equal to a hidden line, or to the original sentence of one, is
///   dropped, so what a person hid does not come back.
/// - A sentence equal to a visible line, or to the original sentence of an edited
///   one, adds this source as support for that line.
/// - A sentence equal to an earlier new one of this source is dropped.
/// - Any other sentence is new.
///
/// The model never sees an existing line, and nothing here changes one.
pub fn planMerge(arena: std.mem.Allocator, existing: []const ExistingLine, fresh: []const []const u8) ![]MergeAction {
    const actions = try arena.alloc(MergeAction, fresh.len);
    var supported = std.ArrayList(i64).empty;
    for (fresh, 0..) |text, index| {
        actions[index] = try planOne(arena, existing, fresh[0..index], actions[0..index], &supported, text);
    }
    return actions;
}

fn planOne(
    arena: std.mem.Allocator,
    existing: []const ExistingLine,
    earlier: []const []const u8,
    earlier_actions: []const MergeAction,
    supported: *std.ArrayList(i64),
    text: []const u8,
) !MergeAction {
    for (existing) |other| {
        if (other.hidden and try lineSays(arena, other, text)) return .drop;
    }
    for (existing) |other| {
        if (other.hidden or !try lineSays(arena, other, text)) continue;
        for (supported.items) |used| {
            if (used == other.id) return .drop;
        }
        try supported.append(arena, other.id);
        return .{ .support = other.id };
    }
    for (earlier, earlier_actions) |other, action| {
        if (action == .insert and try sameSentence(arena, other, text)) return .drop;
    }
    return .insert;
}

/// Whether a line says `text`: its sentence does, or the sentence it had before
/// a person edited it.
pub fn lineSays(arena: std.mem.Allocator, line: ExistingLine, text: []const u8) !bool {
    if (try sameSentence(arena, line.text, text)) return true;
    return line.origin_text.len > 0 and try sameSentence(arena, line.origin_text, text);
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
    /// A person wrote it, edited it, or added it from About you's suggestions.
    by_you: bool,
};

fn newestFirst(_: void, left: PageLine, right: PageLine) bool {
    const order = std.mem.order(u8, left.written, right.written);
    if (order != .eq) return order == .gt;
    if (left.sources != right.sources) return left.sources > right.sources;
    return left.id > right.id;
}

/// The lines a page shows: the 12 with the newest day, newest first. About you
/// shows only the lines a person wrote, edited, or added (`by_you`), so a
/// suggestion nobody added never reaches Chat. Lives in `arena`.
pub fn selectPageLines(arena: std.mem.Allocator, lines: []const PageLine, about: bool) ![]PageLine {
    var eligible = std.ArrayList(PageLine).empty;
    for (lines) |line| {
        if (about and !line.by_you) continue;
        try eligible.append(arena, line);
    }
    std.mem.sort(PageLine, eligible.items, {}, newestFirst);
    const shown = @min(eligible.items.len, page_newest_lines);
    return try arena.dupe(PageLine, eligible.items[0..shown]);
}

/// The text of a page, built from its lines and the person's note, with no model:
///
///     written 2026-03-10: Priya is moving to Austin in June. (in 3 sources)
///     written 2026-02-01: Priya works at a bakery.
///
///     Your notes:
///     <the note>
///
/// Each line is the person's own sentence, word for word. It says "in N sources"
/// only when more than one source says it. The lines are chosen by
/// `selectPageLines`. Hidden lines never reach it. Empty when there is nothing
/// to show. Lives in `arena`.
pub fn pageText(arena: std.mem.Allocator, lines: []const PageLine, note: []const u8, about: bool) ![]u8 {
    const chosen = try selectPageLines(arena, lines, about);
    var out = std.ArrayList(u8).empty;
    for (chosen) |line| {
        if (out.items.len > 0) try out.append(arena, '\n');
        try out.print(arena, "written {s}: {s}", .{ line.written, line.text });
        if (line.sources > 1) try out.print(arena, " (in {d} sources)", .{line.sources});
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

// --- Lines: excerpts, sentences, merging, pages ---

fn entryInput(arena: std.mem.Allocator, text: []const u8, day: []const u8) !Input {
    const pieces = try arena.alloc(Piece, 1);
    pieces[0] = .{ .start = 0, .end = text.len, .origin = 0 };
    return .{ .text = text, .pieces = pieces, .days = .{ .fallback = day } };
}

fn expectLines(reply: []const u8, text: []const u8, scope: Scope, expected_texts: []const []const u8) !void {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const input = try entryInput(arena.allocator(), text, "2026-03-14");
    const found = try parseQuotes(arena.allocator(), reply, input, scope);
    try std.testing.expectEqual(expected_texts.len, found.len);
    for (expected_texts, found) |want, got| try std.testing.expectEqualStrings(want, got.text);
}

const priya_text = "Lunch with Priya today. Priya is moving to Austin in June. I might visit Priya in the fall.";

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

test "a sentence that the excerpt's edge cuts is marked as cut, not passed off as whole" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    // One paragraph longer than the excerpt. Priya is named first, and again in
    // a sentence that runs past where the excerpt ends.
    var text = std.ArrayList(u8).empty;
    try text.appendSlice(a, "Priya came by. ");
    for (0..48) |_| try text.appendSlice(a, "We talked about nothing much. ");
    try text.appendSlice(a, "Priya is moving to Austin is what Mom thinks, but I doubt it will happen.");
    for (0..20) |_| try text.appendSlice(a, " We ate.");
    const excerpt = try buildExcerpt(a, text.items, &.{"Priya"}, .{ .fallback = "2026-03-14" }, max_excerpt_bytes);
    try std.testing.expect(excerpt.text.len <= max_excerpt_bytes);
    const found = try parseQuotes(a,
        \\{"quotes":["Priya is moving to Austin"]}
    , excerpt, .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), found.len);
    // The line is the user's words up to the cut, and says it was cut.
    try std.testing.expect(std.mem.startsWith(u8, found[0].text, "Priya is moving to Austin is what Mom"));
    try std.testing.expect(std.mem.endsWith(u8, found[0].text, "\u{2026}"));
    try std.testing.expect(std.mem.indexOf(u8, found[0].text, "doubt it will happen") == null);

    // The start of a cut excerpt is marked the same way.
    var late = std.ArrayList(u8).empty;
    for (0..60) |_| try late.appendSlice(a, "We talked about nothing much. ");
    try late.appendSlice(a, "Mom thinks, after all those long talks we had last winter, that Priya is moving to Austin. ");
    for (0..60) |_| try late.appendSlice(a, "We ate. ");
    const cut_front = try buildExcerpt(a, late.items, &.{"Priya"}, .{ .fallback = "2026-03-14" }, 60);
    try std.testing.expect(cut_front.text.len <= 60);
    const front = try parseQuotes(a,
        \\{"quotes":["Priya is moving to Austin"]}
    , cut_front, .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), front.len);
    try std.testing.expect(std.mem.startsWith(u8, front[0].text, "\u{2026}"));
    try std.testing.expect(std.mem.endsWith(u8, front[0].text, "Priya is moving to Austin."));
}

test "an About you sentence that a window's edge cuts is marked as cut" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    // One paragraph longer than a window, as dictation can make. A sentence runs
    // across the place the first window ends.
    var text = std.ArrayList(u8).empty;
    // "I will move to " fills the last 15 bytes of the first window.
    while (text.items.len + 23 < window_bytes - 15) try text.appendSlice(a, "We walked to the park. ");
    while (text.items.len < window_bytes - 17) try text.append(a, 'x');
    try text.appendSlice(a, ". ");
    try text.appendSlice(a, "I will move to Austin next spring if the job works out. We ate.");
    const windows = try splitWindows(a, text.items, window_bytes);
    try std.testing.expect(windows.len == 2);
    const first = try windowInput(a, text.items, windows[0], .{ .fallback = "2026-03-14" });
    const found = try parseQuotes(a,
        \\{"quotes":["I will move to"]}
    , first, .about);
    try std.testing.expectEqual(@as(usize, 1), found.len);
    try std.testing.expect(std.mem.startsWith(u8, found[0].text, "I will move"));
    try std.testing.expect(std.mem.endsWith(u8, found[0].text, "\u{2026}"));
    // A window of whole paragraphs is not cut, so its sentences are not marked.
    const whole = "I like tea.\n\nI run every morning.";
    const input = try windowInput(a, whole, whole, .{ .fallback = "2026-03-14" });
    const lines = try parseQuotes(a,
        \\{"quotes":["I like tea","I run every morning"]}
    , input, .about);
    try std.testing.expectEqual(@as(usize, 2), lines.len);
    try std.testing.expectEqualStrings("I like tea.", lines[0].text);
    try std.testing.expectEqualStrings("I run every morning.", lines[1].text);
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

test "a quote in the text becomes the sentence it sits in, ignoring case, spacing, and punctuation" {
    const reply =
        \\{"quotes":["priya is MOVING to  austin","Moving to Austin in June."]}
    ;
    // Both quotes sit in one sentence, so it makes one line, as it was written.
    try expectLines(reply, priya_text, .{ .topic = &.{"Priya"} }, &.{"Priya is moving to Austin in June."});
}

test "a quote that is not in the text, or says too little, makes no line" {
    const topic: Scope = .{ .topic = &.{"Priya"} };
    // A quote the text does not hold, an empty one, and a quote of one word.
    try expectLines(
        \\{"quotes":["Priya is moving to Boston in June.","   ","Austin"]}
    , priya_text, topic, &.{});
    // A value that is not text is skipped. A model that writes its own line, with
    // a quote that is not in the text, gets nothing.
    try expectLines(
        \\{"quotes":[7,null,{"text":"Priya is moving to Austin in June."}]}
    , priya_text, topic, &.{});
    try expectLines(
        \\{"quotes":["Priya will live in Austin from June."]}
    , priya_text, topic, &.{});
    // The ones that are in the text stay, among the others.
    try expectLines(
        \\{"quotes":["","Austin","Priya is moving to Austin in June."]}
    , priya_text, topic, &.{"Priya is moving to Austin in June."});
    // An old reply, with lines, has no quotes.
    try expectLines(
        \\{"lines":[{"text":"Priya is moving to Austin in June.","quote":"Priya is moving to Austin in June."}]}
    , priya_text, topic, &.{});
}

test "a line is the whole sentence as the person wrote it, with no User label" {
    const text = "User: Dinner was fine. Priya  is moving to Austin in June, and I'm so happy!  Then we ate.";
    // The quote is a piece of the sentence. The line is all of it, up to its
    // mark, with the double space made one and the label left off.
    try expectLines(
        \\{"quotes":["moving to Austin in June"]}
    , text, .{ .topic = &.{"Priya"} }, &.{"Priya is moving to Austin in June, and I'm so happy!"});

    // A quote that reaches across a sentence's end takes both sentences.
    try expectLines(
        \\{"quotes":["moved to Austin. She loves it"]}
    , "Priya moved to Austin. She loves it. Sam stayed.", .{ .topic = &.{"Priya"} }, &.{"Priya moved to Austin. She loves it."});

    // A line break ends a sentence, and the label on a chat's message goes.
    const chat = "User: Mom called\nUser: Mom is retiring in June.";
    try expectLines(
        \\{"quotes":["Mom called","retiring in June"]}
    , chat, .{ .topic = &.{"Mom"} }, &.{ "Mom called", "Mom is retiring in June." });
}

test "a quote the text holds more than once becomes the first sentence that passes" {
    // The quote is in Mom's sentence first, which does not name Priya. Priya's
    // sentence, further on, holds it too.
    try expectLines(
        \\{"quotes":["said she loves the garden"]}
    , "Mom said she loves the garden. Priya said she loves the garden.", .{ .topic = &.{"Priya"} }, &.{"Priya said she loves the garden."});
    // About you: the first place is about someone else, and the second says I.
    try expectLines(
        \\{"quotes":["moved to Austin last year"]}
    , "User: Priya moved to Austin last year.\n\nUser: I moved to Austin last year too.", .about, &.{"I moved to Austin last year too."});
    // When the first place passes, it is the line.
    try expectLines(
        \\{"quotes":["said she loves the garden"]}
    , "Priya said she loves the garden. Mom said she loves the garden.", .{ .topic = &.{"Priya"} }, &.{"Priya said she loves the garden."});
    // When no place passes, there is no line.
    try expectLines(
        \\{"quotes":["said she loves the garden"]}
    , "Mom said she loves the garden. Sam said she loves the garden.", .{ .topic = &.{"Priya"} }, &.{});
}

test "a quote found twice takes the day of the place that passes" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const chat = "User: Priya moved to Austin last year.\n\nUser: I moved to Austin last year too.";
    const spans = [_]DaySpan{
        .{ .end = "User: Priya moved to Austin last year.".len, .day = "2026-02-01".* },
        .{ .end = chat.len, .day = "2026-02-09".* },
    };
    const input = try windowInput(a, chat, chat, .{ .spans = &spans, .fallback = "2026-02-09" });
    const lines = try parseQuotes(a,
        \\{"quotes":["moved to Austin last year"]}
    , input, .about);
    try std.testing.expectEqual(@as(usize, 1), lines.len);
    try std.testing.expectEqualStrings("I moved to Austin last year too.", lines[0].text);
    try std.testing.expectEqualStrings("2026-02-09", lines[0].said_on);
}

test "a line leaves out the Markdown marks that start a list item, heading, or quote, and bold marks" {
    // An entry body is Markdown. A task in a list is the sentence after its box.
    try expectLines(
        \\{"quotes":["Start the toast for Jason's wedding."]}
    , "Plans:\n- [ ] Start the toast for Jason's wedding.\n- [x] Book the flight.", .{ .topic = &.{"Jason"} }, &.{"Start the toast for Jason's wedding."});
    try expectLines(
        \\{"quotes":["the box of things Marissa left behind."]}
    , "- **Not sure:** the box of things Marissa left behind.", .{ .topic = &.{"Marissa"} }, &.{"Not sure: the box of things Marissa left behind."});
    try expectLines(
        \\{"quotes":["My manager is Priya."]}
    , "## Work\n1. My manager is Priya.\n2. The office is huge.", .{ .topic = &.{"Priya"} }, &.{"My manager is Priya."});
    try expectLines(
        \\{"quotes":["I have lived in Seattle since September."]}
    , "> I have lived in Seattle since September.", .about, &.{"I have lived in Seattle since September."});
    try expectLines(
        \\{"quotes":["Priya and I were the only ones left."]}
    , "* Priya and I were the only ones left.", .{ .topic = &.{"Priya"} }, &.{"Priya and I were the only ones left."});
    // A mark needs a space after it, so a hashtag stays, and so does a dash inside
    // a line.
    try expectLines(
        \\{"quotes":["#tbt Priya and I in 2019."]}
    , "#tbt Priya and I in 2019.", .{ .topic = &.{"Priya"} }, &.{"#tbt Priya and I in 2019."});
    try expectLines(
        \\{"quotes":["Priya called - she got the job."]}
    , "Priya called - she got the job.", .{ .topic = &.{"Priya"} }, &.{"Priya called - she got the job."});
}

fn expectSentences(text: []const u8, expected: []const []const u8) !void {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const spans = try sentenceSpans(arena.allocator(), text);
    try std.testing.expectEqual(expected.len, spans.len);
    for (expected, spans) |want, span| try std.testing.expectEqualStrings(want, text[span.start..span.end]);
}

test "a sentence ends at a . ! or ? and at a line break, and not at an abbreviation or a decimal" {
    try expectSentences("Priya saw Dr. Rao on St. Mark's Street. Then she left.", &.{ "Priya saw Dr. Rao on St. Mark's Street.", "Then she left." });
    try expectSentences("It cost 3.5 hours. Fine.", &.{ "It cost 3.5 hours.", "Fine." });
    try expectSentences("Use e.g. a ladder, i.e. a tall one. Ok.", &.{ "Use e.g. a ladder, i.e. a tall one.", "Ok." });
    try expectSentences("See example.com for 2.5. Done.", &.{ "See example.com for 2.5.", "Done." });
    try expectSentences("Ask J. Smith about it... Maybe not? Ok", &.{ "Ask J. Smith about it...", "Maybe not?", "Ok" });
    try expectSentences("First line\nSecond line. Third.\n\nFourth", &.{ "First line", "Second line.", "Third.", "Fourth" });
    try expectSentences("  Padded.  \r\n  Next one!  ", &.{ "Padded.", "Next one!" });
    // A closing quote or bracket stays with the sentence it closes.
    try expectSentences("He said \"I'm moving.\" Then left. (Really?) Yes!", &.{ "He said \"I'm moving.\"", "Then left.", "(Really?)", "Yes!" });
    try expectSentences("She said \u{201C}Austin.\u{201D} Then nothing.", &.{ "She said \u{201C}Austin.\u{201D}", "Then nothing." });
    // A short word before the mark that is not an abbreviation ends the sentence.
    try expectSentences("We left at six. Priya stayed.", &.{ "We left at six.", "Priya stayed." });
    // A sentence that really ends in an abbreviation runs into the next one. That
    // keeps more of the text, never less.
    try expectSentences("She left at 5 p.m. Priya went home.", &.{"She left at 5 p.m. Priya went home."});
    try expectSentences("", &.{});
    try expectSentences(" \n\n ", &.{});
    // The text of a chat has no mark at the end of a message.
    try expectSentences("User: Hello\n\nUser: Bye", &.{ "User: Hello", "User: Bye" });
}

test "a quote in a sentence with an abbreviation takes the whole sentence" {
    const text = "Priya saw Dr. Rao on St. Mark's Street. She felt fine.";
    try expectLines(
        \\{"quotes":["Rao on St Mark's Street"]}
    , text, .{ .topic = &.{"Priya"} }, &.{"Priya saw Dr. Rao on St. Mark's Street."});
    try expectLines(
        \\{"quotes":["saw Dr. Rao"]}
    , text, .{ .topic = &.{"Priya"} }, &.{"Priya saw Dr. Rao on St. Mark's Street."});
}

fn longSentence(arena: std.mem.Allocator, before: usize, middle: []const u8, after: usize) ![]u8 {
    var out = std.ArrayList(u8).empty;
    for (0..before) |_| try out.appendSlice(arena, "before ");
    try out.appendSlice(arena, middle);
    for (0..after) |_| try out.appendSlice(arena, " after");
    try out.append(arena, '.');
    return out.toOwnedSlice(arena);
}

test "a sentence over 400 bytes is cut at a space around the quote, and each cut is marked" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const middle = "Priya moved to Austin last summer";
    const reply =
        \\{"quotes":["moved to Austin last summer"]}
    ;

    // Long on both sides: the window holds the quote and starts and ends at a space.
    const both = try longSentence(a, 100, middle, 100);
    var found = try parseQuotes(a, reply, try entryInput(a, both, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), found.len);
    var line = found[0].text;
    try std.testing.expect(std.mem.startsWith(u8, line, "\u{2026}before "));
    try std.testing.expect(std.mem.endsWith(u8, line, " after\u{2026}"));
    try std.testing.expect(std.mem.indexOf(u8, line, middle) != null);
    try std.testing.expect(line.len <= max_sentence_bytes + 2 * "\u{2026}".len);
    try std.testing.expect(line.len > max_sentence_bytes - 20);
    // Nothing inside the window is changed.
    try std.testing.expect(std.mem.indexOf(u8, both, line["\u{2026}".len .. line.len - "\u{2026}".len]) != null);

    // Long after the quote only: the sentence's start stays, and the end is marked.
    const front = try longSentence(a, 0, middle, 200);
    found = try parseQuotes(a, reply, try entryInput(a, front, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), found.len);
    line = found[0].text;
    try std.testing.expect(std.mem.startsWith(u8, line, middle));
    try std.testing.expect(std.mem.endsWith(u8, line, " after\u{2026}"));
    try std.testing.expect(line.len <= max_sentence_bytes + "\u{2026}".len);

    // Long before the quote only: the sentence's end stays, and the start is marked.
    const back = try longSentence(a, 200, middle, 0);
    found = try parseQuotes(a, reply, try entryInput(a, back, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), found.len);
    line = found[0].text;
    try std.testing.expect(std.mem.startsWith(u8, line, "\u{2026}before "));
    try std.testing.expect(std.mem.endsWith(u8, line, "last summer."));
    try std.testing.expect(line.len <= max_sentence_bytes + "\u{2026}".len);

    // A sentence of 400 bytes or fewer is never cut.
    const fits = try longSentence(a, 20, middle, 20);
    try std.testing.expect(fits.len < max_sentence_bytes);
    found = try parseQuotes(a, reply, try entryInput(a, fits, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqualStrings(fits, found[0].text);

    // A cut that leaves the topic's name out of the line leaves no line.
    const named_first = try longSentence(a, 100, middle, 100);
    const text = try std.fmt.allocPrint(a, "Sam {s}", .{named_first});
    found = try parseQuotes(a, reply, try entryInput(a, text, "2026-03-14"), .{ .topic = &.{"Sam"} });
    try std.testing.expectEqual(@as(usize, 0), found.len);
}

test "a quote longer than the room keeps its start, and a word is never split by a cut" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    // One sentence of 500 words, which the quote holds whole.
    var long = std.ArrayList(u8).empty;
    try long.appendSlice(a, "Priya wrote");
    for (0..120) |index| try long.print(a, " word{d}", .{index});
    try long.append(a, '.');
    const reply = try std.fmt.allocPrint(a, "{{\"quotes\":[\"{s}\"]}}", .{long.items[0 .. long.items.len - 1]});
    const found = try parseQuotes(a, reply, try entryInput(a, long.items, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), found.len);
    const line = found[0].text;
    try std.testing.expect(std.mem.startsWith(u8, line, "Priya wrote word0 word1"));
    try std.testing.expect(std.mem.endsWith(u8, line, "\u{2026}"));
    // The last word before the cut is a whole word of the sentence.
    const kept = line[0 .. line.len - "\u{2026}".len];
    const last = kept[std.mem.lastIndexOfScalar(u8, kept, ' ').? + 1 ..];
    const whole = try std.fmt.allocPrint(a, " {s} ", .{last});
    try std.testing.expect(std.mem.indexOf(u8, long.items, whole) != null);
    try std.testing.expect(std.mem.startsWith(u8, long.items, kept));
    try std.testing.expect(kept.len <= max_sentence_bytes);
}

test "a cut keeps whole characters, with spaces or without" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    // Accented words with spaces: the cut is at a space and the text stays valid.
    var accented = std.ArrayList(u8).empty;
    for (0..80) |_| try accented.appendSlice(a, "caf\u{E9} ");
    try accented.appendSlice(a, "Priya a d\u{E9}m\u{E9}nag\u{E9} \u{E0} Lyon");
    for (0..80) |_| try accented.appendSlice(a, " caf\u{E9}");
    try accented.append(a, '.');
    const found = try parseQuotes(a,
        \\{"quotes":["Priya a d\u00e9m\u00e9nag\u00e9 \u00e0 Lyon"]}
    , try entryInput(a, accented.items, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), found.len);
    try std.testing.expect(std.unicode.utf8ValidateSlice(found[0].text));
    try std.testing.expect(std.mem.indexOf(u8, found[0].text, "Priya a d\u{E9}m\u{E9}nag\u{E9} \u{E0} Lyon") != null);
    try std.testing.expect(std.mem.startsWith(u8, found[0].text, "\u{2026}caf\u{E9} "));
    try std.testing.expect(std.mem.endsWith(u8, found[0].text, " caf\u{E9}\u{2026}"));

    // Chinese has no spaces, so a cut can only fall between characters.
    var chinese = std.ArrayList(u8).empty;
    for (0..200) |_| try chinese.appendSlice(a, "\u{4E00}");
    try chinese.appendSlice(a, "Priya\u{4F4F}\u{5728}\u{91CC}\u{6602}");
    for (0..200) |_| try chinese.appendSlice(a, "\u{4E8C}");
    try chinese.appendSlice(a, "\u{3002}");
    const cn = try parseQuotes(a,
        \\{"quotes":["Priya\u4f4f\u5728\u91cc\u6602"]}
    , try entryInput(a, chinese.items, "2026-03-14"), .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 1), cn.len);
    try std.testing.expect(std.unicode.utf8ValidateSlice(cn[0].text));
    try std.testing.expect(std.mem.indexOf(u8, cn[0].text, "Priya\u{4F4F}\u{5728}\u{91CC}\u{6602}") != null);
    try std.testing.expect(cn[0].text.len <= max_sentence_bytes + 2 * "\u{2026}".len);
}

test "a topic's line must name the topic, by its name or another name, whole word" {
    const text = "Mom called. She is retiring in June. Mom's birthday is Friday. Mother sent a card. I will go. Will came by. Momentum builds.";
    const topic: Scope = .{ .topic = &.{ "Mom", "Mother" } };
    // The sentence the quote sits in must name Mom. A pronoun does not.
    try expectLines(
        \\{"quotes":["She is retiring in June","Mom's birthday is Friday","Mom called"]}
    , text, topic, &.{ "Mom's birthday is Friday.", "Mom called." });
    // The other name counts, and a possessive has the name in it.
    try expectLines(
        \\{"quotes":["Mother sent a card"]}
    , text, topic, &.{"Mother sent a card."});
    // A word that only starts with the name is not the name.
    try expectLines(
        \\{"quotes":["Momentum builds"]}
    , text, topic, &.{});
    // A capitalized name keeps its capitals: the verb is not Will.
    try expectLines(
        \\{"quotes":["I will go","Will came by"]}
    , text, .{ .topic = &.{"Will"} }, &.{"Will came by."});
    // A topic with no names keeps nothing.
    try expectLines(
        \\{"quotes":["Mom called"]}
    , text, .{ .topic = &.{} }, &.{});
}

test "a line keeps the writer as its subject, so it cannot become about the topic's person" {
    // A reworded line of these swapped the subject: "Marissa let herself believe"
    // and "Marissa might fly in for the party". The sentence is copied, so the
    // person who wrote it stays "I".
    const text = "With Marissa, I let myself believe it would work. Marissa asked if I fly in for the party.";
    try expectLines(
        \\{"quotes":["I let myself believe it would work","if I fly in for the party"]}
    , text, .{ .topic = &.{"Marissa"} }, &.{
        "With Marissa, I let myself believe it would work.",
        "Marissa asked if I fly in for the party.",
    });
    // The same two sentences are About you's too, because they say I and myself.
    try expectLines(
        \\{"quotes":["I let myself believe it would work","if I fly in for the party"]}
    , text, .about, &.{
        "With Marissa, I let myself believe it would work.",
        "Marissa asked if I fly in for the party.",
    });
}

test "an About you line must have I, me, my, mine, or myself in it" {
    const text = "I'm moving to Austin. We moved last year. Priya is my sister. That book is mine. I've been vegetarian since 2020. I'd like to run more. " ++
        "I'll visit in May. The team hired me. Dogs, i.e. loyal ones, are good. i went home. I did it myself. Priya moved to Austin.";
    try expectLines(
        \\{"quotes":["I'm moving to Austin","We moved last year","Priya is my sister"]}
    , text, .about, &.{ "I'm moving to Austin.", "Priya is my sister." });
    try expectLines(
        \\{"quotes":["That book is mine","I've been vegetarian since 2020","I'd like to run more"]}
    , text, .about, &.{ "That book is mine.", "I've been vegetarian since 2020.", "I'd like to run more." });
    try expectLines(
        \\{"quotes":["I'll visit in May","The team hired me","Dogs, i.e. loyal ones, are good"]}
    , text, .about, &.{ "I'll visit in May.", "The team hired me." });
    try expectLines(
        \\{"quotes":["i went home","I did it myself","Priya moved to Austin"]}
    , text, .about, &.{ "i went home.", "I did it myself." });
    // A typographic apostrophe is an apostrophe too.
    try expectLines(
        \\{"quotes":["I\u2019m tired of waiting"]}
    , "I\u{2019}m tired of waiting.", .about, &.{"I\u{2019}m tired of waiting."});
}

test "a line keeps its doubt and its words, because nothing in it is reworded" {
    const text = "I might move to Austin. I don't smoke. I think Sam will sell the house if he can.";
    // Each sentence is stored as it was written, a not, might, or if included.
    try expectLines(
        \\{"quotes":["move to Austin","don't smoke","Sam will sell the house"]}
    , text, .about, &.{ "I might move to Austin.", "I don't smoke.", "I think Sam will sell the house if he can." });
}

test "a sentence the reply gives twice, ignoring case, spacing, and punctuation, is one line" {
    const text = "Priya is moving to Austin.\n\nPriya IS moving to austin!!\n\nPriya has a dog.";
    try expectLines(
        \\{"quotes":["moving to Austin","Priya has a dog"]}
    , text, .{ .topic = &.{"Priya"} }, &.{ "Priya is moving to Austin.", "Priya has a dog." });
    // The same words in other letters are the same quote, so the same sentence.
    try expectLines(
        \\{"quotes":["Priya is moving to Austin","Priya IS moving to austin!!"]}
    , text, .{ .topic = &.{"Priya"} }, &.{"Priya is moving to Austin."});
}

test "a reply keeps at most as many quotes as the schema allows, and a reply that is not quotes has none" {
    var reply = std.ArrayList(u8).empty;
    defer reply.deinit(std.testing.allocator);
    var text = std.ArrayList(u8).empty;
    defer text.deinit(std.testing.allocator);
    try reply.appendSlice(std.testing.allocator, "{\"quotes\":[");
    for (0..10) |index| {
        try text.print(std.testing.allocator, "Priya visited place{d} alone. ", .{index});
        if (index > 0) try reply.append(std.testing.allocator, ',');
        try reply.print(std.testing.allocator, "\"Priya visited place{d} alone.\"", .{index});
    }
    try reply.appendSlice(std.testing.allocator, "]}");
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const input = try entryInput(arena.allocator(), text.items, "2026-03-14");
    const found = try parseQuotes(arena.allocator(), reply.items, input, .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(ollama.quotes_per_call, found.len);
    try std.testing.expectEqual(@as(usize, 3), found.len);

    for ([_][]const u8{ "", "none", "{\"quotes\":\"x\"}", "{\"other\":[]}", "[1]", "{\"quotes\":[1,{\"text\":3}]}" }) |bad| {
        try expectLines(bad, priya_text, .{ .topic = &.{"Priya"} }, &.{});
    }
    // A reply in a code fence still parses.
    try expectLines(
        "```json\n{\"quotes\":[\"Priya is moving to Austin in June.\"]}\n```",
        priya_text,
        .{ .topic = &.{"Priya"} },
        &.{"Priya is moving to Austin in June."},
    );
}

test "a line's day is set by code: the entry's day, or the day of the message the sentence is in" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const reply =
        \\{"quotes":["Priya got a dog on the weekend","Priya moved to Austin last summer"],"said_on":"1999-01-01"}
    ;
    // An entry is one day, whatever the model says.
    const entry_text = "Priya got a dog on the weekend. Priya moved to Austin last summer.";
    const entry = try parseQuotes(a, reply, try entryInput(a, entry_text, "2026-03-10"), .{ .topic = &.{"Priya"} });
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
    const lines = try parseQuotes(a, reply, excerpt, .{ .topic = &.{"Priya"} });
    try std.testing.expectEqual(@as(usize, 2), lines.len);
    try std.testing.expectEqualStrings("2026-02-01", lines[0].said_on);
    try std.testing.expectEqualStrings("2026-02-03", lines[1].said_on);

    // A chat with no time on a message uses the fallback day.
    const untimed = try buildExcerpt(a, chat, &.{"Priya"}, .{ .fallback = "2026-01-15" }, max_excerpt_bytes);
    const fallback = try parseQuotes(a, reply, untimed, .{ .topic = &.{"Priya"} });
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
            return self.arena.dupe(u8, "{\"quotes\":[]}");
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

test "two spellings of a sentence are the same sentence, and nothing else is" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expect(try sameSentence(a, "Priya runs a bakery.", "priya RUNS a bakery"));
    try std.testing.expect(try sameSentence(a, "Priya  runs\na bakery!", "Priya runs a bakery."));
    try std.testing.expect(!try sameSentence(a, "Priya runs a bakery.", "Priya runs a small bakery."));
    try std.testing.expect(!try sameSentence(a, "Priya runs a bakery.", "Priya is not running a bakery."));
    try std.testing.expect(!try sameSentence(a, "Priya turned 30 in May.", "Priya turned 31 in May."));
    try std.testing.expect(!try sameSentence(a, "", ""));
    try std.testing.expect(!try sameSentence(a, "...", "?!"));
}

test "a sentence equal to a line's adds this source as support, and a close one is a new line" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const existing = [_]ExistingLine{.{ .id = 5, .hidden = false, .text = "Priya is moving to Austin." }};
    const actions = try planMerge(a, &existing, &.{
        "priya is MOVING to austin",
        "Priya is moving to Texas.",
        "Priya is not moving to Austin.",
        "Priya is moving to Austin soon.",
    });
    try std.testing.expectEqual(@as(i64, 5), actions[0].support);
    try std.testing.expect(actions[1] == .insert);
    try std.testing.expect(actions[2] == .insert);
    try std.testing.expect(actions[3] == .insert);

    // The same sentence twice from one source gives that line one more source, once.
    const twice = try planMerge(a, &existing, &.{ "Priya is moving to Austin.", "Priya is moving to Austin!" });
    try std.testing.expectEqual(@as(i64, 5), twice[0].support);
    try std.testing.expect(twice[1] == .drop);
}

test "a sentence joins a line you wrote, or a line you edited, by the sentence it had" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const existing = [_]ExistingLine{
        .{ .id = 8, .hidden = false, .text = "Priya's birthday is in May.", .plain = false },
        // An edited line keeps the sentence it had to match on.
        .{ .id = 9, .hidden = false, .text = "Priya's favorite coffee shop", .origin_text = "Priya works near the lake.", .plain = false },
    };
    const actions = try planMerge(a, &existing, &.{
        "priya's birthday is in may",
        "Priya works near the lake.",
        "Priya is allergic to nuts.",
    });
    try std.testing.expectEqual(@as(i64, 8), actions[0].support);
    try std.testing.expectEqual(@as(i64, 9), actions[1].support);
    try std.testing.expect(actions[2] == .insert);
}

test "a sentence equal to a hidden line, or to a hidden line's first sentence, is dropped" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const existing = [_]ExistingLine{
        .{ .id = 1, .hidden = true, .text = "Priya hates cilantro." },
        .{ .id = 2, .hidden = true, .text = "Something a person typed", .origin_text = "Priya is moving to Austin in June." },
        // The same sentence, visible, does not save a sentence a hidden line holds.
        .{ .id = 3, .hidden = false, .text = "Priya hates cilantro." },
    };
    const actions = try planMerge(a, &existing, &.{
        "priya hates cilantro",
        "Priya is moving to Austin in June!",
        "Priya runs a bakery.",
    });
    try std.testing.expect(actions[0] == .drop);
    try std.testing.expect(actions[1] == .drop);
    try std.testing.expect(actions[2] == .insert);
}

test "two new sentences that are equal from one source make one line" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const actions = try planMerge(a, &.{}, &.{
        "Priya runs a bakery.",
        "Priya owns a bakery.",
        "priya RUNS a bakery",
    });
    try std.testing.expect(actions[0] == .insert);
    try std.testing.expect(actions[1] == .insert);
    try std.testing.expect(actions[2] == .drop);
}

fn pageLine(id: i64, text: []const u8, written: []const u8, sources: usize, by_you: bool) PageLine {
    return .{ .id = id, .text = text, .written = written, .sources = sources, .by_you = by_you };
}

test "a page shows the 12 newest lines, newest first, and leaves the older ones out" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    var lines = std.ArrayList(PageLine).empty;
    // Twenty lines, one a day. The oldest are said by many sources, which does
    // not bring them back.
    for (0..20) |index| {
        const day = try std.fmt.allocPrint(a, "2026-03-{d:0>2}", .{index + 1});
        const text = try std.fmt.allocPrint(a, "Line {d}.", .{index});
        const sources: usize = if (index < 5) 9 else 1;
        try lines.append(a, pageLine(@intCast(index + 1), text, day, sources, false));
    }
    const chosen = try selectPageLines(a, lines.items, false);
    try std.testing.expectEqual(@as(usize, 12), chosen.len);
    try std.testing.expectEqualStrings("Line 19.", chosen[0].text);
    try std.testing.expectEqualStrings("Line 8.", chosen[11].text);

    // Two lines on one day: the one more sources say first, then the newer id.
    const tied = try selectPageLines(a, &.{
        pageLine(1, "One.", "2026-03-01", 1, false),
        pageLine(2, "Two.", "2026-03-01", 3, false),
        pageLine(3, "Three.", "2026-03-01", 1, false),
    }, false);
    try std.testing.expectEqualStrings("Two.", tied[0].text);
    try std.testing.expectEqualStrings("Three.", tied[1].text);
    try std.testing.expectEqualStrings("One.", tied[2].text);
}

test "page text says when each sentence was written, how many sources say it, and ends with your note" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const lines = [_]PageLine{
        pageLine(1, "Priya is moving to Austin in June.", "2026-03-10", 3, false),
        pageLine(2, "Priya works at a bakery.", "2026-02-01", 1, false),
        pageLine(3, "Priya's birthday is in May.", "2026-01-04", 0, true),
        pageLine(4, "Priya owns a bike.", "2025-12-01", 2, false),
    };
    const text = try pageText(a, &lines, "  Ask about her move.\n", false);
    try std.testing.expectEqualStrings(
        "written 2026-03-10: Priya is moving to Austin in June. (in 3 sources)\n" ++
            "written 2026-02-01: Priya works at a bakery.\n" ++
            "written 2026-01-04: Priya's birthday is in May.\n" ++
            "written 2025-12-01: Priya owns a bike. (in 2 sources)\n\n" ++
            "Your notes:\nAsk about her move.",
        text,
    );
    // A note alone is a page, and nothing at all is empty.
    try std.testing.expectEqualStrings("Your notes:\nOnly this.", try pageText(a, &.{}, "Only this.", false));
    try std.testing.expectEqual(@as(usize, 0), (try pageText(a, &.{}, "", false)).len);
}

test "About you's page has only what you wrote, edited, or added, however many sources say a suggestion" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const lines = [_]PageLine{
        pageLine(1, "I have been vegetarian since 2020.", "2026-03-10", 5, false),
        pageLine(2, "I like tea.", "2026-03-09", 1, false),
        pageLine(3, "I run in the morning.", "2026-03-08", 4, true),
        pageLine(4, "I play the cello.", "2026-01-01", 0, true),
        pageLine(5, "Edited by you.", "2026-02-02", 1, true),
    };
    const text = try pageText(a, &lines, "About me.", true);
    try std.testing.expectEqualStrings(
        "written 2026-03-08: I run in the morning. (in 4 sources)\n" ++
            "written 2026-02-02: Edited by you.\n" ++
            "written 2026-01-01: I play the cello.\n\n" ++
            "Your notes:\nAbout me.",
        text,
    );
    // Suggestions never reach Chat.
    try std.testing.expect(std.mem.indexOf(u8, text, "vegetarian") == null);
    try std.testing.expect(std.mem.indexOf(u8, text, "tea") == null);
    // A topic's page shows every line.
    const topic = try pageText(a, &lines, "", false);
    try std.testing.expect(std.mem.indexOf(u8, topic, "vegetarian") != null);
    try std.testing.expect(std.mem.indexOf(u8, topic, "tea") != null);
    // With no pinned or written line and no note, About you is empty.
    try std.testing.expectEqual(@as(usize, 0), (try pageText(a, lines[0..2], "", true)).len);
}
