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
    if (name.len == 0 or text.len < name.len) return false;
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
        return true;
    }
    return false;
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

/// Every name that `text` holds, found by the summary model one window at a
/// time. A window that fails fails the whole call, so a source is never marked
/// read after half its text. `timeout_ms` is the limit for each window's call.
/// Caller owns the result.
pub fn findNames(
    io: std.Io,
    allocator: std.mem.Allocator,
    text: []const u8,
    model_name: []const u8,
    timeout_ms: i64,
) !Names {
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
        var abort: ollama.Abort = .{ .io = io };
        const watchdog = ollama.startWatchdog(&abort, timeout_ms);
        const reply = ollama.listNames(io, allocator, window, model_name, &abort);
        ollama.finishWatchdog(&abort, watchdog);
        const raw = try reply;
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
