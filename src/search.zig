//! Keyword scoring for search, done at query time.
//!
//! Nothing here is kept between searches: no index, no table, and no file.
//! A search reads the text it scans, counts the query's words in it, scores
//! the documents with BM25, and forgets the counts. Reciprocal Rank Fusion
//! then merges that ranking with the rankings by meaning.
//!
//! Every function is pure. `journal.zig` reads and decrypts the text, and this
//! file does the counting.

const std = @import("std");

/// A query uses at most this many different words.
pub const max_terms = 16;
/// A word longer than this is skipped, in a query and in a document. It is
/// a URL or an encoded blob, not a word anyone searches for.
pub const max_token_bytes = 48;

/// BM25's two settings: how fast a repeated word stops counting, and how much
/// a long document is held back.
pub const bm25_k1: f64 = 1.2;
pub const bm25_b: f64 = 0.75;

/// Reciprocal Rank Fusion's constant. A bigger value flattens the gap between
/// the top ranks.
pub const rrf_k: f64 = 60;

// --- Words ---

/// Whether a code point belongs inside a word: a letter or a digit. Sage has
/// no Unicode tables, so non-ASCII text is told apart by block. Punctuation
/// and symbol blocks split words, and every script's letters join them. The
/// blocks cover what a journal holds, not every code point.
pub fn isWordCodepoint(cp: u21) bool {
    if (cp < 0x80) return std.ascii.isAlphanumeric(@intCast(cp));
    // Latin-1 punctuation and symbols, except the three letters among them.
    if (cp < 0xC0) return cp == 0xAA or cp == 0xB5 or cp == 0xBA;
    // Latin letters and IPA, except the multiplication and division signs.
    if (cp < 0x2B0) return cp != 0xD7 and cp != 0xF7;
    // Spacing modifiers.
    if (cp < 0x300) return false;
    // Combining marks stay in the word, so a letter written as a base plus an
    // accent is one word. Then Greek, Cyrillic, and the scripts after them.
    if (cp < 0x2000) return true;
    // General punctuation, symbols, arrows, math, and box drawing.
    if (cp < 0x2C00) return false;
    if (cp < 0x2E00) return true;
    if (cp < 0x2E80) return false;
    if (cp < 0x3000) return true;
    // CJK punctuation, except the iteration marks, which are letters.
    if (cp < 0x3040) return cp >= 0x3005 and cp <= 0x3007;
    // Kana, Han, Hangul, and the rest, except the katakana middle dot.
    if (cp < 0xD800) return cp != 0x30FB;
    // Surrogates and private use.
    if (cp < 0xF900) return false;
    // Compatibility ideographs and presentation forms.
    if (cp < 0xFE00) return true;
    if (cp < 0xFE70) return false;
    if (cp < 0xFEFF) return true;
    if (cp < 0xFF00) return false;
    // Fullwidth digits and Latin letters, and halfwidth kana.
    if (cp < 0x10000) {
        return (cp >= 0xFF10 and cp <= 0xFF19) or (cp >= 0xFF21 and cp <= 0xFF3A) or
            (cp >= 0xFF41 and cp <= 0xFF5A) or (cp >= 0xFF66 and cp <= 0xFFDC);
    }
    // Other scripts, then emoji and symbols, then the rare Han blocks.
    if (cp < 0x1F000) return true;
    if (cp < 0x20000) return false;
    return cp < 0x40000;
}

/// The lower case of each ASCII letter and digit, and 0 for every other byte,
/// so most of a journal is read with one lookup per byte.
const ascii_lower: [128]u8 = blk: {
    var table = [_]u8{0} ** 128;
    for (&table, 0..) |*slot, index| {
        const ch: u8 = @intCast(index);
        if (std.ascii.isAlphanumeric(ch)) slot.* = std.ascii.toLower(ch);
    }
    break :blk table;
};

/// Han characters and kana have no spaces between words, so each one counts
/// as a word of its own. A search for a Japanese or Chinese word then finds
/// the characters, in whatever order and wherever they stand.
pub fn isIdeograph(cp: u21) bool {
    return switch (cp) {
        0x3041...0x309F, 0x30A1...0x30FA, 0x30FD...0x30FF => true,
        0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF => true,
        0x20000...0x3FFFF => true,
        else => false,
    };
}

/// The lower case of a code point, for the scripts that have one. Latin,
/// Greek, and Cyrillic cover the writing a journal is likely to hold.
pub fn lowerCodepoint(cp: u21) u21 {
    return switch (cp) {
        'A'...'Z' => cp + 32,
        0xC0...0xD6, 0xD8...0xDE => cp + 32,
        // Latin Extended-A pairs each capital with the letter after it.
        0x100...0x12F, 0x132...0x137, 0x14A...0x177 => if (cp % 2 == 0) cp + 1 else cp,
        0x130 => 'i',
        0x139...0x148, 0x179...0x17E => if (cp % 2 == 1) cp + 1 else cp,
        0x178 => 0xFF,
        0x386 => 0x3AC,
        0x388...0x38A => cp + 37,
        0x38C => 0x3CC,
        0x38E, 0x38F => cp + 63,
        0x391...0x3A1, 0x3A3...0x3AB => cp + 32,
        // A final sigma and a medial sigma are one letter.
        0x3C2 => 0x3C3,
        0x400...0x40F => cp + 80,
        0x410...0x42F => cp + 32,
        0x460...0x481, 0x48A...0x4BF, 0x4D0...0x52F => if (cp % 2 == 0) cp + 1 else cp,
        // Latin Extended Additional, where Vietnamese lives.
        0x1E00...0x1E95, 0x1EA0...0x1EFF => if (cp % 2 == 0) cp + 1 else cp,
        0xFF21...0xFF3A => cp + 32,
        else => cp,
    };
}

