//! What Chat is handed before a turn: the pages of the topics the conversation
//! names, the journal entries and chats closest in meaning to the newest
//! message, and the About you page. `POST /memory/recall` answers with these,
//! and the Chat agent turns each into a record with a stable id.
//!
//! This file holds the parts that need no database: reading the request,
//! finding the topics a text names, and choosing the sources. The reads that
//! need the store are in `journal.zig`, under `Store.recall`.

const std = @import("std");
const topics = @import("topics.zig");

/// A newest message with fewer words than this is too short to search for
/// sources, unless it names a topic. "ok" and "what about her?" name nothing.
pub const min_search_words: usize = 6;
/// A turn recalls at most this many topic pages.
pub const max_topics: usize = 3;
/// A turn recalls at most this many entries and chats, taken together.
pub const max_sources: usize = 3;
/// A source with no summary shows this much of its text.
pub const excerpt_bytes: usize = 600;
/// A summary is cut to this many bytes, which Dream's summaries never reach.
pub const summary_bytes: usize = 1200;
/// The newest message is cut to this many bytes before it is embedded. The
/// embedding model reads about 2,000 tokens, and a query that long is
/// pasted text, not a question.
pub const query_bytes: usize = 2000;
/// The most text, and the most `known` ids, a request may carry.
pub const max_text_bytes: usize = 64 * 1024;
pub const max_known: usize = 4096;

/// A request as it arrives in the body. Dates are checked by the caller, which
/// turns them into the ranges the searches take: `from` and `to` are days, as
/// in `/journal/search`, and `chatFrom` and `chatTo` are instants, as in
/// `/chats/search`.
pub const Wire = struct {
    texts: []const []const u8 = &.{},
    latest: []const u8 = "",
    excludeChat: ?i64 = null,
    known: []const []const u8 = &.{},
    wantAbout: bool = false,
    from: ?[]const u8 = null,
    to: ?[]const u8 = null,
    chatFrom: ?[]const u8 = null,
    chatTo: ?[]const u8 = null,
};

/// The record ids a session already holds, as the Chat agent names them.
pub const Known = struct {
    topics: []i64 = &.{},
    entries: []i64 = &.{},
    chats: []i64 = &.{},

    fn deinit(self: *Known, allocator: std.mem.Allocator) void {
        allocator.free(self.topics);
        allocator.free(self.entries);
        allocator.free(self.chats);
        self.* = .{};
    }

    pub fn hasTopic(self: Known, id: i64) bool {
        return std.mem.indexOfScalar(i64, self.topics, id) != null;
    }

    pub fn hasEntry(self: Known, id: i64) bool {
        return std.mem.indexOfScalar(i64, self.entries, id) != null;
    }

    pub fn hasChat(self: Known, id: i64) bool {
        return std.mem.indexOfScalar(i64, self.chats, id) != null;
    }
};

/// A request, owned. The texts a turn reads are joined into one, because a name
/// is matched in the conversation as a whole.
pub const Request = struct {
    /// The texts of the conversation that the topics are matched in, one per line.
    text: []u8 = &.{},
    /// The newest message. Sources are searched for it alone.
    latest: []u8 = &.{},
    /// A chat to leave out, or 0.
    exclude_chat: i64 = 0,
    known: Known = .{},
    want_about: bool = false,

    pub fn deinit(self: *Request, allocator: std.mem.Allocator) void {
        if (self.text.len > 0) allocator.free(self.text);
        if (self.latest.len > 0) allocator.free(self.latest);
        self.known.deinit(allocator);
        self.* = .{};
    }

    /// The part of `latest` that is embedded.
    pub fn query(self: *const Request) []const u8 {
        return clipBytes(self.latest, query_bytes);
    }
};

/// Read what `wire` asks for. Null when it is not a request: text or ids past the
/// limits, or an `excludeChat` under 1. The result owns its memory.
pub fn fromWire(allocator: std.mem.Allocator, wire: Wire) !?Request {
    if (wire.known.len > max_known) return null;
    if (wire.latest.len > max_text_bytes) return null;
    if (wire.excludeChat) |id| {
        if (id < 1) return null;
    }
    var total: usize = 0;
    for (wire.texts) |piece| total += piece.len + 1;
    if (total > max_text_bytes) return null;

    var joined = std.ArrayList(u8).empty;
    errdefer joined.deinit(allocator);
    for (wire.texts) |piece| {
        if (joined.items.len > 0) try joined.append(allocator, '\n');
        try joined.appendSlice(allocator, piece);
    }
    const text = try joined.toOwnedSlice(allocator);
    errdefer allocator.free(text);
    const latest = try allocator.dupe(u8, wire.latest);
    errdefer allocator.free(latest);
    var known = try parseKnown(allocator, wire.known);
    errdefer known.deinit(allocator);
    return .{
        .text = text,
        .latest = latest,
        .exclude_chat = wire.excludeChat orelse 0,
        .known = known,
        .want_about = wire.wantAbout,
    };
}

/// Sort the ids a session holds by kind: `topic-7`, `entry-12`, and `chat-4`.
/// Any other id, such as `about-you`, says nothing a search needs and is left out.
pub fn parseKnown(allocator: std.mem.Allocator, ids: []const []const u8) !Known {
    var found_topics = std.ArrayList(i64).empty;
    errdefer found_topics.deinit(allocator);
    var found_entries = std.ArrayList(i64).empty;
    errdefer found_entries.deinit(allocator);
    var found_chats = std.ArrayList(i64).empty;
    errdefer found_chats.deinit(allocator);
    for (ids) |text| {
        const dash = std.mem.indexOfScalar(u8, text, '-') orelse continue;
        const prefix = text[0..dash];
        const digits = text[dash + 1 ..];
        if (digits.len == 0 or digits.len > 18) continue;
        const id = std.fmt.parseInt(i64, digits, 10) catch continue;
        if (id < 1) continue;
        if (std.mem.eql(u8, prefix, "topic")) {
            try found_topics.append(allocator, id);
        } else if (std.mem.eql(u8, prefix, "entry")) {
            try found_entries.append(allocator, id);
        } else if (std.mem.eql(u8, prefix, "chat")) {
            try found_chats.append(allocator, id);
        }
    }
    const topic_ids = try found_topics.toOwnedSlice(allocator);
    errdefer allocator.free(topic_ids);
    const entry_ids = try found_entries.toOwnedSlice(allocator);
    errdefer allocator.free(entry_ids);
    return .{ .topics = topic_ids, .entries = entry_ids, .chats = try found_chats.toOwnedSlice(allocator) };
}

/// The words of `text`, split on white space.
pub fn wordCount(text: []const u8) usize {
    var count: usize = 0;
    var words = std.mem.tokenizeAny(u8, text, " \t\r\n");
    while (words.next()) |_| count += 1;
    return count;
}

/// The first `max` bytes of `text`, cut where a character starts.
pub fn clipBytes(text: []const u8, max: usize) []const u8 {
    if (text.len <= max) return text;
    var end = max;
    while (end > 0 and (text[end] & 0xC0) == 0x80) end -= 1;
    return text[0..end];
}

/// The start of `text`, at most `max` bytes, with white space trimmed. A cut
/// ends in an ellipsis. A copy, which lives in `arena`.
pub fn excerpt(arena: std.mem.Allocator, text: []const u8, max: usize) ![]const u8 {
    const trimmed = std.mem.trim(u8, text, " \t\r\n");
    if (trimmed.len <= max) return arena.dupe(u8, trimmed);
    const head = std.mem.trimEnd(u8, clipBytes(trimmed, max), " \t\r\n");
    return std.fmt.allocPrint(arena, "{s}\u{2026}", .{head});
}

// --- Topics ---

/// A topic that is not hidden, with the names a text may call it by.
pub const TopicName = struct {
    id: i64,
    kind: []const u8,
    name: []const u8,
    others: []const []const u8 = &.{},
    /// How many sources mention it.
    sources: usize,
    pinned: bool,

    /// A topic has a page when it is pinned or enough sources mention it.
    pub fn hasPage(self: TopicName) bool {
        return self.pinned or self.sources >= topics.page_min_sources;
    }

    /// Whether the name, or an other name, is in `text` as a whole word. A name
    /// that starts with a capital keeps its capitals.
    pub fn namedIn(self: TopicName, text: []const u8) bool {
        if (topics.appearsInText(text, self.name)) return true;
        for (self.others) |other| {
            if (topics.appearsInText(text, other)) return true;
        }
        return false;
    }
};

pub const Match = struct {
    topic: TopicName,
    /// The newest message names it, and not only the messages before it.
    in_latest: bool,
};