pub const Decoded = struct { cp: u21, width: u3, valid: bool };

pub fn decodeAt(text: []const u8, at: usize) Decoded {
    const first = text[at];
    if (first < 0x80) return .{ .cp = first, .width = 1, .valid = true };
    const width = std.unicode.utf8ByteSequenceLength(first) catch return .{ .cp = 0, .width = 1, .valid = false };
    if (at + width > text.len) return .{ .cp = 0, .width = 1, .valid = false };
    const cp = std.unicode.utf8Decode(text[at..][0..width]) catch return .{ .cp = 0, .width = 1, .valid = false };
    return .{ .cp = cp, .width = @intCast(width), .valid = true };
}

pub fn isWordAt(text: []const u8, at: usize) bool {
    if (at >= text.len) return false;
    const found = decodeAt(text, at);
    return found.valid and isWordCodepoint(found.cp);
}

/// The width of an apostrophe at `at`: the ASCII one or the typographic one,
/// or 0 when the text there is something else.
fn apostropheWidth(text: []const u8, at: usize) usize {
    if (at >= text.len) return 0;
    if (text[at] == '\'') return 1;
    if (std.mem.startsWith(u8, text[at..], "\u{2019}")) return 3;
    return 0;
}

/// A plural or a possessive folds to its singular, lightly. This is not
/// stemming: "running" stays "running". The fold only has to agree with
/// itself, because a query and a document both pass through it, so "cats"
/// and "cat" meet at "cat" and "stories" and "story" meet at "story".
///
/// - "-sses" drops "es" ("classes" is "class").
/// - "-ies" and "-ie" become "-y" ("stories" and "story", "movies" and
///   "movie").
/// - "-xes", "-ches", "-shes", and "-zzes" drop "es" ("boxes" is "box").
/// - Any other "-s" drops, unless a double s, "-us", or "-is" comes before it,
///   so "class", "bus", and "this" stay.
///
/// Edits `word` in place and returns its new length.
fn foldPlural(word: []u8, len: usize) usize {
    if (len < 3) return len;
    // Every ending below ends in "s" or "e".
    if (word[len - 1] != 's' and word[len - 1] != 'e') return len;
    const text = word[0..len];
    if (len > 4 and std.mem.endsWith(u8, text, "ies")) {
        word[len - 3] = 'y';
        return len - 2;
    }
    if (len > 4 and std.mem.endsWith(u8, text, "ie")) {
        word[len - 2] = 'y';
        return len - 1;
    }
    if (len < 4 or text[len - 1] != 's') return len;
    if (std.mem.endsWith(u8, text, "sses")) return len - 2;
    if (len > 4 and (std.mem.endsWith(u8, text, "xes") or
        std.mem.endsWith(u8, text, "ches") or
        std.mem.endsWith(u8, text, "shes") or
        std.mem.endsWith(u8, text, "zzes"))) return len - 2;
    return switch (text[len - 2]) {
        's', 'u', 'i' => len,
        else => len - 1,
    };
}

pub const Token = struct {
    /// The word as it is searched: lower case, possessive and plural folded.
    /// It lives in the iterator and holds until the next call.
    text: []const u8,
    /// Where the word starts in the text, in bytes.
    start: usize,
};