/// The topics with a page that the conversation `text` names and the session does
/// not hold yet, best first. `latest` is the newest message. A topic is ranked by
/// whether `latest` names it, then by how many sources mention it, then by id.
/// Lives in `arena`.
pub fn rankTopics(arena: std.mem.Allocator, all: []const TopicName, text: []const u8, latest: []const u8, known: Known) ![]Match {
    var matches = std.ArrayList(Match).empty;
    for (all) |topic| {
        if (!topic.hasPage() or known.hasTopic(topic.id)) continue;
        const in_latest = topic.namedIn(latest);
        if (!in_latest and !topic.namedIn(text)) continue;
        try matches.append(arena, .{ .topic = topic, .in_latest = in_latest });
    }
    std.mem.sort(Match, matches.items, {}, struct {
        fn before(_: void, left: Match, right: Match) bool {
            if (left.in_latest != right.in_latest) return left.in_latest;
            if (left.topic.sources != right.topic.sources) return left.topic.sources > right.topic.sources;
            return left.topic.id < right.topic.id;
        }
    }.before);
    return matches.items;
}

/// Whether `latest` names any of `all`, with a page or not, held by the session or
/// not.
pub fn namesTopic(all: []const TopicName, latest: []const u8) bool {
    for (all) |topic| {
        if (topic.namedIn(latest)) return true;
    }
    return false;
}

// --- Sources ---

pub const SourceKind = enum { entry, chat };

/// An entry or a chat that a search found, with its cosine score.
pub const Candidate = struct {
    kind: SourceKind,
    id: i64,
    score: f32,

    fn before(_: void, left: Candidate, right: Candidate) bool {
        if (left.score != right.score) return left.score > right.score;
        if (left.kind != right.kind) return left.kind == .entry;
        return left.id < right.id;
    }
};

/// The sources to recall: the best `max_sources` of `found`, each once, leaving
/// out what the session holds and the chat being answered. Each must have a
/// score, since a source that only its words found is not precise enough to add
/// without being asked. Lives in `arena`.
pub fn pickSources(arena: std.mem.Allocator, found: []const Candidate, known: Known, exclude_chat: i64) ![]Candidate {
    var kept = std.ArrayList(Candidate).empty;
    for (found) |item| {
        if (!(item.score > 0)) continue;
        switch (item.kind) {
            .entry => if (known.hasEntry(item.id)) continue,
            .chat => if (item.id == exclude_chat or known.hasChat(item.id)) continue,
        }
        // A chat has several messages, and one hit per chat is enough.
        var repeated = false;
        for (kept.items) |*other| {
            if (other.kind == item.kind and other.id == item.id) {
                if (item.score > other.score) other.score = item.score;
                repeated = true;
            }
        }
        if (!repeated) try kept.append(arena, item);
    }
    std.mem.sort(Candidate, kept.items, {}, Candidate.before);
    return kept.items[0..@min(kept.items.len, max_sources)];
}

// --- Tests ---

fn topicOf(id: i64, name: []const u8, others: []const []const u8, sources: usize, pinned: bool) TopicName {
    return .{ .id = id, .kind = "person", .name = name, .others = others, .sources = sources, .pinned = pinned };
}

fn idsOf(matches: []const Match, out: []i64) []const i64 {
    for (matches, 0..) |item, index| out[index] = item.topic.id;
    return out[0..matches.len];
}

test "a message of five words is short and one of six is not" {
    try std.testing.expectEqual(@as(usize, 0), wordCount(""));
    try std.testing.expectEqual(@as(usize, 0), wordCount("  \n\t "));
    try std.testing.expectEqual(@as(usize, 3), wordCount("what  about\nher"));
    try std.testing.expect(wordCount("How is Priya doing today") < min_search_words);
    try std.testing.expect(wordCount("How is Priya doing these days") >= min_search_words);
}

test "clipping never cuts a character in two" {
    try std.testing.expectEqualStrings("abc", clipBytes("abcdef", 3));
    try std.testing.expectEqualStrings("abcdef", clipBytes("abcdef", 6));
    // "é" is two bytes, so a cut between them backs up to before it.
    try std.testing.expectEqualStrings("ab", clipBytes("abécd", 3));
    try std.testing.expectEqualStrings("abé", clipBytes("abécd", 4));

    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqualStrings("short", try excerpt(arena.allocator(), "  short\n", 600));
    try std.testing.expectEqualStrings("abc\u{2026}", try excerpt(arena.allocator(), "abc def", 4));
}