/// Splits text into words. A word is a run of letters and digits. Everything
/// else is a break, with three exceptions. A trailing "'s" or "’s" belongs to
/// no word, so "Mom's" is "mom". A word before a trailing "'t" is the stem of
/// a contraction and is dropped, so "don't" is no word and only "Don" is
/// "don". And each Han character or kana is a word of its own. A lone ASCII
/// letter is dropped, because a contraction leaves one behind ("I'd" is "I"
/// and "d"), and so is a word past `max_token_bytes`.
pub const Tokens = struct {
    source: []const u8,
    at: usize = 0,
    buf: [max_token_bytes]u8 = undefined,
    /// Skip the words on the stop list. A query sets it. A document does not
    /// need it, because a document word can match only a query word, and a
    /// query word is never on the list.
    drop_stopwords: bool = false,

    pub fn init(source: []const u8) Tokens {
        return .{ .source = source };
    }

    pub fn next(self: *Tokens) ?Token {
        // The scan reads and writes locals and stores `at` back, which keeps
        // the hot loop out of memory.
        const source = self.source;
        var at = self.at;
        defer self.at = at;
        while (true) {
            // Find the first character of a word.
            while (true) {
                if (at >= source.len) return null;
                const first = source[at];
                if (first < 0x80) {
                    if (ascii_lower[first] != 0) break;
                    at += 1;
                    continue;
                }
                if (isWordAt(source, at)) break;
                at += decodeAt(source, at).width;
            }

            const start = at;
            var len: usize = 0;
            var overflow = false;
            while (at < source.len) {
                const first = source[at];
                if (first < 0x80) {
                    // Nearly every byte of a journal takes this turn.
                    const lower_byte = ascii_lower[first];
                    if (lower_byte == 0) break;
                    if (len >= max_token_bytes) {
                        overflow = true;
                    } else {
                        self.buf[len] = lower_byte;
                        len += 1;
                    }
                    at += 1;
                    continue;
                }
                const found = decodeAt(source, at);
                if (!found.valid or !isWordCodepoint(found.cp)) break;
                const cp = found.cp;
                const width: usize = found.width;
                const ideograph = isIdeograph(cp);
                // An ideograph ends the word before it, and stands alone.
                if (ideograph and len > 0) break;
                const lower = lowerCodepoint(cp);
                if (lower < 0x80) {
                    if (len >= max_token_bytes) {
                        overflow = true;
                    } else {
                        self.buf[len] = @intCast(lower);
                        len += 1;
                    }
                } else if (len + 4 > max_token_bytes) {
                    overflow = true;
                } else {
                    // `lower` is a scalar value and four bytes are free.
                    len += std.unicode.utf8Encode(lower, self.buf[len..]) catch unreachable;
                }
                at += width;
                if (ideograph) break;
            }

            // A word followed by "'s" is a possessive, and one followed by
            // "'t" is the stem of a negative contraction.
            var contraction = false;
            if (at < source.len) {
                const apostrophe = apostropheWidth(source, at);
                const after = at + apostrophe;
                if (apostrophe > 0 and after < source.len and !isWordAt(source, after + 1)) {
                    switch (source[after]) {
                        's', 'S' => at = after + 1,
                        't', 'T' => {
                            at = after + 1;
                            contraction = true;
                        },
                        else => {},
                    }
                }
            }

            if (overflow or len == 0) continue;
            // "don't" leaves "don", which is also a name. The stem of "n't"
            // is never what a search looks for, so it is no word at all.
            if (contraction) continue;
            if (len == 1 and std.ascii.isAlphabetic(self.buf[0])) continue;
            // The stop list reads the word before the fold: "does" and "has"
            // end in "s" and would lose it.
            if (self.drop_stopwords and isStopword(self.buf[0..len])) continue;
            len = foldPlural(&self.buf, len);
            return .{ .text = self.buf[0..len], .start = start };
        }
    }
};

// --- The query ---

/// Words that carry no meaning of their own. A query leaves them out, because
/// an entry that holds "the" is not a match for anything. A document is not
/// checked against this list: a document word can match only a query word,
/// and a query word is never in it.
///
/// A word that is also a common first name, such as "will", "may", or "don",
/// is not on the list, so a search for a friend finds them. BM25 already
/// counts a word that most entries hold for little.
const stopwords = std.StaticStringMap(void).initComptime(.{
    .{"a"},        .{"about"},      .{"above"},     .{"after"},   .{"again"}, .{"all"},        .{"also"},
    .{"am"},       .{"an"},         .{"and"},       .{"any"},     .{"are"},   .{"as"},         .{"at"},
    .{"be"},       .{"because"},    .{"been"},      .{"before"},  .{"being"}, .{"below"},      .{"between"},
    .{"both"},     .{"but"},        .{"by"},        .{"can"},     .{"could"}, .{"did"},        .{"do"},
    .{"does"},     .{"doing"},      .{"down"},      .{"during"},  .{"each"},  .{"few"},        .{"for"},
    .{"from"},     .{"further"},    .{"had"},       .{"has"},     .{"have"},  .{"having"},     .{"he"},
    .{"her"},      .{"here"},       .{"hers"},      .{"herself"}, .{"him"},   .{"himself"},    .{"his"},
    .{"how"},      .{"i"},          .{"if"},        .{"in"},      .{"into"},  .{"is"},         .{"it"},
    .{"its"},      .{"itself"},     .{"just"},      .{"me"},      .{"might"}, .{"more"},       .{"most"},
    .{"must"},     .{"my"},         .{"myself"},    .{"no"},      .{"nor"},   .{"not"},        .{"now"},
    .{"of"},       .{"off"},        .{"on"},        .{"once"},    .{"only"},  .{"or"},         .{"other"},
    .{"our"},      .{"ours"},       .{"ourselves"}, .{"out"},     .{"over"},  .{"own"},        .{"same"},
    .{"shall"},    .{"she"},        .{"should"},    .{"so"},      .{"some"},  .{"such"},       .{"than"},
    .{"that"},     .{"the"},        .{"their"},     .{"theirs"},  .{"them"},  .{"themselves"}, .{"then"},
    .{"there"},    .{"these"},      .{"they"},      .{"this"},    .{"those"}, .{"through"},    .{"to"},
    .{"too"},      .{"under"},      .{"until"},     .{"up"},      .{"very"},  .{"was"},        .{"we"},
    .{"were"},     .{"what"},       .{"when"},      .{"where"},   .{"which"}, .{"while"},      .{"who"},
    .{"whom"},     .{"why"},        .{"with"},      .{"would"},   .{"you"},   .{"your"},       .{"yours"},
    .{"yourself"}, .{"yourselves"},
    // What "I'll", "they're", and "we've" leave once the apostrophe splits
    // them. The stem of "don't" never reaches this list: `Tokens` drops it.
    .{"ll"},        .{"re"},      .{"ve"},
});

pub fn isStopword(word: []const u8) bool {
    return stopwords.has(word);
}

/// The words of a search, ready to count. At most `max_terms`, each once, in
/// the order the query gave them. A word on the stop list is not a term.
pub const Query = struct {
    bytes: [max_terms * max_token_bytes]u8 = undefined,
    lens: [max_terms]u8 = @splat(0),
    count: usize = 0,
    /// Bit n is set when some term is n bytes long, so `indexOf` turns away
    /// most words of a document with one test.
    length_mask: u64 = 0,

    pub fn parse(text: []const u8) Query {
        var query: Query = .{};
        var tokens = Tokens.init(text);
        tokens.drop_stopwords = true;
        while (tokens.next()) |token| {
            if (query.count >= max_terms) break;
            if (query.indexOf(token.text) != null) continue;
            const at = query.count * max_token_bytes;
            @memcpy(query.bytes[at..][0..token.text.len], token.text);
            query.lens[query.count] = @intCast(token.text.len);
            query.length_mask |= @as(u64, 1) << @intCast(token.text.len);
            query.count += 1;
        }
        return query;
    }

    pub fn term(self: *const Query, index: usize) []const u8 {
        const at = index * max_token_bytes;
        return self.bytes[at..][0..self.lens[index]];
    }

    /// Which term `word` is, or null. `word` must be folded already, as the
    /// words from `Tokens` are.
    pub fn indexOf(self: *const Query, word: []const u8) ?usize {
        if (word.len >= 64 or (self.length_mask >> @intCast(word.len)) & 1 == 0) return null;
        for (0..self.count) |index| {
            if (self.lens[index] == word.len and std.mem.eql(u8, self.term(index), word)) return index;
        }
        return null;
    }
};

// --- Counting words ---

/// How often each term of `query` occurs in `text`, added to `counts`. Returns
/// how many words the text holds, which BM25 reads as its length.
fn countWords(query: *const Query, text: []const u8, counts: *[max_terms]u32) u32 {
    var tokens = Tokens.init(text);
    var total: u32 = 0;
    while (tokens.next()) |token| {
        total += 1;
        if (query.indexOf(token.text)) |index| counts[index] += 1;
    }
    return total;
}

/// Where the first word of `text` that is a term of `query` starts, in bytes,
/// or null when none is. A caller uses it to show the words around a match.
pub fn firstMatch(query: *const Query, text: []const u8) ?usize {
    var tokens = Tokens.init(text);
    while (tokens.next()) |token| {
        if (query.indexOf(token.text) != null) return token.start;
    }
    return null;
}

// --- BM25 ---

pub const Ranked = struct {
    key: i64,
    score: f64,
};

/// BM25 over the documents given to `add`. The corpus is whatever the caller
/// scanned: its size, its average length, and how many documents hold each
/// word all come from those documents, so a search limited to one month
/// weighs its words against that month.
pub const Scan = struct {
    query: Query,
    documents: u32 = 0,
    total_words: u64 = 0,
    /// How many documents hold each term.
    holding: [max_terms]u32 = @splat(0),
    /// The documents that hold at least one term. The rest only count toward
    /// the corpus.
    found: std.ArrayList(Found) = .empty,

    const Found = struct {
        key: i64,
        words: u32,
        counts: [max_terms]u32,
    };

    pub fn init(query: Query) Scan {
        return .{ .query = query };
    }

    pub fn deinit(self: *Scan, allocator: std.mem.Allocator) void {
        self.found.deinit(allocator);
    }

    /// Reads one document, made of `parts` such as a title and a body. Returns
    /// whether any term of the query occurs in it.
    pub fn add(self: *Scan, allocator: std.mem.Allocator, key: i64, parts: []const []const u8) !bool {
        var counts: [max_terms]u32 = @splat(0);
        var words: u32 = 0;
        for (parts) |part| words +|= countWords(&self.query, part, &counts);
        self.documents += 1;
        self.total_words += words;
        var any = false;
        for (counts, 0..) |count, index| {
            if (count == 0) continue;
            self.holding[index] += 1;
            any = true;
        }
        if (any) try self.found.append(allocator, .{ .key = key, .words = words, .counts = counts });
        return any;
    }

    /// The documents that hold a term, best first. Equal scores come in key
    /// order, so a search gives the same answer twice. The slice is the
    /// caller's.
    pub fn rank(self: *const Scan, allocator: std.mem.Allocator) ![]Ranked {
        const ranked = try allocator.alloc(Ranked, self.found.items.len);
        errdefer allocator.free(ranked);
        const documents: f64 = @floatFromInt(self.documents);
        const average: f64 = if (self.documents == 0) 1 else @max(1, @as(f64, @floatFromInt(self.total_words)) / documents);
        for (self.found.items, ranked) |item, *out| {
            var score: f64 = 0;
            const length: f64 = @floatFromInt(item.words);
            for (0..self.query.count) |index| {
                const count: f64 = @floatFromInt(item.counts[index]);
                if (count == 0) continue;
                const holding: f64 = @floatFromInt(self.holding[index]);
                // The form that never goes below zero, so a word in every
                // document adds nothing instead of subtracting.
                const idf = @log(1 + (documents - holding + 0.5) / (holding + 0.5));
                const norm = 1 - bm25_b + bm25_b * length / average;
                score += idf * count * (bm25_k1 + 1) / (count + bm25_k1 * norm);
            }
            out.* = .{ .key = item.key, .score = score };
        }
        std.mem.sort(Ranked, ranked, {}, struct {
            fn before(_: void, a: Ranked, b: Ranked) bool {
                if (a.score != b.score) return a.score > b.score;
                return a.key < b.key;
            }
        }.before);
        return ranked;
    }
};