test "a topic is found by its name, an other name, or a possessive, and keeps its capitals" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const all = [_]TopicName{
        topicOf(1, "Priya", &.{}, 5, false),
        topicOf(2, "Mom", &.{"Mother"}, 3, false),
        topicOf(3, "Will", &.{}, 4, false),
    };
    var ids: [4]i64 = undefined;

    const by_name = try rankTopics(arena.allocator(), &all, "Lunch with Priya.", "Lunch with Priya.", .{});
    try std.testing.expectEqualSlices(i64, &.{1}, idsOf(by_name, &ids));

    const possessive = try rankTopics(arena.allocator(), &all, "Mom's soup was good.", "Mom's soup was good.", .{});
    try std.testing.expectEqualSlices(i64, &.{2}, idsOf(possessive, &ids));

    // "Mother" starts with a capital, so "mother" in lower case is not the topic.
    const other = try rankTopics(arena.allocator(), &all, "My mother called.", "My mother called.", .{});
    try std.testing.expectEqual(@as(usize, 0), other.len);
    const other_capital = try rankTopics(arena.allocator(), &all, "Mother called.", "Mother called.", .{});
    try std.testing.expectEqualSlices(i64, &.{2}, idsOf(other_capital, &ids));

    // "will" the verb is not Will the topic, and "priya" is not "Priya".
    const verb = try rankTopics(arena.allocator(), &all, "I will see priya.", "I will see priya.", .{});
    try std.testing.expectEqual(@as(usize, 0), verb.len);
    try std.testing.expect(!namesTopic(&all, "I will see priya."));
    const noun = try rankTopics(arena.allocator(), &all, "Will called.", "Will called.", .{});
    try std.testing.expectEqualSlices(i64, &.{3}, idsOf(noun, &ids));
}

test "only a topic with a page comes back, and one that is not named in the message still tells whether it names a topic" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const all = [_]TopicName{
        topicOf(1, "Priya", &.{}, 3, false),
        topicOf(2, "Sam", &.{}, 2, false),
        topicOf(3, "Lee", &.{}, 0, true),
    };
    var ids: [4]i64 = undefined;
    const ranked = try rankTopics(arena.allocator(), &all, "Priya, Sam, and Lee.", "Priya, Sam, and Lee.", .{});
    // Sam is named by 2 sources and not pinned, so he has no page.
    try std.testing.expectEqualSlices(i64, &.{ 1, 3 }, idsOf(ranked, &ids));

    const only_sam = try rankTopics(arena.allocator(), &all, "Sam called.", "Sam called.", .{});
    try std.testing.expectEqual(@as(usize, 0), only_sam.len);
    try std.testing.expect(namesTopic(&all, "Sam called."));
    try std.testing.expect(!namesTopic(&all, "Nobody called."));
}

test "a topic the session holds is left out, and the newest message and the count of sources rank the rest" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const all = [_]TopicName{
        topicOf(1, "Priya", &.{}, 9, false),
        topicOf(2, "Sam", &.{}, 4, false),
        topicOf(3, "Lee", &.{}, 6, false),
        topicOf(4, "Kim", &.{}, 5, false),
        topicOf(5, "Ana", &.{}, 3, false),
    };
    var ids: [8]i64 = undefined;
    const conversation = "Priya and Lee were there. Sam too. Kim said hi. What about Ana?";
    const ranked = try rankTopics(arena.allocator(), &all, conversation, "What about Ana?", .{});
    // Ana is in the newest message. The rest follow by sources: Priya, Lee, Kim, Sam.
    try std.testing.expectEqualSlices(i64, &.{ 5, 1, 3, 4, 2 }, idsOf(ranked, &ids));

    var held = [_]i64{ 1, 5 };
    const without = try rankTopics(arena.allocator(), &all, conversation, "What about Ana?", .{ .topics = &held });
    try std.testing.expectEqualSlices(i64, &.{ 3, 4, 2 }, idsOf(without, &ids));
    // Ana is held, and the newest message still names her.
    try std.testing.expect(namesTopic(&all, "What about Ana?"));
}

test "a topic named only in an earlier message still comes back, after one the newest message names" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const all = [_]TopicName{
        topicOf(1, "Priya", &.{}, 9, false),
        topicOf(2, "Sam", &.{}, 3, false),
    };
    var ids: [4]i64 = undefined;
    const ranked = try rankTopics(arena.allocator(), &all, "I saw Priya.\nWhat did Sam say?", "What did Sam say?", .{});
    try std.testing.expectEqualSlices(i64, &.{ 2, 1 }, idsOf(ranked, &ids));
    try std.testing.expect(ranked[0].in_latest);
    try std.testing.expect(!ranked[1].in_latest);

    // The message before names Priya, and the newest one names no one.
    const short = try rankTopics(arena.allocator(), &all, "I saw Priya.\nwhat about her?", "what about her?", .{});
    try std.testing.expectEqualSlices(i64, &.{1}, idsOf(short, &ids));
    try std.testing.expect(!namesTopic(&all, "what about her?"));
}