// --- Reciprocal Rank Fusion ---

pub fn Fused(comptime Key: type) type {
    return struct { key: Key, score: f64 };
}

/// Merges ranked lists into one. Each list holds keys best first. A key's
/// score is the sum, over the lists that hold it, of 1 / (`rrf_k` + rank),
/// counting rank from 1. A key that two lists both rank well beats one that
/// only one list ranks first. The result is best first, and equal scores come
/// in the order the keys were first seen, reading the lists in turn. A list
/// that holds a key twice counts its first place only. The slice is the
/// caller's.
pub fn fuse(comptime Key: type, allocator: std.mem.Allocator, lists: []const []const Key) ![]Fused(Key) {
    const Entry = struct { key: Key, score: f64, seen: usize, last_list: usize };
    var entries = std.ArrayList(Entry).empty;
    defer entries.deinit(allocator);
    var slots = std.AutoHashMap(Key, usize).init(allocator);
    defer slots.deinit();
    for (lists, 0..) |list, list_index| {
        for (list, 0..) |key, rank| {
            const slot = try slots.getOrPut(key);
            if (!slot.found_existing) {
                slot.value_ptr.* = entries.items.len;
                try entries.append(allocator, .{ .key = key, .score = 0, .seen = entries.items.len, .last_list = std.math.maxInt(usize) });
            }
            const entry = &entries.items[slot.value_ptr.*];
            if (entry.last_list == list_index) continue;
            entry.last_list = list_index;
            entry.score += 1.0 / (rrf_k + @as(f64, @floatFromInt(rank + 1)));
        }
    }
    std.mem.sort(Entry, entries.items, {}, struct {
        fn before(_: void, a: Entry, b: Entry) bool {
            if (a.score != b.score) return a.score > b.score;
            return a.seen < b.seen;
        }
    }.before);
    const fused = try allocator.alloc(Fused(Key), entries.items.len);
    for (entries.items, fused) |entry, *out| out.* = .{ .key = entry.key, .score = entry.score };
    return fused;
}

// --- Tests ---

fn expectWords(text: []const u8, expected: []const []const u8) !void {
    var tokens = Tokens.init(text);
    var index: usize = 0;
    while (tokens.next()) |token| : (index += 1) {
        if (index >= expected.len) {
            std.debug.print("extra word \"{s}\" in \"{s}\"\n", .{ token.text, text });
            return error.TestUnexpectedResult;
        }
        try std.testing.expectEqualStrings(expected[index], token.text);
    }
    try std.testing.expectEqual(expected.len, index);
}

fn expectTerms(text: []const u8, expected: []const []const u8) !void {
    const query = Query.parse(text);
    try std.testing.expectEqual(expected.len, query.count);
    for (expected, 0..) |want, index| try std.testing.expectEqualStrings(want, query.term(index));
}

test "words are lower case and split on anything but letters and digits" {
    try expectWords("Fog, over the creek: 3 crows -- and a 2026 plan!", &.{ "fog", "over", "the", "creek", "3", "crow", "and", "2026", "plan" });
    try expectWords("  \n\t ", &.{});
    try expectWords("", &.{});
    try expectWords("well-known e-mail", &.{ "well", "known", "mail" });
}

test "words handle letters outside ASCII" {
    try expectWords("Café ZOË Müller naïve", &.{ "café", "zoë", "müller", "naïve" });
    try expectWords("ÉCOLE Ångström", &.{ "école", "ångström" });
    try expectWords("Привет МИР", &.{ "привет", "мир" });
    try expectWords("ΑΘΗΝΑ Αθήνα", &.{ "αθηνα", "αθήνα" });
    // A pair of capitals in Latin Extended-A, and a Vietnamese capital.
    try expectWords("ŁÓDŹ Việt", &.{ "łódź", "việt" });
    // A word written as a base letter and a combining accent stays whole.
    try expectWords("cafe\u{301} ok", &.{ "cafe\u{301}", "ok" });
}

test "emoji, symbols, and typographic punctuation break words" {
    try expectWords("sun☀️rise — “quoted”… 5×3 ok", &.{ "sun", "rise", "quoted", "5", "3", "ok" });
    try expectWords("walk🚶talk", &.{ "walk", "talk" });
}

test "bytes that are not UTF-8 break words and are never read as letters" {
    try expectWords("ab\xffcd \xc3", &.{ "ab", "cd" });
}

test "a trailing possessive belongs to no word" {
    try expectWords("Mom's house, James's car, the dogs' bowl", &.{ "mom", "house", "jame", "car", "the", "dog", "bowl" });
    try expectWords("Mom\u{2019}s house", &.{ "mom", "house" });
    // An apostrophe followed by more letters is not a possessive.
    try expectWords("O'Brien said", &.{ "brien", "said" });
    // Nor is a lone s with letters after it.
    try expectWords("it's fine", &.{ "it", "fine" });
}

test "a lone ASCII letter is dropped but a digit is kept" {
    try expectWords("I'd I x 7 a5", &.{ "7", "a5" });
}

test "a plural folds to its singular and nothing heavier happens" {
    try expectWords("boxes box cats cat", &.{ "box", "box", "cat", "cat" });
    try expectWords("classes class glass glasses", &.{ "class", "class", "glass", "glass" });
    try expectWords("stories story movies movie cities city", &.{ "story", "story", "movy", "movy", "city", "city" });
    try expectWords("churches wishes buzzes", &.{ "church", "wish", "buzz" });
    try expectWords("houses days keys", &.{ "house", "day", "key" });
    // These keep their s: a double s, "-us", "-is", and words too short.
    try expectWords("bus jesus chris gas this", &.{ "bus", "jesus", "chris", "gas", "this" });
    // Other endings stay.
    try expectWords("running walked", &.{ "running", "walked" });
}

test "a word past the cap is skipped" {
    const long = "a" ** (max_token_bytes + 1);
    try expectWords("before " ++ long ++ " after", &.{ "before", "after" });
    const fits = "b" ** max_token_bytes;
    try expectWords(fits, &.{fits});
    // Two bytes a letter: the cap counts bytes, not letters.
    const wide = "é" ** (max_token_bytes / 2 + 1);
    try expectWords("x1 " ++ wide ++ " y2", &.{ "x1", "y2" });
}

test "words from random text stay inside the text and under the cap" {
    // The pieces mix ASCII, accents, kana, emoji, apostrophes, bytes that are
    // not UTF-8, cut characters, and runs past the cap.
    const pieces = [_][]const u8{
        "a",         "Z",    "9",    " ",        ",",       "'", "\u{2019}", "s", "t",
        "é",
        "É",
        "東",
        "Ω",
        "\u{1F6B6}", "\xff", "\xc3", "\xe2\x80", "x" ** 50,
        "é" ** 30,
        "\u{301}",
    };
    var prng = std.Random.DefaultPrng.init(0x70c3);
    const random = prng.random();
    var text_buf: [512]u8 = undefined;
    for (0..3000) |_| {
        var len: usize = 0;
        while (random.uintLessThan(u8, 60) != 0) {
            const piece = pieces[random.uintLessThan(usize, pieces.len)];
            if (len + piece.len > text_buf.len) break;
            @memcpy(text_buf[len..][0..piece.len], piece);
            len += piece.len;
        }
        const text = text_buf[0..len];
        var tokens = Tokens.init(text);
        var last_start: ?usize = null;
        while (tokens.next()) |token| {
            try std.testing.expect(token.text.len > 0 and token.text.len <= max_token_bytes);
            try std.testing.expect(token.start < text.len);
            try std.testing.expect(isWordAt(text, token.start));
            if (last_start) |previous| try std.testing.expect(token.start > previous);
            last_start = token.start;
        }
        try std.testing.expect(tokens.at <= text.len);
        const query = Query.parse(text);
        try std.testing.expect(query.count <= max_terms);
    }
}

test "each Han character or kana is a word of its own" {
    try expectWords("東京に行った", &.{ "東", "京", "に", "行", "っ", "た" });
    try expectWords("ok東京ok", &.{ "ok", "東", "京", "ok" });
}

test "a token knows where it starts" {
    var tokens = Tokens.init("  Zoë's café");
    const first = tokens.next().?;
    try std.testing.expectEqualStrings("zoë", first.text);
    try std.testing.expectEqual(@as(usize, 2), first.start);
    const second = tokens.next().?;
    try std.testing.expectEqualStrings("café", second.text);
    try std.testing.expectEqual(@as(usize, 9), second.start);
    try std.testing.expect(tokens.next() == null);
}