test "known ids are sorted by kind, and any other id is ignored" {
    var found = try parseKnown(std.testing.allocator, &.{ "topic-7", "entry-12", "chat-4", "about-you", "entry-x", "entry-0", "topic-", "note-3", "entry-12" });
    defer found.deinit(std.testing.allocator);
    try std.testing.expectEqualSlices(i64, &.{7}, found.topics);
    try std.testing.expectEqualSlices(i64, &.{ 12, 12 }, found.entries);
    try std.testing.expectEqualSlices(i64, &.{4}, found.chats);
    try std.testing.expect(found.hasTopic(7) and !found.hasTopic(12));
    try std.testing.expect(found.hasEntry(12) and !found.hasEntry(4));
    try std.testing.expect(found.hasChat(4));
}

test "a request joins its texts and refuses text past the limits" {
    var request = (try fromWire(std.testing.allocator, .{
        .texts = &.{ "I saw Priya.", "what about her?" },
        .latest = "what about her?",
        .excludeChat = 4,
        .known = &.{ "topic-1", "entry-2" },
        .wantAbout = true,
    })).?;
    defer request.deinit(std.testing.allocator);
    try std.testing.expectEqualStrings("I saw Priya.\nwhat about her?", request.text);
    try std.testing.expectEqualStrings("what about her?", request.latest);
    try std.testing.expectEqual(@as(i64, 4), request.exclude_chat);
    try std.testing.expect(request.want_about);
    try std.testing.expect(request.known.hasTopic(1) and request.known.hasEntry(2));

    // Nothing at all is a request, and so is a chat that has not saved.
    var empty = (try fromWire(std.testing.allocator, .{})).?;
    defer empty.deinit(std.testing.allocator);
    try std.testing.expectEqual(@as(i64, 0), empty.exclude_chat);

    try std.testing.expect(try fromWire(std.testing.allocator, .{ .excludeChat = 0 }) == null);
    const big = try std.testing.allocator.alloc(u8, max_text_bytes + 1);
    defer std.testing.allocator.free(big);
    @memset(big, 'a');
    try std.testing.expect(try fromWire(std.testing.allocator, .{ .latest = big }) == null);
    try std.testing.expect(try fromWire(std.testing.allocator, .{ .texts = &.{big} }) == null);
}

test "the best three sources are kept, each once, with no word-only hits, no held ids, and not the chat being answered" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const found = [_]Candidate{
        .{ .kind = .entry, .id = 1, .score = 0.61 },
        .{ .kind = .entry, .id = 2, .score = 0 },
        .{ .kind = .chat, .id = 4, .score = 0.70 },
        .{ .kind = .chat, .id = 4, .score = 0.74 },
        .{ .kind = .entry, .id = 3, .score = 0.58 },
        .{ .kind = .chat, .id = 9, .score = 0.90 },
        .{ .kind = .entry, .id = 5, .score = 0.55 },
        .{ .kind = .entry, .id = 6, .score = 0.80 },
    };
    // Chat 9 is the one being answered, and entry 6 is already held.
    var held_entries = [_]i64{6};
    const picked = try pickSources(arena.allocator(), &found, .{ .entries = &held_entries }, 9);
    try std.testing.expectEqual(@as(usize, 3), picked.len);
    // Chat 4 shows once, with its better score. Entry 2 has no score, so it is out.
    try std.testing.expectEqual(SourceKind.chat, picked[0].kind);
    try std.testing.expectEqual(@as(i64, 4), picked[0].id);
    try std.testing.expectEqual(@as(f32, 0.74), picked[0].score);
    try std.testing.expectEqual(@as(i64, 1), picked[1].id);
    try std.testing.expectEqual(@as(i64, 3), picked[2].id);

    var held_chats = [_]i64{4};
    const without_chat = try pickSources(arena.allocator(), &found, .{ .chats = &held_chats }, 0);
    for (without_chat) |item| try std.testing.expect(!(item.kind == .chat and item.id == 4));

    const none = try pickSources(arena.allocator(), &.{}, .{}, 0);
    try std.testing.expectEqual(@as(usize, 0), none.len);
}