test "a query drops stop words and repeats, and keeps the order" {
    try expectTerms("How did I feel about moving to Austin?", &.{ "feel", "moving", "austin" });
    try expectTerms("the THE The", &.{});
    try expectTerms("Priya priya PRIYA's moving", &.{ "priya", "moving" });
    try expectTerms("", &.{});
    // The stop list reads the word as written, before the fold.
    try expectTerms("does has was", &.{});
    // A contraction leaves no word, or a fragment on the list.
    try expectTerms("don't they're I'll we've", &.{});
    try expectTerms("won't", &.{});
}

test "a name that is also a common word stays in the query" {
    try expectTerms("dinner with Will and May", &.{ "dinner", "will", "may" });
    try expectTerms("Don called", &.{ "don", "called" });
}

test "the stem of a negative contraction is no word, in a query or a document" {
    // "Don" is a name, and "don't" must not find it.
    try expectWords("I don't know, Don", &.{ "know", "don" });
    try expectWords("we can’t, won't, didn't", &.{"we"});
    // An apostrophe and a t with letters after it is not a contraction.
    try expectWords("O'Toole", &.{"toole"});
}

test "a query keeps at most sixteen terms" {
    const query = Query.parse("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen");
    try std.testing.expectEqual(@as(usize, max_terms), query.count);
    try std.testing.expectEqualStrings("one", query.term(0));
    try std.testing.expectEqualStrings("sixteen", query.term(15));
    try std.testing.expect(query.indexOf("seventeen") == null);
}

test "firstMatch finds where the first term starts" {
    const query = Query.parse("creek");
    const text = "The fog sat over the trail. By the Creek the sun came out.";
    try std.testing.expectEqual(@as(?usize, 35), firstMatch(&query, text));
    try std.testing.expectEqual(@as(?usize, null), firstMatch(&query, "No water here."));
}

fn docs(allocator: std.mem.Allocator, query_text: []const u8, texts: []const []const u8) !struct { scan: Scan, ranked: []Ranked } {
    var scan = Scan.init(Query.parse(query_text));
    errdefer scan.deinit(allocator);
    for (texts, 0..) |text, index| _ = try scan.add(allocator, @intCast(index), &.{text});
    return .{ .scan = scan, .ranked = try scan.rank(allocator) };
}

test "BM25 ranks a rarer word above a common one" {
    const a = std.testing.allocator;
    const texts = [_][]const u8{
        "We walked and walked and walked by the lake today",
        "Dinner with Priya at the lake house",
        "A walk to the shop, then home",
        "The lake was calm, and I walked a little",
    };
    var found = try docs(a, "Priya lake", &texts);
    defer found.scan.deinit(a);
    defer a.free(found.ranked);
    // Entry 1 is the only one that names Priya.
    try std.testing.expectEqual(@as(i64, 1), found.ranked[0].key);
    try std.testing.expectEqual(@as(usize, 3), found.ranked.len);
    try std.testing.expect(found.ranked[0].score > found.ranked[1].score);
}

test "BM25 lets a repeated word count less each time" {
    const a = std.testing.allocator;
    const texts = [_][]const u8{
        "fog fog fog fog fog fog fog fog",
        "fog fog",
        "nothing to see",
        "another day",
    };
    var found = try docs(a, "fog", &texts);
    defer found.scan.deinit(a);
    defer a.free(found.ranked);
    try std.testing.expectEqual(@as(i64, 0), found.ranked[0].key);
    // Eight times is not four times as good as twice.
    try std.testing.expect(found.ranked[0].score < 4 * found.ranked[1].score);
}

test "BM25 holds a long document back" {
    const a = std.testing.allocator;
    const texts = [_][]const u8{
        "fog " ++ ("filler " ** 60),
        "fog on the creek",
        "a plain day",
        "another plain day",
    };
    var found = try docs(a, "fog", &texts);
    defer found.scan.deinit(a);
    defer a.free(found.ranked);
    try std.testing.expectEqual(@as(i64, 1), found.ranked[0].key);
    try std.testing.expectEqual(@as(i64, 0), found.ranked[1].key);
}

fn scoreOf(ranked: []const Ranked, key: i64) f64 {
    for (ranked) |item| if (item.key == key) return item.score;
    return 0;
}

/// How much better a document with only "fog" scores than one with "fog" and
/// "creek", when `extra` documents that hold neither share the scan.
fn fogAgainstCreek(allocator: std.mem.Allocator, extra: usize) !f64 {
    var scan = Scan.init(Query.parse("fog creek"));
    defer scan.deinit(allocator);
    _ = try scan.add(allocator, 1, &.{"fog on the creek"});
    _ = try scan.add(allocator, 2, &.{"fog today"});
    _ = try scan.add(allocator, 3, &.{"fog again"});
    for (0..extra) |index| _ = try scan.add(allocator, @intCast(10 + index), &.{"a plain day"});
    const ranked = try scan.rank(allocator);
    defer allocator.free(ranked);
    return scoreOf(ranked, 2) / scoreOf(ranked, 1);
}

test "BM25 weighs a word against the documents it scanned" {
    const a = std.testing.allocator;
    // "fog" is in every document of a small scan, so it tells them apart less
    // than it does in a scan that holds many documents without it.
    try std.testing.expect(try fogAgainstCreek(a, 7) > try fogAgainstCreek(a, 0));
}

test "BM25 never gives a word in every document a negative score" {
    const a = std.testing.allocator;
    var scan = Scan.init(Query.parse("fog"));
    defer scan.deinit(a);
    for (1..5) |key| _ = try scan.add(a, @intCast(key), &.{"fog fog fog"});
    const ranked = try scan.rank(a);
    defer a.free(ranked);
    for (ranked) |item| try std.testing.expect(item.score > 0);
}

test "BM25 counts the title and the body together" {
    const a = std.testing.allocator;
    var scan = Scan.init(Query.parse("lisbon"));
    defer scan.deinit(a);
    try std.testing.expect(try scan.add(a, 1, &.{ "Moving to Lisbon", "We found a flat." }));
    try std.testing.expect(!try scan.add(a, 2, &.{ "A quiet day", "Nothing happened." }));
    try std.testing.expect(try scan.add(a, 3, &.{ "Notes", "Lisbon in the rain." }));
    const ranked = try scan.rank(a);
    defer a.free(ranked);
    try std.testing.expectEqual(@as(usize, 2), ranked.len);
    try std.testing.expectEqual(@as(u32, 3), scan.documents);
}

test "BM25 breaks ties by key and finds nothing in an empty scan" {
    const a = std.testing.allocator;
    var scan = Scan.init(Query.parse("fog"));
    defer scan.deinit(a);
    _ = try scan.add(a, 9, &.{"fog today"});
    _ = try scan.add(a, 4, &.{"fog today"});
    const ranked = try scan.rank(a);
    defer a.free(ranked);
    try std.testing.expectEqual(@as(i64, 4), ranked[0].key);
    try std.testing.expectEqual(@as(i64, 9), ranked[1].key);

    var empty = Scan.init(Query.parse("the and"));
    defer empty.deinit(a);
    _ = try empty.add(a, 1, &.{"the and"});
    const none = try empty.rank(a);
    defer a.free(none);
    try std.testing.expectEqual(@as(usize, 0), none.len);
}

test "RRF scores each list by 1 over sixty plus the rank" {
    const a = std.testing.allocator;
    const first = [_]i64{ 10, 20, 30 };
    const second = [_]i64{ 20, 40 };
    const fused = try fuse(i64, a, &.{ &first, &second });
    defer a.free(fused);
    try std.testing.expectEqual(@as(usize, 4), fused.len);
    // Key 20 is second in one list and first in the other.
    try std.testing.expectEqual(@as(i64, 20), fused[0].key);
    try std.testing.expectApproxEqAbs(1.0 / 62.0 + 1.0 / 61.0, fused[0].score, 1e-12);
    try std.testing.expectEqual(@as(i64, 10), fused[1].key);
    try std.testing.expectApproxEqAbs(1.0 / 61.0, fused[1].score, 1e-12);
    // 30 is third in one list and 40 second in the other: 1/63 against 1/62.
    try std.testing.expectEqual(@as(i64, 40), fused[2].key);
    try std.testing.expectEqual(@as(i64, 30), fused[3].key);
}

test "RRF breaks ties in the order keys were first seen" {
    const a = std.testing.allocator;
    const first = [_]i64{ 5, 6 };
    const second = [_]i64{ 6, 5 };
    const fused = try fuse(i64, a, &.{ &first, &second });
    defer a.free(fused);
    try std.testing.expectEqual(@as(i64, 5), fused[0].key);
    try std.testing.expectEqual(@as(i64, 6), fused[1].key);
    try std.testing.expectEqual(fused[0].score, fused[1].score);
}

test "RRF takes any number of lists, and none" {
    const a = std.testing.allocator;
    const nothing = try fuse(i64, a, &.{});
    defer a.free(nothing);
    try std.testing.expectEqual(@as(usize, 0), nothing.len);

    const one = [_]i64{ 3, 1, 2 };
    const empty = [_]i64{};
    const only = try fuse(i64, a, &.{ &one, &empty });
    defer a.free(only);
    try std.testing.expectEqual(@as(i64, 3), only[0].key);
    try std.testing.expectEqual(@as(i64, 2), only[2].key);

    // Three lists agree on 7, so it leads two lists that disagree.
    const x = [_]i64{ 1, 7 };
    const y = [_]i64{ 2, 7 };
    const z = [_]i64{ 3, 7 };
    const three = try fuse(i64, a, &.{ &x, &y, &z });
    defer a.free(three);
    try std.testing.expectEqual(@as(i64, 7), three[0].key);
}

test "RRF counts a key once per list" {
    const a = std.testing.allocator;
    const repeated = [_]i64{ 1, 1, 1 };
    const other = [_]i64{ 2, 1 };
    const fused = try fuse(i64, a, &.{ &repeated, &other });
    defer a.free(fused);
    try std.testing.expectApproxEqAbs(1.0 / 61.0 + 1.0 / 62.0, fused[0].score, 1e-12);
}
