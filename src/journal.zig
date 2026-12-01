const std = @import("std");
const agent_instructions = @import("agent_instructions");
const native_sdk = @import("native_sdk");
const ollama = @import("ollama.zig");
const recall_mod = @import("recall.zig");
const search_mod = @import("search.zig");
const topics_mod = @import("topics.zig");
const vault_mod = @import("vault.zig");

pub const chunk_bytes: usize = 8 * 1024;
/// Bridge responses cap at 1 MiB. Read pages stay well under that even after
/// JSON escaping, so one page carries far more than the 8 KiB save chunks.
pub const read_chunk_bytes: usize = 128 * 1024;
/// `journal.save` accepts at most 1 MiB across all chunks.
pub const max_save_body_bytes: usize = 1024 * 1024;
/// Native query pages cap one encoded row at 256 KiB. Journal bodies can
/// exceed that once they are stored, so we never SELECT that column whole.
/// Chat events are one row each; a single event still has to fit a page,
/// so saves reject an event larger than chat_event_max_plaintext_bytes.
const stored_column_read_bytes: usize = 64 * 1024;
/// Base64 ciphertext grows a plaintext event by about a third. Capping the
/// plaintext at 128 KiB keeps the stored row well under the 256 KiB page
/// row cap whether or not encryption is on.
const chat_event_max_plaintext_bytes: usize = 128 * 1024;
/// `chat.get` splices raw event JSON, so a page can grow toward the 1 MiB
/// bridge cap. Stop well under that and keep paging by `seq`.
const chat_read_events_budget: usize = 512 * 1024;
const chat_search_hits_per_conversation: usize = 3;
const chat_title_recent_messages: usize = 4;
const chat_search_max_hits: usize = 25;
const memory_search_max_hits: usize = 25;
// Search cutoffs, one per kind of vector. A vector scoring below its kind's
// cutoff against the query does not count as a match. The values were
// measured with `nomic-embed-text` and its task prefixes on the dev seed
// (scripts/seed: 25 entries, 55 queries with known right entries, and the
// seeded chat messages), using a local Ollama and no eval runner. Each keeps
// about 95% of right matches and drops nearly every match for an unrelated
// query. Other entries still overlap the right ones, so a cutoff only removes
// the bulk of them; ranking does the rest. Another embedding model needs its
// own values.

/// An entry's summary vector. 0.50 kept 97% of right matches and dropped 99%
/// of matches for unrelated queries.
pub const min_summary_score: f32 = 0.50;
/// A passage of an entry (a chunk of at most `ollama.max_chunk_bytes`). 0.52
/// kept 99% of right matches and dropped 99% of matches for unrelated queries.
pub const min_chunk_score: f32 = 0.52;
/// A chat message. 0.52 kept every right match in a small sample and dropped
/// over half of the other messages.
pub const min_chat_score: f32 = 0.52;
/// A fact or an event. Their vectors carry no prefix, and neither do their
/// queries. Measured on single summary sentences, 0.52 kept 97% of right
/// matches and dropped two thirds of the others.
pub const min_memory_score: f32 = 0.52;
/// The recipe that made a summary vector. A summary stored with a lower
/// `embed_version` has the right text and a vector that does not fit queries
/// made now, so a search does not read it until it is embedded again. Raise
/// this when the way summaries are embedded changes.
pub const summary_embed_version: i64 = 1;
/// A date-only listing shows this much of a summary, or of the body when an
/// entry has no summary. Summaries run about 300 bytes.
const list_snippet_window: usize = 480;
/// A chat search shows at most this many messages from one chat, so a long
/// chat about one topic does not crowd out the rest.
const chat_hits_per_conversation: usize = 2;
/// Reading a chat around a message shows this many messages on each side.
const chat_window_side: usize = 2;
/// Reading a chat with no message shows this many messages from its end.
const chat_window_tail: usize = 2 * chat_window_side + 1;
/// Reading a chat cuts each message at this many bytes, so five long replies
/// still fit a small model's context.
const chat_window_message_bytes: usize = 4000;
/// Each Ollama call and each write for the message index covers at most this
/// many chat messages, which keeps a write under the store's statement limit.
pub const chat_index_batch_messages: usize = 32;
/// Dream indexes up to this many messages of one chat per run.
pub const chat_index_dream_messages: usize = 1024;

/// Joins each chat's index state for `chat_index_due_sql`.
const chat_index_state_join = "LEFT JOIN chat_index_state ON chat_index_state.conversation_id = chat_conversation.id";

/// A chat's message index is due when the chat has events, is not marked as
/// having no text, and the index has not caught up with its last transcript
/// save. Needs `chat_conversation` in scope and `chat_index_state_join`.
const chat_index_due_sql =
    \\(EXISTS (
    \\    SELECT 1 FROM chat_event
    \\    WHERE chat_event.conversation_id = chat_conversation.id
    \\  ) AND NOT EXISTS (
    \\    SELECT 1 FROM chat_index_skip
    \\    WHERE chat_index_skip.conversation_id = chat_conversation.id
    \\  ) AND (
    \\    chat_index_state.indexed_at IS NULL
    \\    OR chat_index_state.indexed_at < chat_conversation.updated_at
    \\  ))
;

/// `embeddings.pending` lists at most this many chats that are due for
/// indexing. The store refuses a result of more than 8,192 rows, which would
/// fail the whole call, entries included. Chats past the cap stay due, and a
/// later pass or Dream picks them up.
pub const pending_chat_limit: usize = 4096;
/// `embeddings.pending` lists at most this many entries, and this many
/// summaries, in one answer, for the same reason. The caller asks for the next
/// page with the last id it was given.
pub const pending_page_limit: usize = 4096;

/// One Dream lists at most this many sources at a time. The store refuses a
/// result of more than 8,192 rows, and every chat with no summary counts as
/// pending, so a long history can pass that. Dream lists again after each
/// batch, so a run still reaches all of them.
pub const dream_pending_limit: usize = 4096;

/// What `Store.searchEntries` is asked for.
pub const EntrySearch = struct {
    /// The words the query holds. An entry that holds one of them, other than
    /// a stop word, matches whatever its vectors score.
    text: []const u8 = "",
    /// The query as a vector, made with the model's query prefix. Null when it
    /// could not be made. The search then matches words only.
    vector: ?[]const f32 = null,
    /// Keeps the search to entries dated inside it.
    range: ?DateRange = null,
    limit: i64 = 5,
};

/// What `Store.searchChats` is asked for.
pub const ChatSearch = struct {
    /// The words the query holds, as in `EntrySearch`.
    text: []const u8 = "",
    /// The query as a vector, or null, as in `EntrySearch`.
    vector: ?[]const f32 = null,
    /// Keeps the search to messages saved inside it.
    range: ?InstantRange = null,
    /// A chat to leave out, such as the one being answered, or 0.
    exclude: i64 = 0,
    limit: i64 = 5,
};

/// The `app_setting` key that records the move of old facts and events into Your
/// notes. Its value is `done`, or, while a move that needs several writes is
/// half done, the id of the last note it wrote.
const notes_move_key = "memory.moved_to_notes";
const notes_move_done = "done";
/// A move writes this many notes in one exec, with its record. An exec takes at
/// most 64 statements.
const notes_per_move_exec: usize = 60;

/// What `Store.moveMemoriesIntoNotes` did: the notes it wrote, the lines it added
/// to them, and the old rows it deleted.
pub const NotesMove = struct {
    notes: usize = 0,
    lines: usize = 0,
    deleted: usize = 0,
};

/// How `Store.recall` found its query: the newest message needed no search of
/// sources, its query could not be embedded, or here is its vector.
pub const RecallSources = union(enum) {
    skipped,
    failed,
    vector: []const f32,
};

/// The most results one search of entries or chats shows.
const recall_search_cap: usize = 25;

fn jsonInteger(value: std.json.Value, key: []const u8) i64 {
    const item = value.object.get(key) orelse return 0;
    return switch (item) {
        .integer => |number| number,
        else => 0,
    };
}

/// The `score` of a search hit, which the searches write with four decimals.
fn jsonScore(value: std.json.Value) f32 {
    const item = value.object.get("score") orelse return 0;
    return switch (item) {
        .float => |number| @floatCast(number),
        .integer => |number| @floatFromInt(number),
        else => 0,
    };
}

/// A search by words reads this many entries from the store at a time. A page
/// holds titles and bodies, so the store may refuse it as too large, and the
/// search then halves the page.
const entry_words_page_rows: i64 = 128;
/// A search by meaning reads about this many bytes of vectors from the store
/// at a time. Each read of the store has a cost of its own, so fewer, larger
/// reads are faster. The store refuses one past 8 MB.
const vector_page_bytes: usize = 2 * 1024 * 1024;

/// How many vectors as long as the query's fill `vector_page_bytes`: 675 of
/// 768 numbers. Stored vectors longer than the query's can still make a page
/// too large, and the search then halves it.
fn vectorPageRows(dimensions: usize) i64 {
    const row_bytes = dimensions * @sizeOf(f32) + 64;
    return @intCast(std.math.clamp(vector_page_bytes / row_bytes, 16, 4096));
}
/// Words alone keep at most this many entries or chat messages: the top of the
/// BM25 ranking, as many as one search can show. A word that most of the
/// journal holds would otherwise keep nearly all of it. A vector that reaches
/// its cutoff keeps its entry or message whatever its place here.
const max_word_hits: usize = 25;
/// A search by words shows this much of an entry around its first match.
const word_snippet_window: usize = 240;

/// Whether chat `chat_conversation` may have had an event with no saved_at
/// saved inside `[from, to)`. Those events are from before saved_at existed,
/// so all that is known is that each was saved between the chat's `created_at`
/// and `unstamped_until`. A chat with no `unstamped_until` falls back to its
/// `updated_at`. `from` and `to` name SQL parameters.
fn chatUnstampedSpanSql(comptime from: []const u8, comptime to: []const u8) []const u8 {
    return std.fmt.comptimePrint(
        "(chat_conversation.created_at < {s} AND COALESCE(chat_conversation.unstamped_until, chat_conversation.updated_at) >= {s})",
        .{ to, from },
    );
}

/// Whether the chat has events with no saved_at that could have been saved
/// inside `[from, to)`.
fn chatUnstampedActiveSql(comptime from: []const u8, comptime to: []const u8) []const u8 {
    return std.fmt.comptimePrint(
        \\({s} AND EXISTS (
        \\    SELECT 1 FROM chat_event
        \\    WHERE chat_event.conversation_id = chat_conversation.id
        \\      AND chat_event.saved_at IS NULL
        \\  ))
    ,
        .{comptime chatUnstampedSpanSql(from, to)},
    );
}

/// Whether the chat in `chat_conversation` was active inside `[from, to)`:
/// an event saved inside it, or an event with no saved_at that could have
/// been (see `chatUnstampedSpanSql`).
fn chatActiveInRangeSql(comptime from: []const u8, comptime to: []const u8) []const u8 {
    return std.fmt.comptimePrint(
        \\(EXISTS (
        \\    SELECT 1 FROM chat_event
        \\    WHERE chat_event.conversation_id = chat_conversation.id
        \\      AND chat_event.saved_at >= {s} AND chat_event.saved_at < {s}
        \\  ) OR {s})
    ,
        .{ from, to, comptime chatUnstampedActiveSql(from, to) },
    );
}

/// One page of chats for `listChatsInRange`, after the last id read. Each
/// answers with the first and last event saved inside the range, and, when
/// events with no saved_at could have been saved inside it, the span they
/// stand in for. Parameters: ?1 and ?2 the range, ?3 a chat to leave out,
/// ?4 the last chat id read.
const chat_list_page_sql = std.fmt.comptimePrint(
    \\SELECT chat_conversation.id AS conversation_id,
    \\       (SELECT MIN(saved_at) FROM chat_event
    \\        WHERE chat_event.conversation_id = chat_conversation.id
    \\          AND saved_at >= ?1 AND saved_at < ?2) AS first_at,
    \\       (SELECT MAX(saved_at) FROM chat_event
    \\        WHERE chat_event.conversation_id = chat_conversation.id
    \\          AND saved_at >= ?1 AND saved_at < ?2) AS last_at,
    \\       CASE WHEN {[unstamped]s} THEN chat_conversation.created_at END AS legacy_first,
    \\       CASE WHEN {[unstamped]s}
    \\            THEN COALESCE(chat_conversation.unstamped_until, chat_conversation.updated_at) END AS legacy_last
    \\FROM chat_conversation
    \\WHERE chat_conversation.id > ?4
    \\  AND chat_conversation.id != ?3
    \\  AND {[active]s}
    \\ORDER BY chat_conversation.id
    \\LIMIT 256;
,
    .{ .unstamped = chatUnstampedActiveSql("?1", "?2"), .active = chatActiveInRangeSql("?1", "?2") },
);

/// One page of indexed chat messages for `searchChats`, after the last one
/// read, that were saved inside a range. Parameters: ?1 chat to
/// leave out, ?2 and ?3 the last chat id and message read, ?4 and ?5 the
/// range, ?6 the page size.
const chat_search_page_sql =
    \\SELECT chat_embedding.conversation_id, chat_embedding.chunk_index AS seq,
    \\       chat_embedding.embedding, chat_embedding.chunk_text, chat_event.saved_at,
    \\       chat_conversation.created_at, chat_conversation.updated_at
    \\FROM chat_embedding
    \\INNER JOIN chat_conversation ON chat_conversation.id = chat_embedding.conversation_id
    \\LEFT JOIN chat_event
    \\  ON chat_event.conversation_id = chat_embedding.conversation_id
    \\ AND chat_event.seq = chat_embedding.chunk_index
    \\WHERE chat_embedding.conversation_id != ?1
    \\  AND (chat_embedding.conversation_id > ?2
    \\    OR (chat_embedding.conversation_id = ?2 AND chat_embedding.chunk_index > ?3))
    \\  AND (
    \\    (chat_event.saved_at IS NOT NULL AND chat_event.saved_at >= ?4 AND chat_event.saved_at < ?5)
    \\    OR (chat_event.saved_at IS NULL AND
++ chatUnstampedSpanSql("?4", "?5") ++
    \\)
    \\  )
    \\ORDER BY chat_embedding.conversation_id, chat_embedding.chunk_index
    \\LIMIT ?6;
;

/// A half-open span of time, `[from, to)`, each as the ISO UTC timestamp
/// SQLite writes: `YYYY-MM-DDTHH:MM:SS.sssZ`. Chat searches use it because
/// a chat's events carry times, while entries carry only a day. The caller
/// turns the user's local days into these instants.
pub const InstantRange = struct {
    from: [24]u8,
    to: [24]u8,

    /// Stands in for a chat search that has no time range.
    const unbounded: InstantRange = .{
        .from = "0000-00-00T00:00:00.000Z".*,
        .to = "9999-99-99T99:99:99.999Z".*,
    };

    /// Null unless both are real instants and `from` is before `to`.
    pub fn parse(from: []const u8, to: []const u8) ?InstantRange {
        if (!isIsoInstant(from) or !isIsoInstant(to)) return null;
        if (std.mem.order(u8, from, to) != .lt) return null;
        var range: InstantRange = undefined;
        @memcpy(&range.from, from);
        @memcpy(&range.to, to);
        return range;
    }
};

pub const InstantRangeField = union(enum) { absent, invalid, range: InstantRange };

/// Reads the optional `from` and `to` fields of a chat search body, the way
/// `jsonDateRange` does for days.
pub fn jsonInstantRange(payload: []const u8) InstantRangeField {
    if (jsonRaw(payload, "from") == null and jsonRaw(payload, "to") == null) return .absent;
    var buf: [96]u8 = undefined;
    var used: usize = 0;
    const from = jsonString(payload, "from", &buf, &used) orelse return .invalid;
    const to = jsonString(payload, "to", &buf, &used) orelse return .invalid;
    return if (InstantRange.parse(from, to)) |range| .{ .range = range } else .invalid;
}

/// `YYYY-MM-DDTHH:MM:SS.sssZ` on a real day, the shape both SQLite's
/// `strftime('%Y-%m-%dT%H:%M:%fZ')` and JavaScript's `toISOString` write.
fn isIsoInstant(value: []const u8) bool {
    if (value.len != 24) return false;
    if (!isRealDate(value[0..10])) return false;
    if (value[10] != 'T' or value[13] != ':' or value[16] != ':' or value[19] != '.' or value[23] != 'Z') return false;
    for ([_]usize{ 11, 12, 14, 15, 17, 18, 20, 21, 22 }) |index| {
        if (value[index] < '0' or value[index] > '9') return false;
    }
    const hour = std.fmt.parseInt(u8, value[11..13], 10) catch return false;
    const minute = std.fmt.parseInt(u8, value[14..16], 10) catch return false;
    const second = std.fmt.parseInt(u8, value[17..19], 10) catch return false;
    return hour < 24 and minute < 60 and second < 60;
}

const Tm = extern struct {
    tm_sec: c_int,
    tm_min: c_int,
    tm_hour: c_int,
    tm_mday: c_int,
    tm_mon: c_int,
    tm_year: c_int,
    tm_wday: c_int,
    tm_yday: c_int,
    tm_isdst: c_int,
    tm_gmtoff: c_long,
    tm_zone: ?[*:0]const u8,
};

extern "c" fn localtime_r(timer: *const std.c.time_t, result: *Tm) ?*Tm;

/// The day, as `YYYY-MM-DD`, that an ISO instant falls on by this Mac's clock,
/// so a chat started at 11 pm in a time zone behind UTC reads as that evening
/// and not the next day. An instant that is not in the shape SQLite writes
/// falls back to its first ten characters, which is its UTC day.
pub fn localDayOfInstant(instant: []const u8, buf: *[10]u8) []const u8 {
    if (isIsoInstant(instant)) {
        const secs = epochSecondsOfInstant(instant);
        if (secs >= 0) {
            var timer: std.c.time_t = @intCast(secs);
            var tm: Tm = undefined;
            if (localtime_r(&timer, &tm) != null) return dayAtOffset(secs, tm.tm_gmtoff, buf);
        }
    }
    const len = @min(instant.len, buf.len);
    @memcpy(buf[0..len], instant[0..len]);
    return buf[0..len];
}

/// The day, as `YYYY-MM-DD`, of `epoch_secs` in a zone `offset_secs` ahead of
/// UTC.
fn dayAtOffset(epoch_secs: i64, offset_secs: i64, buf: *[10]u8) []const u8 {
    const local: u64 = @intCast(@max(epoch_secs + offset_secs, 0));
    const year_day = (std.time.epoch.EpochSeconds{ .secs = local }).getEpochDay().calculateYearDay();
    const month_day = year_day.calculateMonthDay();
    return std.fmt.bufPrint(buf, "{d:0>4}-{d:0>2}-{d:0>2}", .{
        year_day.year,
        month_day.month.numeric(),
        month_day.day_index + 1,
    }) catch buf[0..0];
}

/// Seconds since 1970 for an instant `isIsoInstant` accepted.
fn epochSecondsOfInstant(instant: []const u8) i64 {
    const year = std.fmt.parseInt(i64, instant[0..4], 10) catch 1970;
    const month = std.fmt.parseInt(i64, instant[5..7], 10) catch 1;
    const day = std.fmt.parseInt(i64, instant[8..10], 10) catch 1;
    const hour = std.fmt.parseInt(i64, instant[11..13], 10) catch 0;
    const minute = std.fmt.parseInt(i64, instant[14..16], 10) catch 0;
    const second = std.fmt.parseInt(i64, instant[17..19], 10) catch 0;
    return daysFromCivil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second;
}

/// Days from 1970-01-01 to a date in the proleptic Gregorian calendar.
fn daysFromCivil(year: i64, month: i64, day: i64) i64 {
    const shifted = if (month <= 2) year - 1 else year;
    const era = @divFloor(shifted, 400);
    const year_of_era = shifted - era * 400;
    const month_from_march = @mod(month + 9, 12);
    const day_of_year = @divFloor(153 * month_from_march + 2, 5) + day - 1;
    const day_of_era = year_of_era * 365 + @divFloor(year_of_era, 4) - @divFloor(year_of_era, 100) + day_of_year;
    return era * 146_097 + day_of_era - 719_468;
}

/// One User or Sage message that has no index row yet.
pub const ChatIndexMessage = struct {
    seq: i64,
    text: []u8,
};

/// The next messages of one chat to index, from `Store.chatMessagesToIndex`.
pub const ChatIndexBatch = struct {
    messages: []ChatIndexMessage = &.{},
    /// The chat's `updated_at` when the batch was read. The write checks it,
    /// so a save in between drops the batch instead of indexing old text.
    updated_at: []u8 = &.{},
    /// The chat's `event_format` when the batch was read. A conversion
    /// renumbers events without a new `updated_at`, and a chat converts only
    /// once, so the write checks this too.
    event_format: i64 = 27,
    /// True when no message without a row comes after this batch.
    last: bool = true,

    /// The message texts in order, for an embed call. Each borrows the
    /// batch, so the caller frees only the outer slice.
    pub fn texts(self: ChatIndexBatch, allocator: std.mem.Allocator) ![][]const u8 {
        const out = try allocator.alloc([]const u8, self.messages.len);
        for (self.messages, out) |message, *text| text.* = message.text;
        return out;
    }

    pub fn deinit(self: *ChatIndexBatch, allocator: std.mem.Allocator) void {
        for (self.messages) |message| allocator.free(message.text);
        allocator.free(self.messages);
        allocator.free(self.updated_at);
        self.* = .{};
    }
};

/// An inclusive span of calendar days, each as `YYYY-MM-DD`.
pub const DateRange = struct {
    from: [10]u8,
    to: [10]u8,

    /// Stands in for a search that has no date range.
    const unbounded: DateRange = .{ .from = "0000-00-00".*, .to = "9999-99-99".* };

    /// Null unless both are dates on the calendar and `from` is not after `to`.
    pub fn parse(from: []const u8, to: []const u8) ?DateRange {
        if (!isRealDate(from) or !isRealDate(to)) return null;
        if (std.mem.order(u8, from, to) == .gt) return null;
        var range: DateRange = undefined;
        @memcpy(&range.from, from);
        @memcpy(&range.to, to);
        return range;
    }
};

pub const RangeField = union(enum) { absent, invalid, range: DateRange };

/// Reads the optional `from` and `to` fields of a search body. Neither is
/// `.absent`. One without the other, or a value that is not a date, is
/// `.invalid`.
pub fn jsonDateRange(payload: []const u8) RangeField {
    if (jsonRaw(payload, "from") == null and jsonRaw(payload, "to") == null) return .absent;
    var buf: [64]u8 = undefined;
    var used: usize = 0;
    const from = jsonString(payload, "from", &buf, &used) orelse return .invalid;
    const to = jsonString(payload, "to", &buf, &used) orelse return .invalid;
    return if (DateRange.parse(from, to)) |range| .{ .range = range } else .invalid;
}

/// `YYYY-MM-DD` that names a day that exists, so `2026-02-30` is not one.
fn isRealDate(value: []const u8) bool {
    if (value.len != 10) return false;
    // parseInt would take a sign or an underscore, so the digits are checked here.
    for (value, 0..) |ch, index| {
        if (index == 4 or index == 7) {
            if (ch != '-') return false;
        } else if (ch < '0' or ch > '9') {
            return false;
        }
    }
    const year = std.fmt.parseInt(std.time.epoch.Year, value[0..4], 10) catch return false;
    const month = std.fmt.parseInt(u4, value[5..7], 10) catch return false;
    if (month < 1 or month > 12) return false;
    const day = std.fmt.parseInt(u5, value[8..10], 10) catch return false;
    return day >= 1 and day <= std.time.epoch.getDaysInMonth(year, @enumFromInt(month));
}

/// Whether the payload has `field` at all, whatever its value.
pub fn jsonHas(payload: []const u8, field: []const u8) bool {
    return jsonRaw(payload, field) != null;
}

const chat_event_insert_sql = "INSERT INTO chat_event (conversation_id, seq, event, saved_at) VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ','now'));";
/// A converted event waits in `chat_event_convert` until the whole chat is
/// written, and keeps the time eve recorded it, or none.
const chat_event_stage_sql = "INSERT INTO chat_event_convert (conversation_id, seq, event, saved_at) VALUES (?1, ?2, ?3, ?4);";
/// Event format of chats saved before eve 1.0, which Chat converts once.
const legacy_event_format: i64 = 26;
const chat_event_insert_bytes: usize = 4 * 1024 * 1024;

pub const migrations = [_]native_sdk.relational_store.Migration{
    .{ .version = 1, .name = "journal", .sql = @embedFile("schema/0001_journal.sql") },
    .{ .version = 2, .name = "body_format", .sql = @embedFile("schema/0002_body_format.sql") },
    .{ .version = 3, .name = "embeddings", .sql = @embedFile("schema/0003_embeddings.sql") },
    .{ .version = 4, .name = "updated_at", .sql = @embedFile("schema/0004_updated_at.sql") },
    .{ .version = 5, .name = "lock", .sql = @embedFile("schema/0005_lock.sql") },
    .{ .version = 6, .name = "chat", .sql = @embedFile("schema/0006_chat.sql") },
    .{ .version = 7, .name = "chat_events", .sql = @embedFile("schema/0007_chat_events.sql") },
    .{ .version = 8, .name = "summaries", .sql = @embedFile("schema/0008_summaries.sql") },
    .{ .version = 9, .name = "chat_model_prefs", .sql = @embedFile("schema/0009_chat_model_prefs.sql") },
    .{ .version = 10, .name = "chat_context_length", .sql = @embedFile("schema/0010_chat_context_length.sql") },
    .{ .version = 11, .name = "chat_context_length_default", .sql = @embedFile("schema/0011_chat_context_length_default.sql") },
    .{ .version = 12, .name = "dream", .sql = @embedFile("schema/0012_dream.sql") },
    .{ .version = 13, .name = "memory_edits", .sql = @embedFile("schema/0013_memory_edits.sql") },
    .{ .version = 14, .name = "agent_instructions", .sql = @embedFile("schema/0014_agent_instructions.sql") },
    .{ .version = 15, .name = "chat_title_locked", .sql = @embedFile("schema/0015_chat_title_locked.sql") },
    .{ .version = 16, .name = "chat_index_skip", .sql = @embedFile("schema/0016_chat_index_skip.sql") },
    .{ .version = 17, .name = "remove_sample_entries", .sql = @embedFile("schema/0017_remove_sample_entries.sql") },
    .{ .version = 18, .name = "clear_eve_sessions", .sql = @embedFile("schema/0018_clear_eve_sessions.sql") },
    .{ .version = 19, .name = "chat_message_index", .sql = @embedFile("schema/0019_chat_message_index.sql") },
    .{ .version = 20, .name = "chat_time_bounds", .sql = @embedFile("schema/0020_chat_time_bounds.sql") },
    .{ .version = 21, .name = "chat_id_counter", .sql = @embedFile("schema/0021_chat_id_counter.sql") },
    .{ .version = 22, .name = "chat_index_no_role", .sql = @embedFile("schema/0022_chat_index_no_role.sql") },
    .{ .version = 23, .name = "entry_id_counter", .sql = @embedFile("schema/0023_entry_id_counter.sql") },
    .{ .version = 24, .name = "eve_v27_events", .sql = @embedFile("schema/0024_eve_v27_events.sql") },
    .{ .version = 25, .name = "chat_event_convert", .sql = @embedFile("schema/0025_chat_event_convert.sql") },
    .{ .version = 26, .name = "chat_session_end", .sql = @embedFile("schema/0026_chat_session_end.sql") },
    .{ .version = 27, .name = "embed_prefixes", .sql = @embedFile("schema/0027_embed_prefixes.sql") },
    .{ .version = 28, .name = "topics", .sql = @embedFile("schema/0028_topics.sql") },
    .{ .version = 29, .name = "topic_lines", .sql = @embedFile("schema/0029_topic_lines.sql") },
};

/// Shipped Chat system prompt. Settings shows this read-only. The build
/// generates this module from Eve's source so both use the same text.
pub const builtin_agent_instructions: []const u8 = agent_instructions.text;
pub const agent_user_instruction_key: []const u8 = "user";
pub const agent_user_instruction_max_bytes: usize = 8 * 1024;

pub const profile_recall_limit: i64 = 50;
pub const user_memory_source: []const u8 = "user";

pub const MemoryKind = enum {
    event,
    fact,
    profile,

    pub fn parse(name: []const u8) ?MemoryKind {
        if (std.mem.eql(u8, name, "event")) return .event;
        if (std.mem.eql(u8, name, "fact")) return .fact;
        if (std.mem.eql(u8, name, "profile")) return .profile;
        return null;
    }
};

pub const MemorySaveInput = struct {
    embedding: ?[]const f32 = null,
    event: []const u8 = "",
    fact: []const u8 = "",
    id: ?i64 = null,
    kind: MemoryKind,
    model_name: []const u8,
    occurred_at: []const u8 = "",
    subject: []const u8 = "",
};

pub const DreamSource = enum {
    entry,
    conversation,

    pub fn sqlName(self: DreamSource) []const u8 {
        return switch (self) {
            .entry => "entry",
            .conversation => "conversation",
        };
    }

    pub fn parse(name: []const u8) ?DreamSource {
        if (std.mem.eql(u8, name, "entry")) return .entry;
        if (std.mem.eql(u8, name, "conversation")) return .conversation;
        return null;
    }
};

pub const DreamItem = struct {
    source: DreamSource,
    id: i64,
    /// True when the source changed since Dream last read it: no Dream has, or it
    /// was saved after. A chat then gets a new title, and in a memory build its
    /// names and About you lines are due. The name is from when Dream also
    /// extracted facts and events from a changed source, which it no longer does.
    needs_memory_extraction: bool,
    /// A memory build only. True when the source's names are due: it is
    /// pending for extraction, which an edit causes, or an earlier names step
    /// read it, and `topics.names_version` has moved since. A source with this
    /// and not `needs_memory_extraction` gets the names step alone.
    needs_names: bool = false,
    /// A memory build only. True when the source's About you lines are due, as
    /// `needs_names` says for names: its text changed, or no Dream has read it
    /// with the current `topics.about_version`.
    needs_about: bool = false,
};

pub const ConversationText = struct {
    /// The local day the chat was created, as `YYYY-MM-DD`.
    date: []u8,
    /// The local day of the newest User message, as `YYYY-MM-DD`. A chat whose
    /// User messages carry no time, as those saved before `saved_at` do, uses
    /// the day it was created.
    mentioned_on: []u8,
    /// The User and Sage messages, each labeled.
    text: []u8,
    /// Only the User messages, labeled the same way. Memory extraction reads
    /// this, so a fact Sage repeated from memory is not saved again with the
    /// chat as its source.
    user_text: []u8,
    /// The local day of each User message, as spans of `user_text`: each ends where
    /// its message does. A message with no time takes `mentioned_on`. Caller frees
    /// the slice via the store allocator.
    user_days: []topics_mod.DaySpan = &.{},
    recent: []u8,
    title_locked: bool = false,
};

pub const MemoryFact = struct {
    fact: []const u8,
    id: i64,
    score: f32 = 0,
    subject: []const u8 = "",
};

pub const MemoryEvent = struct {
    event: []const u8,
    id: i64,
    occurred_at: []const u8,
    score: f32,
};

pub const NewFact = struct {
    embedding: ?[]const f32 = null,
    fact: []const u8,
    kind: []const u8,
    subject: []const u8,
};

pub const NewEvent = struct {
    embedding: []const f32,
    event: []const u8,
    occurred_at: []const u8,
};

pub const ChatDeleteResult = struct {
    json: []const u8,
    session_id: ?[]const u8,
};

pub const ChatExportMeta = struct {
    context_length: ?i64 = null,
    created_at: []u8 = &.{},
    eve_session_id: ?[]u8 = null,
    id: i64 = 0,
    model: []u8 = &.{},
    stream_index: i64 = 0,
    thinking: ?bool = null,
    title: []u8 = &.{},
    updated_at: []u8 = &.{},
};

pub const ChatExportEventPage = struct {
    events: [][]u8,
    next_seq: i64,
    done: bool,

    pub fn deinit(self: *ChatExportEventPage, allocator: std.mem.Allocator) void {
        for (self.events) |event| allocator.free(event);
        allocator.free(self.events);
    }
};

pub const Store = struct {
    allocator: std.mem.Allocator,
    db: native_sdk.RelationalStore,
    /// Set after init, once the vault exists (it borrows this store's
    /// database). Null means encryption is off; every read and write falls
    /// back to plaintext.
    vault: ?*vault_mod.Vault = null,
    save_active: bool = false,
    save_new: bool = false,
    save_id: i64 = 0,
    save_generation: u64 = 0,
    journal_write_generation: u64 = 0,
    save_body: std.ArrayList(u8) = .empty,
    chat_save_active: bool = false,
    chat_save_new: bool = false,
    chat_save_convert: bool = false,
    chat_save_has_session: bool = false,
    chat_save_id: i64 = 0,
    chat_save_stream_index: i64 = 0,
    chat_save_title: std.ArrayList(u8) = .empty,
    chat_save_session: std.ArrayList(u8) = .empty,
    chat_save_model: std.ArrayList(u8) = .empty,
    chat_save_thinking: ?bool = null,
    chat_save_context_length: ?i64 = null,
    chat_save_events: std.ArrayList(u8) = .empty,
    chat_save_base_seq: i64 = 0,
    chat_save_generation: u64 = 0,
    chat_write_generation: u64 = 0,
    /// Counts chat conversions. A conversion rewrites a chat's events without
    /// moving its `updated_at`, so an index batch read before it checks this.
    /// Tests set this so `scrubStorage` can return Busy after a successful
    /// rewrite, covering the enable path that leaves `enc.scrub_pending` set.
    fail_next_scrub: bool = false,
    /// Bumped before data wipes so background jobs cannot write onto rows
    /// that the wipe deletes.
    data_generation: u64 = 0,
    /// The decrypted names and other names of every topic, for matching what
    /// Dream finds to a topic. Built when a source's names are written and
    /// dropped when a topic changes, when Sage locks, and when data is deleted,
    /// since it holds plain text. Only the loop thread touches it.
    topic_names: ?topics_mod.NameCache = null,

    pub fn init(allocator: std.mem.Allocator, db: native_sdk.RelationalStore) Store {
        return .{ .allocator = allocator, .db = db };
    }

    pub fn deinit(self: *Store) void {
        self.clearTopicNames();
        self.clearSaveBody();
        self.save_body.deinit(self.allocator);
        self.chat_save_title.deinit(self.allocator);
        self.chat_save_session.deinit(self.allocator);
        self.chat_save_model.deinit(self.allocator);
        self.chat_save_events.deinit(self.allocator);
        self.db.deinit();
    }

    fn clearSaveBody(self: *Store) void {
        std.crypto.secureZero(u8, self.save_body.items);
        self.save_body.items.len = 0;
    }

    fn clearSensitiveBuffer(buffer: *std.ArrayList(u8)) void {
        std.crypto.secureZero(u8, buffer.items);
        buffer.clearRetainingCapacity();
    }

    fn resetPendingJournalSave(self: *Store) void {
        self.save_active = false;
        self.save_new = false;
        self.save_id = 0;
        self.save_generation = 0;
        self.clearSaveBody();
    }

    fn resetPendingChatSave(self: *Store) void {
        self.chat_save_active = false;
        self.chat_save_new = false;
        self.chat_save_has_session = false;
        self.chat_save_id = 0;
        self.chat_save_stream_index = 0;
        self.chat_save_base_seq = 0;
        self.chat_save_generation = 0;
        self.chat_save_thinking = null;
        self.chat_save_context_length = null;
        clearSensitiveBuffer(&self.chat_save_title);
        clearSensitiveBuffer(&self.chat_save_session);
        clearSensitiveBuffer(&self.chat_save_model);
        clearSensitiveBuffer(&self.chat_save_events);
    }

    /// Forget the decrypted topic names. The next match reads them again.
    pub fn clearTopicNames(self: *Store) void {
        if (self.topic_names) |*cache| cache.deinit();
        self.topic_names = null;
    }

    fn beginDataWipe(self: *Store, cancel_journal_save: bool, cancel_chat_save: bool) void {
        self.clearTopicNames();
        self.data_generation += 1;
        if (cancel_journal_save) {
            self.journal_write_generation += 1;
            self.resetPendingJournalSave();
        }
        if (cancel_chat_save) {
            self.chat_write_generation += 1;
            self.resetPendingChatSave();
        }
    }

    fn encryptionOn(self: *const Store) bool {
        return if (self.vault) |v| v.enabled else false;
    }

    fn encryptForStorage(self: *Store, aad: []const u8, plaintext: []const u8) ![]u8 {
        if (self.vault) |v| return v.encryptField(self.allocator, aad, plaintext);
        return self.allocator.dupe(u8, plaintext);
    }

    fn decryptFromStorage(self: *Store, aad: []const u8, stored: []const u8) ![]u8 {
        if (self.vault) |v| return v.decryptField(self.allocator, aad, stored);
        return self.allocator.dupe(u8, stored);
    }

    fn decryptEventSourceTitle(self: *Store, source_type: []const u8, stored: []const u8) ![]u8 {
        if (stored.len == 0) return self.allocator.dupe(u8, "");
        if (std.mem.eql(u8, source_type, "entry")) {
            return self.decryptFromStorage(vault_mod.aad_entry_title, stored);
        }
        if (std.mem.eql(u8, source_type, "conversation")) {
            return self.decryptFromStorage(vault_mod.aad_chat_title, stored);
        }
        return self.allocator.dupe(u8, "");
    }

    pub fn list(self: *Store, output: []u8) ![]const u8 {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date, title, word_count, body_format, updated_at FROM journal_entry ORDER BY entry_date DESC, id DESC;",
            &.{},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"entries\":[");
        for (rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            if (self.encryptionOn()) {
                const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
                defer self.allocator.free(title);
                var opened = row;
                opened.title = title;
                try writeEntryMeta(&writer, opened, null);
            } else {
                try writeEntryMeta(&writer, row, null);
            }
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    /// What needs embedding, as one page of each list:
    ///
    /// - `ids`: entries with no embeddings, or whose newest embedding is older
    ///   than the last save
    /// - `summaryIds`: entries whose summary vector was made by an older recipe
    ///   (`summary_embed_version`). Their text stays, and only the vector is
    ///   made again.
    /// - `chatIds`: chats whose message index is due, the first
    ///   `pending_chat_limit` by id
    ///
    /// The payload may carry `entryAfter` and `summaryAfter`, the last id of
    /// the page before. Each list holds at most `pending_page_limit` ids, so
    /// the answer never reaches the store's row limit, and `moreEntries` or
    /// `moreSummaries` says another page follows.
    pub fn listPendingEmbeddings(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const entry_after = jsonI64(payload, "entryAfter") orelse 0;
        const summary_after = jsonI64(payload, "summaryAfter") orelse 0;
        // One more than a page, to tell a full last page from a page with more behind it.
        const probe: i64 = @intCast(pending_page_limit + 1);

        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            \\SELECT journal_entry.id
            \\FROM journal_entry
            \\LEFT JOIN (
            \\  SELECT entry_id, MAX(embedded_at) AS embedded_at
            \\  FROM entry_embedding
            \\  GROUP BY entry_id
            \\) emb ON emb.entry_id = journal_entry.id
            \\WHERE journal_entry.id > ?1
            \\  AND (emb.embedded_at IS NULL OR emb.embedded_at < journal_entry.updated_at)
            \\ORDER BY journal_entry.id
            \\LIMIT ?2;
        ,
            &.{ .{ .integer = entry_after }, .{ .integer = probe } },
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var summary_rows = QueryRows.init(self.allocator);
        defer summary_rows.deinit();
        const summary_outcome = self.db.query(
            \\SELECT entry_id AS id
            \\FROM entry_summary
            \\WHERE entry_id > ?1 AND embed_version < ?2
            \\ORDER BY entry_id
            \\LIMIT ?3;
        ,
            &.{ .{ .integer = summary_after }, .{ .integer = summary_embed_version }, .{ .integer = probe } },
            &summary_rows,
            QueryRows.collect,
        );
        if (summary_outcome != .ok) return error.SqliteQueryFailed;
        if (summary_rows.failed) return error.SqlitePageFailed;

        var chat_rows = QueryRows.init(self.allocator);
        defer chat_rows.deinit();
        const chat_outcome = self.db.query(
            "SELECT chat_conversation.id FROM chat_conversation " ++
                chat_index_state_join ++
                " WHERE " ++ chat_index_due_sql ++
                std.fmt.comptimePrint(" ORDER BY chat_conversation.id LIMIT {d};", .{pending_chat_limit}),
            &.{},
            &chat_rows,
            QueryRows.collect,
        );
        if (chat_outcome != .ok) return error.SqliteQueryFailed;
        if (chat_rows.failed) return error.SqlitePageFailed;

        const more_entries = rows.rows.items.len > pending_page_limit;
        const more_summaries = summary_rows.rows.items.len > pending_page_limit;
        const entry_ids = rows.rows.items[0..@min(rows.rows.items.len, pending_page_limit)];
        const summary_ids = summary_rows.rows.items[0..@min(summary_rows.rows.items.len, pending_page_limit)];

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ids\":[");
        for (entry_ids, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.print("{d}", .{row.id});
        }
        try writer.writeAll("],\"chatIds\":[");
        for (chat_rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.print("{d}", .{row.id});
        }
        try writer.writeAll("],\"summaryIds\":[");
        for (summary_ids, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.print("{d}", .{row.id});
        }
        try writer.print("],\"moreEntries\":{},\"moreSummaries\":{}}}", .{ more_entries, more_summaries });
        return writer.buffered();
    }

    /// Entries with no summary, or whose summary is older than the last save.
    pub fn listPendingSummaries(self: *Store, output: []u8) ![]const u8 {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            \\SELECT journal_entry.id
            \\FROM journal_entry
            \\LEFT JOIN entry_summary ON entry_summary.entry_id = journal_entry.id
            \\WHERE entry_summary.summarized_at IS NULL
            \\   OR entry_summary.summarized_at < journal_entry.updated_at
            \\ORDER BY journal_entry.id;
        ,
            &.{},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ids\":[");
        for (rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.print("{d}", .{row.id});
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    /// Conversations with no summary, or whose summary is older than the last
    /// transcript save.
    pub fn listPendingChatSummaries(self: *Store, output: []u8) ![]const u8 {
        return self.listPendingIds(
            \\SELECT chat_conversation.id
            \\FROM chat_conversation
            \\LEFT JOIN chat_summary ON chat_summary.conversation_id = chat_conversation.id
            \\WHERE chat_summary.summarized_at IS NULL
            \\   OR chat_summary.summarized_at < chat_conversation.updated_at
            \\ORDER BY chat_conversation.id;
        , output);
    }

    /// The first `dream_pending_limit` sources with pending Dream work or
    /// stale indexes: entries by id, then chats by id. `needs_memory_extraction`
    /// distinguishes changed sources from index-only repairs so wiping indexes
    /// does not rerun memory extraction. `memory` is true in a memory build,
    /// where a source the names step has not read, or read before the latest
    /// `topics.names_version`, is pending too and has `needs_names` without
    /// `needs_memory_extraction`. With it false nothing about names is pending.
    /// Caller frees the slice via the store allocator.
    pub fn listPendingDream(self: *Store, memory: bool) ![]DreamItem {
        return self.listPendingDreamAfter(null, memory);
    }

    /// The next `dream_pending_limit` pending sources in that order after
    /// `after`, which is the last one of the batch before. A source that was
    /// listed and could not be dreamed stays pending but is not listed again
    /// by the run that listed it.
    pub fn listPendingDreamAfter(self: *Store, after: ?DreamItem, memory: bool) ![]DreamItem {
        var rows = DreamPendingRows.init(self.allocator);
        defer rows.deinit();
        const after_rank: i64 = if (after) |item| dreamSourceRank(item.source) else -1;
        const after_id: i64 = if (after) |item| item.id else 0;
        const outcome = self.db.query(
            dream_pending_batch_sql,
            &.{ .{ .integer = @intFromBool(memory) }, .{ .integer = after_rank }, .{ .integer = after_id } },
            &rows,
            DreamPendingRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        return rows.toOwnedSlice();
    }

    /// How many sources `listPendingDream` would return, without building the list,
    /// and how many mentions `listPendingLines` would return after them.
    pub fn countPendingDream(self: *Store, memory: bool) !usize {
        var counts = CountRows{};
        const outcome = self.db.query(
            "SELECT COUNT(*) AS n FROM (" ++ dream_pending_select ++ ");",
            &.{.{ .integer = @intFromBool(memory) }},
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok or counts.failed or !counts.found) return error.SqliteQueryFailed;
        // The mentions whose lines are due count too, so the sidebar dot and the
        // progress match a run, which does that work after the sources.
        const lines = try self.countPendingLines(memory);
        return @as(usize, @intCast(counts.value)) + lines;
    }

    pub fn entryEmbeddingsStale(self: *Store, id: i64) !bool {
        return self.idMatches(
            \\SELECT journal_entry.id AS n
            \\FROM journal_entry
            \\LEFT JOIN (
            \\  SELECT entry_id, MAX(embedded_at) AS embedded_at
            \\  FROM entry_embedding
            \\  GROUP BY entry_id
            \\) emb ON emb.entry_id = journal_entry.id
            \\WHERE journal_entry.id = ?1
            \\  AND (emb.embedded_at IS NULL OR emb.embedded_at < journal_entry.updated_at);
        , id);
    }

    pub fn entrySummaryStale(self: *Store, id: i64) !bool {
        return self.idMatches(
            \\SELECT journal_entry.id AS n
            \\FROM journal_entry
            \\LEFT JOIN entry_summary ON entry_summary.entry_id = journal_entry.id
            \\WHERE journal_entry.id = ?1
            \\  AND (entry_summary.summarized_at IS NULL OR entry_summary.summarized_at < journal_entry.updated_at);
        , id);
    }

    /// Whether chat `id` has messages its index has not caught up with.
    pub fn chatIndexDue(self: *Store, id: i64) !bool {
        return self.idMatches(
            "SELECT chat_conversation.id AS n FROM chat_conversation " ++
                chat_index_state_join ++
                " WHERE chat_conversation.id = ?1 AND " ++ chat_index_due_sql ++ ";",
            id,
        );
    }

    pub fn chatSummaryStale(self: *Store, id: i64) !bool {
        return self.idMatches(
            \\SELECT chat_conversation.id AS n
            \\FROM chat_conversation
            \\LEFT JOIN chat_summary ON chat_summary.conversation_id = chat_conversation.id
            \\WHERE chat_conversation.id = ?1
            \\  AND (chat_summary.summarized_at IS NULL OR chat_summary.summarized_at < chat_conversation.updated_at);
        , id);
    }

    /// Remember that this conversation has no text to summarize or embed.
    /// A chat save that changes its events clears this marker.
    pub fn markChatIndexSkipped(self: *Store, id: i64) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "INSERT INTO chat_index_skip (conversation_id) VALUES (?1) ON CONFLICT(conversation_id) DO NOTHING;",
            .params = &.{.{ .integer = id }},
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// The next User and Sage messages of chat `id` that have no index row,
    /// oldest first, at most `max`. Index rows are only ever removed from the
    /// end of a chat or all at once, so every message after the newest row is
    /// new. Each text is cut to `ollama.max_message_bytes`. Caller frees the
    /// batch with `ChatIndexBatch.deinit` and the store allocator.
    pub fn chatMessagesToIndex(self: *Store, id: i64, max: usize) !ChatIndexBatch {
        var meta = ChatRows.init(self.allocator);
        defer meta.deinit();
        const meta_outcome = self.db.query(
            "SELECT id, updated_at, event_format FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &meta,
            ChatRows.collect,
        );
        if (meta_outcome != .ok) return error.SqliteQueryFailed;
        if (meta.failed) return error.SqlitePageFailed;
        if (meta.rows.items.len == 0) return error.NotFound;
        const updated_at = try self.allocator.dupe(u8, meta.rows.items[0].updated_at);
        errdefer self.allocator.free(updated_at);
        const event_format = meta.rows.items[0].event_format;

        var newest = CountRows{};
        const newest_outcome = self.db.query(
            "SELECT COALESCE(MAX(chunk_index), -1) AS n FROM chat_embedding WHERE conversation_id = ?1;",
            &.{.{ .integer = id }},
            &newest,
            CountRows.collect,
        );
        if (newest_outcome != .ok) return error.SqliteQueryFailed;
        if (newest.failed) return error.SqlitePageFailed;

        var messages = std.ArrayList(ChatIndexMessage).empty;
        errdefer {
            for (messages.items) |message| self.allocator.free(message.text);
            messages.deinit(self.allocator);
        }
        var last = true;
        var last_seq: i64 = if (newest.found) newest.value else -1;
        scan: while (true) {
            var event_rows = ChatEventRows.init(self.allocator);
            defer event_rows.deinit();
            const outcome = self.db.query(
                "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 32;",
                &.{ .{ .integer = id }, .{ .integer = last_seq } },
                &event_rows,
                ChatEventRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (event_rows.failed) return error.SqlitePageFailed;
            if (event_rows.rows.items.len == 0) break;
            for (event_rows.rows.items) |row| {
                if (messages.items.len >= max) {
                    last = false;
                    break :scan;
                }
                last_seq = row.seq;
                var aad_buf: [80]u8 = undefined;
                const plaintext = try self.decryptFromStorage(chatEventAad(&aad_buf, id, row.seq), row.event);
                defer self.allocator.free(plaintext);
                const message = try chatEventMessage(self.allocator, plaintext) orelse continue;
                defer self.allocator.free(message.text);
                const end = utf8AlignEnd(message.text, 0, @min(message.text.len, ollama.max_message_bytes));
                const text = try self.allocator.dupe(u8, message.text[0..end]);
                messages.append(self.allocator, .{ .seq = row.seq, .text = text }) catch |err| {
                    self.allocator.free(text);
                    return err;
                };
            }
        }
        return .{
            .event_format = event_format,
            .last = last,
            .messages = try messages.toOwnedSlice(self.allocator),
            .updated_at = updated_at,
        };
    }

    /// Save an index row for each message of `batch` with its vector. When
    /// `batch.last`, also record that the index has caught up. Writes nothing
    /// and returns false when the chat is gone or was saved after the batch
    /// was read, so the next pass reads the new transcript.
    pub fn addChatMessageEmbeddings(
        self: *Store,
        id: i64,
        batch: ChatIndexBatch,
        vectors: []const []const f32,
        model_name: []const u8,
    ) !bool {
        if (batch.messages.len != vectors.len) return error.EmbeddingCountMismatch;

        var meta = ChatRows.init(self.allocator);
        defer meta.deinit();
        const meta_outcome = self.db.query(
            "SELECT id, updated_at, event_format FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &meta,
            ChatRows.collect,
        );
        if (meta_outcome != .ok) return error.SqliteQueryFailed;
        if (meta.failed) return error.SqlitePageFailed;
        if (meta.rows.items.len == 0) return false;
        if (!std.mem.eql(u8, meta.rows.items[0].updated_at, batch.updated_at)) return false;
        if (meta.rows.items[0].event_format != batch.event_format) return false;

        const relational = native_sdk.relational_store;
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var start: usize = 0;
        while (true) {
            const end = @min(batch.messages.len, start + chat_index_batch_messages);
            const done = end == batch.messages.len;
            var statements = std.ArrayList(relational.Statement).empty;
            for (batch.messages[start..end], vectors[start..end]) |message, vec| {
                if (vec.len == 0) return error.InvalidEmbedding;
                var aad_buf: [80]u8 = undefined;
                const aad = vault_mod.aadChatChunk(&aad_buf, id, message.seq);
                const stored_text = if (self.vault) |v|
                    try v.encryptField(a, aad, message.text)
                else
                    message.text;
                const params = try a.alloc(relational.Value, 5);
                params[0] = .{ .integer = id };
                params[1] = .{ .integer = message.seq };
                params[2] = .{ .text = stored_text };
                params[3] = .{ .blob = try encodeVector(a, vec) };
                params[4] = .{ .text = model_name };
                try statements.append(a, .{
                    .sql = "INSERT OR REPLACE INTO chat_embedding (conversation_id, chunk_index, chunk_text, embedding, model) VALUES (?1, ?2, ?3, ?4, ?5);",
                    .params = params,
                });
            }
            if (done and batch.last) {
                const params = try a.alloc(relational.Value, 1);
                params[0] = .{ .integer = id };
                try statements.append(a, .{
                    .sql = "INSERT INTO chat_index_state (conversation_id, indexed_at) VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(conversation_id) DO UPDATE SET indexed_at = excluded.indexed_at;",
                    .params = params,
                });
            }
            if (statements.items.len > 0 and self.db.exec(statements.items) != .ok) return error.SqliteWriteFailed;
            if (done) break;
            start = end;
        }
        return true;
    }

    /// Search chat messages by meaning and by words, and write the best as
    /// JSON. A message is kept when its vector scores at least
    /// `min_chat_score`, or when it is among the top `max_word_hits` of the
    /// BM25 ranking, which needs a word of the query that is not a stop word.
    /// Two rankings are merged by Reciprocal Rank Fusion: the messages by
    /// cosine, and the messages by BM25 over the text stored with each
    /// vector. Each chat shows at most `chat_hits_per_conversation`.
    /// `request.exclude` is a chat to leave out, such as the one being
    /// answered, or 0.
    ///
    /// A message counts as inside `range` when it was saved inside it. A
    /// message saved before saved_at existed counts when the span in which it
    /// could have been saved overlaps the range: the chat's `created_at` to
    /// its `unstamped_until`.
    ///
    /// A hit's `score` is its cosine, or 0 when only a word found it. The
    /// answer adds `matched` (messages kept before the per-chat cap and
    /// `limit`), `belowCutoff` and `unreadable` (messages compared by vector
    /// that no word kept: not close enough, or a vector that cannot be
    /// compared with the query), and `unindexed` (chats whose newest messages
    /// have no rows yet, so neither kind of search sees them). With no
    /// `vector` it says `"keywordOnly":true`.
    pub fn searchChats(self: *Store, request: ChatSearch, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(request.limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const span = request.range orelse InstantRange.unbounded;
        const query = search_mod.Query.parse(request.text);
        var words = search_mod.Scan.init(query);

        var candidates = std.ArrayList(ChatHit).empty;
        var below_cutoff: i64 = 0;
        var unreadable: i64 = 0;
        var last_chat: i64 = 0;
        var last_seq: i64 = -1;
        var page_size: i64 = 64;
        // One page's rows and decrypted text. The memory is kept for the next
        // page, so a scan does not ask the system for memory row by row.
        var page = std.heap.ArenaAllocator.init(self.allocator);
        defer page.deinit();
        // With no vector and no word to count, there is nothing to read.
        while (request.vector != null or query.count > 0) {
            _ = page.reset(.retain_capacity);
            var rows = ChatIndexRows.init(page.allocator());
            defer rows.deinit();
            const outcome = self.db.query(
                chat_search_page_sql,
                &.{
                    .{ .integer = request.exclude },
                    .{ .integer = last_chat },
                    .{ .integer = last_seq },
                    .{ .text = &span.from },
                    .{ .text = &span.to },
                    .{ .integer = page_size },
                },
                &rows,
                ChatIndexRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;

            for (rows.rows.items) |row| {
                last_chat = row.conversation_id;
                last_seq = row.seq;
                const by_vector: VectorScore = if (request.vector) |query_vector|
                    scoreVector(query_vector, row.embedding, min_chat_score)
                else
                    .unreadable;
                // The text stored with the vector is the whole message, up to
                // `ollama.max_message_bytes`.
                var by_words = false;
                if (query.count > 0) {
                    var aad_buf: [80]u8 = undefined;
                    const text = try self.plainField(page.allocator(), vault_mod.aadChatChunk(&aad_buf, row.conversation_id, row.seq), row.chunk_text);
                    // The key is the place this message takes if it is kept.
                    by_words = try words.add(a, @intCast(candidates.items.len), &.{text});
                }
                const kept: ?f32 = switch (by_vector) {
                    .kept => |score| score,
                    else => null,
                };
                if (kept == null and !by_words) {
                    if (request.vector != null) countMiss(by_vector, &below_cutoff, &unreadable);
                    continue;
                }
                try candidates.append(a, .{
                    .conversation_id = row.conversation_id,
                    .saved_at = if (row.saved_at) |value| try a.dupe(u8, value) else null,
                    .score = kept,
                    .seq = row.seq,
                    .vector = by_vector,
                });
            }
        }

        // Words alone keep only the top of their ranking. A message past it
        // that no vector kept counts as its vector stood.
        const word_ranked = try words.rank(a);
        const by_bm25 = try a.alloc(i64, @min(word_ranked.len, max_word_hits));
        for (by_bm25, word_ranked[0..by_bm25.len]) |*key, item| key.* = item.key;
        const top_words = try a.alloc(bool, candidates.items.len);
        @memset(top_words, false);
        for (by_bm25) |key| top_words[@intCast(key)] = true;
        for (candidates.items, top_words) |hit, top| {
            if (hit.score != null or top or request.vector == null) continue;
            countMiss(hit.vector, &below_cutoff, &unreadable);
        }

        // Two rankings of the kept messages, by their place in `candidates`.
        var by_cosine = std.ArrayList(i64).empty;
        for (candidates.items, 0..) |hit, index| {
            if (hit.score != null) try by_cosine.append(a, @intCast(index));
        }
        std.mem.sort(i64, by_cosine.items, @as([]const ChatHit, candidates.items), struct {
            fn before(hits: []const ChatHit, first: i64, second: i64) bool {
                const left = hits[@intCast(first)].score.?;
                const right = hits[@intCast(second)].score.?;
                if (left != right) return left > right;
                return first < second;
            }
        }.before);
        const fused = try search_mod.fuse(i64, a, &.{ by_cosine.items, by_bm25 });

        var shown = std.ArrayList(ChatHit).empty;
        var per_chat = std.AutoHashMap(i64, usize).init(a);
        for (fused) |item| {
            if (shown.items.len >= take) break;
            const hit = candidates.items[@intCast(item.key)];
            const entry = try per_chat.getOrPut(hit.conversation_id);
            if (!entry.found_existing) entry.value_ptr.* = 0;
            if (entry.value_ptr.* >= chat_hits_per_conversation) continue;
            entry.value_ptr.* += 1;
            try shown.append(a, hit);
        }

        try writer.writeAll("{\"hits\":[");
        var written: usize = 0;
        // A chat can have two hits. Read its title and times once.
        var metas = std.AutoHashMap(i64, ?ChatMeta).init(a);
        for (shown.items) |hit| {
            const cached = try metas.getOrPut(hit.conversation_id);
            if (!cached.found_existing) cached.value_ptr.* = try self.loadChatMeta(a, hit.conversation_id);
            const meta = cached.value_ptr.* orelse continue;
            // Nothing in the index says who sent a message. Only the hits kept
            // read their event, which holds the sender.
            const sent = try self.loadWindowMessage(a, hit.conversation_id, hit.seq) orelse continue;
            const text = try self.loadChatIndexText(a, hit.conversation_id, hit.seq);
            if (written > 0) try writer.writeAll(",");
            written += 1;
            try writer.print("{{\"chatId\":{d},\"title\":", .{hit.conversation_id});
            try writeJsonStringStreaming(writer, meta.title);
            try writer.print(",\"message\":{d},\"role\":", .{hit.seq});
            try writeJsonStringStreaming(writer, sent.role.json());
            try writer.writeAll(",\"savedAt\":");
            if (hit.saved_at) |value| try writeJsonStringStreaming(writer, value) else try writer.writeAll("null");
            try writer.writeAll(",\"chatCreatedAt\":");
            try writeJsonStringStreaming(writer, meta.created_at);
            try writer.writeAll(",\"chatUpdatedAt\":");
            try writeJsonStringStreaming(writer, meta.updated_at);
            try writer.print(",\"score\":{d:.4},\"snippet\":", .{hit.score orelse 0});
            // A message that only a word found may be long, and the word may
            // be deep in it.
            const snippet = if (hit.score == null)
                try wordSnippet(a, text, &query, list_snippet_window)
            else
                try listSnippet(a, text);
            try writeJsonStringStreaming(writer, snippet);
            try writer.writeByte('}');
        }
        try writer.print("],\"matched\":{d},\"belowCutoff\":{d},\"unreadable\":{d},\"unindexed\":{d}", .{
            fused.len,
            below_cutoff,
            unreadable,
            try self.countUnindexedChats(span, request.exclude),
        });
        if (request.vector == null) try writer.writeAll(",\"keywordOnly\":true");
        try writer.writeAll("}");
    }

    /// List the chats with messages saved inside `range`, without ranking
    /// them. When more chats fall in the range than `limit`, the ones shown
    /// are picked evenly, oldest first, the way `listEntriesInRange` picks
    /// entries. Each chat shows its summary, or the start of its first User
    /// message when Dream has not summarized it. `firstAt` and `lastAt` are
    /// its first and last message inside the range. Messages saved before
    /// saved_at existed count as the chat's `created_at` to `unstamped_until`
    /// when that span overlaps the range. The answer adds `total`, the
    /// number of chats in the range.
    pub fn listChatsInRange(self: *Store, range: InstantRange, exclude: i64, limit: i64, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var active = std.ArrayList(ActiveChat).empty;
        var last_id: i64 = 0;
        while (true) {
            var rows = ChatIndexRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                chat_list_page_sql,
                &.{
                    .{ .text = &range.from },
                    .{ .text = &range.to },
                    .{ .integer = exclude },
                    .{ .integer = last_id },
                },
                &rows,
                ChatIndexRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.conversation_id;
                try active.append(a, .{
                    .first_at = try a.dupe(u8, earlierInstant(row.first_at, row.legacy_first) orelse continue),
                    .id = row.conversation_id,
                    .last_at = try a.dupe(u8, laterInstant(row.last_at, row.legacy_last) orelse continue),
                });
            }
        }
        std.mem.sort(ActiveChat, active.items, {}, ActiveChat.earlierFirst);

        const total = active.items.len;
        const shown = @min(total, take);
        try writer.writeAll("{\"chats\":[");
        var written: usize = 0;
        for (0..shown) |index| {
            const pick = if (shown == total) index else (2 * index + 1) * total / (2 * shown);
            const chat = active.items[pick];
            const meta = try self.loadChatMeta(a, chat.id) orelse continue;
            const summary = try self.loadChatSummary(a, chat.id);
            const snippet = if (summary) |text| try listSnippet(a, text) else try self.firstUserSnippet(a, chat.id);
            if (written > 0) try writer.writeAll(",");
            written += 1;
            try writer.print("{{\"chatId\":{d},\"title\":", .{chat.id});
            try writeJsonStringStreaming(writer, meta.title);
            try writer.writeAll(",\"firstAt\":");
            try writeJsonStringStreaming(writer, chat.first_at);
            try writer.writeAll(",\"lastAt\":");
            try writeJsonStringStreaming(writer, chat.last_at);
            try writer.writeAll(",\"summarized\":");
            try writer.writeAll(if (summary != null) "true" else "false");
            try writer.writeAll(",\"snippet\":");
            try writeJsonStringStreaming(writer, snippet);
            try writer.writeByte('}');
        }
        try writer.print("],\"total\":{d}}}", .{total});
    }

    /// Write chat `id` as JSON for reading one part of it: its title, times,
    /// and summary, plus User and Sage messages around message `seq`
    /// (`chat_window_side` on each side), or the last `chat_window_tail`
    /// messages when `seq` is null. Each message is cut at
    /// `chat_window_message_bytes` and says so with `cut`. `before` and
    /// `after` count the messages left out on each side. A missing chat is
    /// `NotFound`. A `seq` that is not a message of it is `MessageNotFound`.
    pub fn chatWindow(self: *Store, id: i64, seq: ?i64, writer: *std.Io.Writer) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const meta = try self.loadChatMeta(a, id) orelse return error.NotFound;

        const message_seqs = try self.chatMessageSeqs(a, id);
        const count = message_seqs.len;
        var start: usize = 0;
        var end: usize = count;
        if (seq) |target| {
            const at = std.mem.indexOfScalar(i64, message_seqs, target) orelse return error.MessageNotFound;
            start = at -| chat_window_side;
            end = @min(count, at + chat_window_side + 1);
        } else {
            start = count -| chat_window_tail;
        }

        try writer.print("{{\"chatId\":{d},\"title\":", .{id});
        try writeJsonStringStreaming(writer, meta.title);
        try writer.writeAll(",\"createdAt\":");
        try writeJsonStringStreaming(writer, meta.created_at);
        try writer.writeAll(",\"updatedAt\":");
        try writeJsonStringStreaming(writer, meta.updated_at);
        try writer.writeAll(",\"summary\":");
        if (try self.loadChatSummary(a, id)) |summary| try writeJsonStringStreaming(writer, summary) else try writer.writeAll("null");
        try writer.writeAll(",\"messages\":[");
        var written: usize = 0;
        for (message_seqs[start..end]) |message_seq| {
            const message = try self.loadWindowMessage(a, id, message_seq) orelse continue;
            if (written > 0) try writer.writeAll(",");
            written += 1;
            const cut_at = utf8AlignEnd(message.text, 0, @min(message.text.len, chat_window_message_bytes));
            try writer.print("{{\"message\":{d},\"role\":", .{message.seq});
            try writeJsonStringStreaming(writer, message.role.json());
            try writer.writeAll(",\"savedAt\":");
            if (message.saved_at) |value| try writeJsonStringStreaming(writer, value) else try writer.writeAll("null");
            try writer.writeAll(",\"text\":");
            try writeJsonStringStreaming(writer, message.text[0..cut_at]);
            try writer.writeAll(",\"cut\":");
            try writer.writeAll(if (cut_at < message.text.len) "true" else "false");
            try writer.writeByte('}');
        }
        try writer.print("],\"before\":{d},\"after\":{d}}}", .{ start, count - end });
    }

    /// The seq of every User and Sage message of chat `id`, oldest first.
    /// Counting them needs each event's role, which only the encrypted event
    /// holds. The message index lists the messages it has caught up with in
    /// plain columns (`chat_embedding.chunk_index`), so only the events after
    /// its newest row are decrypted, and none when the index is current.
    fn chatMessageSeqs(self: *Store, a: std.mem.Allocator, id: i64) ![]const i64 {
        var seqs = std.ArrayList(i64).empty;
        var last_seq: i64 = -1;
        while (true) {
            var rows = ChatIndexRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT chunk_index AS seq FROM chat_embedding WHERE conversation_id = ?1 AND chunk_index > ?2 ORDER BY chunk_index LIMIT 1024;",
                &.{ .{ .integer = id }, .{ .integer = last_seq } },
                &rows,
                ChatIndexRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_seq = row.seq;
                try seqs.append(a, row.seq);
            }
        }
        while (true) {
            var rows = ChatEventRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 32;",
                &.{ .{ .integer = id }, .{ .integer = last_seq } },
                &rows,
                ChatEventRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_seq = row.seq;
                var aad_buf: [80]u8 = undefined;
                const plaintext = try self.decryptFromStorage(chatEventAad(&aad_buf, id, row.seq), row.event);
                defer self.allocator.free(plaintext);
                if (try chatEventIsMessage(self.allocator, plaintext)) try seqs.append(a, row.seq);
            }
        }
        return seqs.items;
    }

    /// Message `seq` of chat `id` with its text and time, or null when that
    /// event is gone or is not a message.
    fn loadWindowMessage(self: *Store, a: std.mem.Allocator, id: i64, seq: i64) !?WindowMessage {
        var rows = ChatIndexRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT seq, event, saved_at FROM chat_event WHERE conversation_id = ?1 AND seq = ?2;",
            &.{ .{ .integer = id }, .{ .integer = seq } },
            &rows,
            ChatIndexRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        const row = rows.rows.items[0];
        var aad_buf: [80]u8 = undefined;
        const plaintext = try self.decryptFromStorage(chatEventAad(&aad_buf, id, row.seq), row.event);
        defer self.allocator.free(plaintext);
        const message = try chatEventMessage(a, plaintext) orelse return null;
        return .{
            .role = message.role,
            .saved_at = if (row.saved_at) |value| try a.dupe(u8, value) else null,
            .seq = row.seq,
            .text = message.text,
        };
    }

    const ChatMeta = struct { created_at: []const u8, title: []const u8, updated_at: []const u8 };

    /// The decrypted title and the times of chat `id`, or null when it is gone.
    fn loadChatMeta(self: *Store, a: std.mem.Allocator, id: i64) !?ChatMeta {
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, title, created_at, updated_at FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            ChatRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_chat_title, row.title);
        defer self.allocator.free(title);
        return .{
            .created_at = try a.dupe(u8, row.created_at),
            .title = try a.dupe(u8, title),
            .updated_at = try a.dupe(u8, row.updated_at),
        };
    }

    /// The decrypted summary Dream wrote for chat `id`, or null.
    fn loadChatSummary(self: *Store, a: std.mem.Allocator, id: i64) !?[]const u8 {
        var rows = ChunkTextRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT conversation_id AS rowid, summary AS chunk_text FROM chat_summary WHERE conversation_id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            ChunkTextRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        var aad_buf: [80]u8 = undefined;
        const summary = try self.decryptFromStorage(vault_mod.aadChatSummary(&aad_buf, id), rows.rows.items[0].text);
        defer self.allocator.free(summary);
        return try a.dupe(u8, summary);
    }

    /// The decrypted text of message `seq`'s index row in chat `id`.
    fn loadChatIndexText(self: *Store, a: std.mem.Allocator, id: i64, seq: i64) ![]const u8 {
        var rows = ChunkTextRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT rowid, chunk_text FROM chat_embedding WHERE conversation_id = ?1 AND chunk_index = ?2;",
            &.{ .{ .integer = id }, .{ .integer = seq } },
            &rows,
            ChunkTextRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return "";
        var aad_buf: [80]u8 = undefined;
        const text = try self.decryptFromStorage(vault_mod.aadChatChunk(&aad_buf, id, seq), rows.rows.items[0].text);
        defer self.allocator.free(text);
        return try a.dupe(u8, text);
    }

    /// The start of the first User message of chat `id`, or "" when it has none.
    fn firstUserSnippet(self: *Store, a: std.mem.Allocator, id: i64) ![]const u8 {
        var last_seq: i64 = -1;
        while (true) {
            var rows = ChatEventRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 32;",
                &.{ .{ .integer = id }, .{ .integer = last_seq } },
                &rows,
                ChatEventRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) return "";
            for (rows.rows.items) |row| {
                last_seq = row.seq;
                var aad_buf: [80]u8 = undefined;
                const plaintext = try self.decryptFromStorage(chatEventAad(&aad_buf, id, row.seq), row.event);
                defer self.allocator.free(plaintext);
                const message = try chatEventMessage(self.allocator, plaintext) orelse continue;
                defer self.allocator.free(message.text);
                if (message.role != .user) continue;
                return try listSnippet(a, message.text);
            }
        }
    }

    /// How many chats, other than `exclude`, are due for indexing and were
    /// active during `span`.
    fn countUnindexedChats(self: *Store, span: InstantRange, exclude: i64) !i64 {
        var counts = CountRows{};
        const outcome = self.db.query(
            "SELECT COUNT(*) AS n FROM chat_conversation " ++
                chat_index_state_join ++
                " WHERE chat_conversation.id != ?1 AND " ++
                comptime chatActiveInRangeSql("?2", "?3") ++
                " AND " ++ chat_index_due_sql ++ ";",
            &.{ .{ .integer = exclude }, .{ .text = &span.from }, .{ .text = &span.to } },
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        return counts.value;
    }

    fn listPendingIds(self: *Store, sql: []const u8, output: []u8) ![]const u8 {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(sql, &.{}, &rows, QueryRows.collect);
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ids\":[");
        for (rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.print("{d}", .{row.id});
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    fn idMatches(self: *Store, sql: []const u8, id: i64) !bool {
        var counts = CountRows{};
        const outcome = self.db.query(sql, &.{.{ .integer = id }}, &counts, CountRows.collect);
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        return counts.found;
    }

    pub fn search(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [4096]u8 = undefined;
        var used: usize = 0;
        const query = jsonString(payload, "query", &string_buf, &used) orelse return error.InvalidRequest;
        if (query.len == 0) {
            var empty = std.Io.Writer.fixed(output);
            try empty.writeAll("{\"entries\":[]}");
            return empty.buffered();
        }

        // Ciphertext cannot match a SQL LIKE pattern, so the encrypted path
        // decrypts in memory instead.
        if (self.encryptionOn()) return self.searchDecrypted(query, output);

        var pattern_buf: [8192]u8 = undefined;
        const pattern = try likeContainsPattern(query, &pattern_buf);

        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date, title, body, word_count, body_format, updated_at FROM journal_entry WHERE title LIKE ?1 ESCAPE '\\' OR body LIKE ?1 ESCAPE '\\' ORDER BY entry_date DESC, id DESC LIMIT 25;",
            &.{.{ .text = pattern }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"entries\":[");
        for (rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            var excerpt_buf: [160]u8 = undefined;
            try writeEntryMeta(&writer, row, excerptFor(row.title, row.body, query, &excerpt_buf));
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    /// Search with encryption on: page through every entry, decrypt in
    /// memory, and match there. The store's query API refuses results over
    /// 8,192 rows or 8 MB, so the scan pages by id and halves the page if a
    /// query comes back rejected. Matches are sorted by date, newest first,
    /// and capped at 25 — the same shape as the SQL LIKE path.
    fn searchDecrypted(self: *Store, query: []const u8, output: []u8) ![]const u8 {
        const v = self.vault orelse return error.VaultUnavailable;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var matches: std.ArrayList(SearchMatch) = .empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = QueryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT id, entry_date, title, body, word_count, body_format, updated_at FROM journal_entry WHERE id > ?1 ORDER BY id LIMIT ?2;",
                &.{ .{ .integer = last_id }, .{ .integer = page_size } },
                &rows,
                QueryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                const title = try v.decryptField(a, vault_mod.aad_entry_title, row.title);
                const body = try v.decryptField(a, vault_mod.aad_entry_body, row.body);
                if (std.ascii.indexOfIgnoreCase(title, query) == null and
                    std.ascii.indexOfIgnoreCase(body, query) == null) continue;
                const excerpt_buf = try a.alloc(u8, 160);
                try matches.append(a, .{
                    .row = .{
                        .id = row.id,
                        .date = try a.dupe(u8, row.date),
                        .title = title,
                        .word_count = row.word_count,
                        .format = try a.dupe(u8, row.format),
                        .updated_at = try a.dupe(u8, row.updated_at),
                    },
                    .excerpt = excerptFor(title, body, query, excerpt_buf),
                });
            }
        }

        std.mem.sort(SearchMatch, matches.items, {}, SearchMatch.newestFirst);

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"entries\":[");
        for (matches.items[0..@min(matches.items.len, 25)], 0..) |match, index| {
            if (index > 0) try writer.writeAll(",");
            try writeEntryMeta(&writer, match.row, match.excerpt);
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    pub fn get(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        const offset: usize = @intCast(jsonI64(payload, "offset") orelse 0);

        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date, title, word_count, body_format, updated_at FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;

        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
        defer self.allocator.free(title);
        const stored_body = try self.loadStoredColumn("journal_entry", "body", id);
        defer self.allocator.free(stored_body);
        const body = try self.decryptFromStorage(vault_mod.aad_entry_body, stored_body);
        defer self.allocator.free(body);
        const chunk = utf8Chunk(body, offset, read_chunk_bytes);
        const done = offset + chunk.len >= body.len;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"id\":");
        try writer.print("{d}", .{row.id});
        try writer.writeAll(",\"title\":");
        try writeJsonString(&writer, title);
        try writer.writeAll(",\"date\":");
        try writeJsonString(&writer, row.date);
        try writer.writeAll(",\"format\":");
        try writeJsonString(&writer, row.format);
        try writer.writeAll(",\"wordCount\":");
        try writer.print("{d}", .{row.word_count});
        try writer.writeAll(",\"updatedAt\":");
        try writeJsonString(&writer, row.updated_at);
        try writer.writeAll(",\"chunk\":");
        try writeJsonStringStreaming(&writer, chunk);
        try writer.writeAll(",\"done\":");
        try writer.writeAll(if (done) "true" else "false");
        try writer.writeByte('}');
        return writer.buffered();
    }

    /// Write one decrypted journal entry as JSON. Used by the local agent
    /// HTTP server, where the body is not split across bridge chunks.
    pub fn writeEntryJson(self: *Store, id: i64, writer: *std.Io.Writer) !void {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date, title, word_count, body_format FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;

        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
        defer self.allocator.free(title);
        const stored_body = try self.loadStoredColumn("journal_entry", "body", id);
        defer self.allocator.free(stored_body);
        const body = try self.decryptFromStorage(vault_mod.aad_entry_body, stored_body);
        defer self.allocator.free(body);

        try writer.writeAll("{\"id\":");
        try writer.print("{d}", .{row.id});
        try writer.writeAll(",\"title\":");
        try writeJsonStringStreaming(writer, title);
        try writer.writeAll(",\"date\":");
        try writeJsonStringStreaming(writer, row.date);
        try writer.writeAll(",\"body\":");
        try writeJsonStringStreaming(writer, body);
        try writer.writeAll(",\"bodyFormat\":");
        try writeJsonStringStreaming(writer, row.format);
        try writer.writeAll(",\"wordCount\":");
        try writer.print("{d}", .{row.word_count});
        try writer.writeByte('}');
    }

    /// Rank stored embedding chunks against `query_vector` by cosine
    /// similarity and write the top matches as JSON. One result per entry,
    /// using that entry's best-scoring chunk as the snippet.
    pub fn semanticSearch(self: *Store, query_vector: []const f32, limit: i64, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var best = std.AutoHashMap(i64, SemanticHit).init(a);
        var last_entry: i64 = 0;
        var last_chunk: i64 = -1;
        var page_size: i64 = 32;
        while (true) {
            var rows = EmbeddingRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT journal_entry.id, journal_entry.entry_date, journal_entry.title,
                \\       entry_embedding.chunk_index, entry_embedding.chunk_text, entry_embedding.embedding
                \\FROM entry_embedding
                \\INNER JOIN journal_entry ON journal_entry.id = entry_embedding.entry_id
                \\WHERE entry_embedding.entry_id > ?1
                \\   OR (entry_embedding.entry_id = ?1 AND entry_embedding.chunk_index > ?2)
                \\ORDER BY entry_embedding.entry_id, entry_embedding.chunk_index
                \\LIMIT ?3;
            ,
                &.{ .{ .integer = last_entry }, .{ .integer = last_chunk }, .{ .integer = page_size } },
                &rows,
                EmbeddingRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;

            for (rows.rows.items) |row| {
                last_entry = row.entry_id;
                last_chunk = row.chunk_index;
                const vec = decodeVectorAlloc(a, row.embedding) catch |err| switch (err) {
                    error.InvalidEmbedding => continue,
                    else => |e| return e,
                };
                if (vec.len != query_vector.len) continue;
                const score = cosineSimilarity(query_vector, vec);
                if (best.get(row.entry_id)) |hit| {
                    if (score <= hit.score) continue;
                }
                const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
                defer self.allocator.free(title);
                const chunk_text = try self.decryptFromStorage(vault_mod.aad_chunk_text, row.chunk_text);
                defer self.allocator.free(chunk_text);
                try best.put(row.entry_id, .{
                    .id = row.entry_id,
                    .date = try a.dupe(u8, row.date),
                    .title = try a.dupe(u8, title),
                    .snippet = try a.dupe(u8, chunk_text),
                    .score = score,
                });
            }
        }

        var hits = std.ArrayList(SemanticHit).empty;
        var it = best.valueIterator();
        while (it.next()) |hit| try hits.append(a, hit.*);
        std.mem.sort(SemanticHit, hits.items, {}, SemanticHit.higherScore);

        try writer.writeAll("{\"entries\":[");
        const count = @min(hits.items.len, take);
        for (hits.items[0..count], 0..) |hit, index| {
            if (index > 0) try writer.writeAll(",");
            var snippet_buf: [240]u8 = undefined;
            const snippet = excerptLead(hit.snippet, &snippet_buf);
            try writer.writeAll("{\"id\":");
            try writer.print("{d}", .{hit.id});
            try writer.writeAll(",\"title\":");
            try writeJsonStringStreaming(writer, hit.title);
            try writer.writeAll(",\"date\":");
            try writeJsonStringStreaming(writer, hit.date);
            try writer.writeAll(",\"score\":");
            try writer.print("{d:.4}", .{hit.score});
            try writer.writeAll(",\"snippet\":");
            try writeJsonStringStreaming(writer, snippet);
            try writer.writeByte('}');
        }
        try writer.writeAll("]}");
    }

    /// Search entries by meaning and by words, and write the best as JSON.
    ///
    /// Three rankings feed one list. An entry's summary vector ranks it by
    /// meaning, and so does the best of its chunk vectors, so one with no
    /// summary is found through its text, and one whose summary misses a
    /// detail is found through the passage that holds it. A summary needs
    /// `min_summary_score` and a chunk needs `min_chunk_score` to count. The
    /// third ranking is BM25 over each entry's title and body, which finds a
    /// name or a word the vectors miss. `search_mod.fuse` merges the three by
    /// Reciprocal Rank Fusion, so the answer is in that order.
    ///
    /// An entry is kept when a vector reaches its cutoff, or when it is among
    /// the top `max_word_hits` of the BM25 ranking, which needs at least one
    /// word of the query that is not a stop word. One result per entry. Its
    /// `score` is its best cosine, or 0 when only words found it, and its
    /// snippet is the text that scored best: the summary, the passage, or for
    /// a word match the words around the first match.
    ///
    /// The answer adds counts the caller can turn into a note: `matched`
    /// (kept before `limit`), `belowCutoff` (entries compared and not close
    /// enough, and not kept by words), and `unreadable` (entries with nothing
    /// the query can be compared with, and not kept by words: a vector of
    /// another length, or one made by an older recipe, which waits to be
    /// embedded again).
    ///
    /// With no `vector`, because the query could not be embedded, only words
    /// match, and the answer says `"keywordOnly":true`.
    ///
    /// With a `range`, only entries dated inside it are read, by meaning and
    /// by words, and the answer also gives `total` (every entry in the range),
    /// `unsummarized` (no summary and no chunks, so nothing for a search by
    /// meaning to read), and, when the range holds no entries, the dates
    /// `nearest` to it.
    pub fn searchEntries(self: *Store, request: EntrySearch, writer: *std.Io.Writer) !void {
        return self.searchEntriesWith(.{}, request, writer);
    }

    /// `searchEntries` with its cutoffs given, so a test can hold the two
    /// kinds of vector to different values.
    fn searchEntriesWith(self: *Store, cutoffs: EntryCutoffs, request: EntrySearch, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(request.limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const span = request.range orelse DateRange.unbounded;

        var matches = std.AutoHashMap(i64, EntryMatch).init(a);
        if (request.vector) |vector| {
            try self.scanSummaryVectors(vector, span, cutoffs.summary, &matches);
            try self.scanChunkVectors(vector, span, cutoffs.chunk, &matches);
        }
        var summary_ranked = std.ArrayList(ScoredId).empty;
        var chunk_ranked = std.ArrayList(ScoredId).empty;
        var found = matches.iterator();
        while (found.next()) |item| {
            const match = item.value_ptr.*;
            if (match.summary) |score| try summary_ranked.append(a, .{ .id = item.key_ptr.*, .score = score });
            if (match.chunk) |score| try chunk_ranked.append(a, .{ .id = item.key_ptr.*, .score = score });
        }

        // The query's words are read from the text itself, so an entry that
        // has no vector yet is still found.
        const query = search_mod.Query.parse(request.text);
        var words = search_mod.Scan.init(query);
        if (query.count > 0) try self.scanEntryWords(a, &words, span);
        const word_ranked = try words.rank(a);
        const word_ids = try a.alloc(i64, @min(word_ranked.len, max_word_hits));
        var by_words = std.AutoHashMap(i64, void).init(a);
        for (word_ids, word_ranked[0..word_ids.len]) |*id, item| {
            id.* = item.key;
            try by_words.put(item.key, {});
        }

        const fused = try search_mod.fuse(i64, a, &.{
            try rankedIds(a, summary_ranked.items),
            try rankedIds(a, chunk_ranked.items),
            word_ids,
        });

        var below_cutoff: i64 = 0;
        var unreadable: i64 = 0;
        var compared = matches.iterator();
        while (compared.next()) |item| {
            const match = item.value_ptr.*;
            if (match.best() != null or by_words.contains(item.key_ptr.*)) continue;
            if (match.compared) below_cutoff += 1 else unreadable += 1;
        }

        try writer.writeAll("{\"entries\":[");
        const count = @min(fused.len, take);
        for (fused[0..count], 0..) |item, index| {
            if (index > 0) try writer.writeAll(",");
            const match = matches.get(item.key) orelse EntryMatch{};
            const shown = try self.loadEntryHit(a, item.key, match, &query);
            try writer.writeAll("{\"id\":");
            try writer.print("{d}", .{item.key});
            try writer.writeAll(",\"title\":");
            try writeJsonStringStreaming(writer, shown.title);
            try writer.writeAll(",\"date\":");
            try writeJsonStringStreaming(writer, shown.date);
            try writer.writeAll(",\"score\":");
            try writer.print("{d:.4}", .{match.best() orelse 0});
            try writer.writeAll(",\"snippet\":");
            try writeJsonStringStreaming(writer, shown.snippet);
            try writer.writeByte('}');
        }
        try writer.print("],\"matched\":{d},\"belowCutoff\":{d},\"unreadable\":{d}", .{ fused.len, below_cutoff, unreadable });
        if (request.range) |bounded| {
            const counts = try self.countEntriesInRange(bounded);
            try writer.print(",\"total\":{d},\"unsummarized\":{d}", .{ counts.total, counts.unsummarized });
            if (counts.total == 0) try self.writeNearestDates(a, bounded, writer);
        }
        if (request.vector == null) try writer.writeAll(",\"keywordOnly\":true");
        try writer.writeAll("}");
    }

    /// Score each summary vector of the entries dated inside `span`.
    fn scanSummaryVectors(
        self: *Store,
        query_vector: []const f32,
        span: DateRange,
        cutoff: f32,
        matches: *std.AutoHashMap(i64, EntryMatch),
    ) !void {
        var last_id: i64 = 0;
        var page_size = vectorPageRows(query_vector.len);
        while (true) {
            var rows: VectorScanRows = .{ .matches = matches, .query_vector = query_vector, .cutoff = cutoff, .kind = .summary };
            const outcome = self.db.query(
                \\SELECT entry_summary.entry_id AS id, entry_summary.embedding, entry_summary.embed_version
                \\FROM entry_summary
                \\INNER JOIN journal_entry ON journal_entry.id = entry_summary.entry_id
                \\WHERE entry_summary.entry_id > ?1
                \\  AND journal_entry.entry_date BETWEEN ?3 AND ?4
                \\ORDER BY entry_summary.entry_id
                \\LIMIT ?2;
            ,
                &.{ .{ .integer = last_id }, .{ .integer = page_size }, .{ .text = &span.from }, .{ .text = &span.to } },
                &rows,
                VectorScanRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows == 0) break;
            last_id = rows.last_entry;
        }
    }

    /// Score each chunk vector of the entries dated inside `span`.
    fn scanChunkVectors(
        self: *Store,
        query_vector: []const f32,
        span: DateRange,
        cutoff: f32,
        matches: *std.AutoHashMap(i64, EntryMatch),
    ) !void {
        var last_entry: i64 = 0;
        var last_chunk: i64 = -1;
        var page_size = vectorPageRows(query_vector.len);
        while (true) {
            var rows: VectorScanRows = .{ .matches = matches, .query_vector = query_vector, .cutoff = cutoff, .kind = .chunk };
            const outcome = self.db.query(
                \\SELECT entry_embedding.entry_id AS id, entry_embedding.chunk_index, entry_embedding.embedding
                \\FROM entry_embedding
                \\INNER JOIN journal_entry ON journal_entry.id = entry_embedding.entry_id
                \\WHERE (entry_embedding.entry_id > ?1
                \\       OR (entry_embedding.entry_id = ?1 AND entry_embedding.chunk_index > ?2))
                \\  AND journal_entry.entry_date BETWEEN ?4 AND ?5
                \\ORDER BY entry_embedding.entry_id, entry_embedding.chunk_index
                \\LIMIT ?3;
            ,
                &.{
                    .{ .integer = last_entry },
                    .{ .integer = last_chunk },
                    .{ .integer = page_size },
                    .{ .text = &span.from },
                    .{ .text = &span.to },
                },
                &rows,
                VectorScanRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows == 0) break;
            last_entry = rows.last_entry;
            last_chunk = rows.last_chunk;
        }
    }

    /// Read the title and body of each entry dated inside `span` into `scan`,
    /// which counts the query's words in them. Nothing is kept: the text is
    /// decrypted for one page of entries, counted, and dropped, and the scan
    /// holds only how often each word occurred. A body that fits one query row
    /// comes with its page. A larger one is read through `loadBody`, which
    /// reads it in slices.
    fn scanEntryWords(self: *Store, a: std.mem.Allocator, scan: *search_mod.Scan, span: DateRange) !void {
        var last_id: i64 = 0;
        var page_size: i64 = entry_words_page_rows;
        // One page's rows and decrypted text. The memory is kept for the next
        // page, so a scan does not ask the system for memory row by row.
        var page = std.heap.ArenaAllocator.init(self.allocator);
        defer page.deinit();
        const pa = page.allocator();
        while (true) {
            _ = page.reset(.retain_capacity);
            var rows = EntryTextRows.init(pa);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, title,
                \\       CASE WHEN length(CAST(body AS BLOB)) <= ?4 THEN body END AS body,
                \\       length(CAST(body AS BLOB)) AS body_bytes
                \\FROM journal_entry
                \\WHERE id > ?1 AND entry_date BETWEEN ?2 AND ?3
                \\ORDER BY id
                \\LIMIT ?5;
            ,
                &.{
                    .{ .integer = last_id },
                    .{ .text = &span.from },
                    .{ .text = &span.to },
                    .{ .integer = @intCast(stored_column_read_bytes) },
                    .{ .integer = page_size },
                },
                &rows,
                EntryTextRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;

            for (rows.rows.items) |row| {
                last_id = row.id;
                const title = try self.plainField(pa, vault_mod.aad_entry_title, row.title);
                if (row.body_bytes <= stored_column_read_bytes) {
                    const body = try self.plainField(pa, vault_mod.aad_entry_body, row.body);
                    _ = try scan.add(a, row.id, &.{ title, body });
                    continue;
                }
                const loaded = try self.loadBody(row.id);
                defer self.allocator.free(loaded.body);
                defer self.allocator.free(loaded.format);
                _ = try scan.add(a, row.id, &.{ title, loaded.body });
            }
        }
    }

    /// The plain text of a stored field. Nothing is copied when nothing is
    /// encrypted. With encryption on, the text is decrypted into `a`.
    fn plainField(self: *Store, a: std.mem.Allocator, aad: []const u8, stored: []const u8) ![]const u8 {
        if (self.vault) |v| {
            if (v.enabled) return v.decryptField(a, aad, stored);
        }
        return stored;
    }

    const ShownEntry = struct { date: []const u8, snippet: []const u8, title: []const u8 };

    /// The title, date, and matching text of a hit, decrypted into `a`. The
    /// text is the summary or the chunk that scored best, or, for an entry
    /// that only a word found, the body around the first word.
    fn loadEntryHit(self: *Store, a: std.mem.Allocator, id: i64, match: EntryMatch, query: *const search_mod.Query) !ShownEntry {
        if (match.best() == null) return self.loadEntryWords(a, id, query);
        const from_summary = match.fromSummary();
        var rows = EmbeddingRows.init(self.allocator);
        defer rows.deinit();
        const outcome = if (from_summary) self.db.query(
            \\SELECT journal_entry.id, journal_entry.entry_date, journal_entry.title,
            \\       entry_summary.summary AS chunk_text
            \\FROM journal_entry
            \\INNER JOIN entry_summary ON entry_summary.entry_id = journal_entry.id
            \\WHERE journal_entry.id = ?1;
        ,
            &.{.{ .integer = id }},
            &rows,
            EmbeddingRows.collect,
        ) else self.db.query(
            \\SELECT journal_entry.id, journal_entry.entry_date, journal_entry.title,
            \\       entry_embedding.chunk_text
            \\FROM journal_entry
            \\INNER JOIN entry_embedding ON entry_embedding.entry_id = journal_entry.id
            \\WHERE journal_entry.id = ?1 AND entry_embedding.chunk_index = ?2;
        ,
            &.{ .{ .integer = id }, .{ .integer = match.chunk_index } },
            &rows,
            EmbeddingRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;
        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
        defer self.allocator.free(title);
        const text_aad = if (from_summary) vault_mod.aad_entry_summary else vault_mod.aad_chunk_text;
        const text = try self.decryptFromStorage(text_aad, row.chunk_text);
        defer self.allocator.free(text);
        var snippet_buf: [240]u8 = undefined;
        return .{
            .date = try a.dupe(u8, row.date),
            .snippet = try a.dupe(u8, excerptLead(text, &snippet_buf)),
            .title = try a.dupe(u8, title),
        };
    }

    /// The title, date, and a snippet for an entry that a word found: the
    /// body around the first word it holds, or its start when only the title
    /// holds one.
    fn loadEntryWords(self: *Store, a: std.mem.Allocator, id: i64, query: *const search_mod.Query) !ShownEntry {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date, title FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;
        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
        defer self.allocator.free(title);
        const loaded = try self.loadBody(id);
        defer self.allocator.free(loaded.body);
        defer self.allocator.free(loaded.format);
        return .{
            .date = try a.dupe(u8, row.date),
            .snippet = try wordSnippet(a, loaded.body, query, word_snippet_window),
            .title = try a.dupe(u8, title),
        };
    }

    /// List the entries dated inside `range` without ranking them, for a
    /// question about a stretch of time rather than a topic. When more
    /// entries fall in the range than `limit`, the ones shown are picked
    /// evenly from the entries in date order, oldest first, so a stretch with
    /// many entries gets more of them. An entry with no summary shows the
    /// start of its body instead. The answer adds `total`, the number of
    /// entries in the range, and the dates `nearest` to it when that is 0.
    pub fn listEntriesInRange(self: *Store, range: DateRange, limit: i64, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var ids = std.ArrayList(i64).empty;
        var last_date: []const u8 = "";
        var last_id: i64 = 0;
        var page_size: i64 = 256;
        while (true) {
            var rows = QueryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, entry_date FROM journal_entry
                \\WHERE entry_date BETWEEN ?1 AND ?2
                \\  AND (entry_date > ?3 OR (entry_date = ?3 AND id > ?4))
                \\ORDER BY entry_date, id
                \\LIMIT ?5;
            ,
                &.{
                    .{ .text = &range.from },
                    .{ .text = &range.to },
                    .{ .text = last_date },
                    .{ .integer = last_id },
                    .{ .integer = page_size },
                },
                &rows,
                QueryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                try ids.append(a, row.id);
                last_id = row.id;
                last_date = try a.dupe(u8, row.date);
            }
        }

        // Each pick is the middle of one of `shown` equal slices of the entries.
        const total = ids.items.len;
        const shown = @min(total, take);
        var items = std.ArrayList(SemanticHit).empty;
        for (0..shown) |index| {
            const pick = if (shown == total) index else (2 * index + 1) * total / (2 * shown);
            if (try self.loadRangeEntry(a, ids.items[pick])) |item| try items.append(a, item);
        }

        try writer.writeAll("{\"entries\":[");
        for (items.items, 0..) |item, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.writeAll("{\"id\":");
            try writer.print("{d}", .{item.id});
            try writer.writeAll(",\"title\":");
            try writeJsonStringStreaming(writer, item.title);
            try writer.writeAll(",\"date\":");
            try writeJsonStringStreaming(writer, item.date);
            try writer.writeAll(",\"snippet\":");
            try writeJsonStringStreaming(writer, item.snippet);
            try writer.writeByte('}');
        }
        try writer.print("],\"total\":{d}", .{total});
        if (total == 0) try self.writeNearestDates(a, range, writer);
        try writer.writeByte('}');
    }

    fn loadRangeEntry(self: *Store, a: std.mem.Allocator, id: i64) !?SemanticHit {
        var rows = EmbeddingRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            \\SELECT journal_entry.id, journal_entry.entry_date, journal_entry.title,
            \\       entry_summary.summary AS chunk_text
            \\FROM journal_entry
            \\LEFT JOIN entry_summary ON entry_summary.entry_id = journal_entry.id
            \\WHERE journal_entry.id = ?1;
        ,
            &.{.{ .integer = id }},
            &rows,
            EmbeddingRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
        defer self.allocator.free(title);
        return .{
            .id = id,
            .date = try a.dupe(u8, row.date),
            .title = try a.dupe(u8, title),
            .snippet = try self.entrySnippet(a, id, row.chunk_text),
            .score = 0,
        };
    }

    /// The decrypted summary, or the start of the body when the entry has
    /// none, with whitespace collapsed. `stored_summary` is empty when the
    /// entry has no summary.
    fn entrySnippet(self: *Store, a: std.mem.Allocator, id: i64, stored_summary: []const u8) ![]const u8 {
        if (stored_summary.len > 0) {
            const summary = try self.decryptFromStorage(vault_mod.aad_entry_summary, stored_summary);
            defer self.allocator.free(summary);
            return listSnippet(a, summary);
        }
        const loaded = try self.loadBody(id);
        defer self.allocator.free(loaded.body);
        defer self.allocator.free(loaded.format);
        const plain = try ollama.extractPlainText(self.allocator, loaded.body, loaded.format);
        defer self.allocator.free(plain);
        return listSnippet(a, plain);
    }

    const RangeCounts = struct { total: i64, unsummarized: i64 };

    /// How many entries are dated inside `range`, and how many of those have
    /// neither a summary nor a chunk, so a search by meaning has nothing to
    /// read.
    fn countEntriesInRange(self: *Store, range: DateRange) !RangeCounts {
        var counts = CountRows{};
        const outcome = self.db.query(
            \\SELECT COUNT(*) AS n,
            \\       COALESCE(SUM(entry_summary.entry_id IS NULL AND NOT EXISTS (
            \\         SELECT 1 FROM entry_embedding WHERE entry_embedding.entry_id = journal_entry.id
            \\       )), 0) AS unsummarized
            \\FROM journal_entry
            \\LEFT JOIN entry_summary ON entry_summary.entry_id = journal_entry.id
            \\WHERE journal_entry.entry_date BETWEEN ?1 AND ?2;
        ,
            &.{ .{ .text = &range.from }, .{ .text = &range.to } },
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        return .{ .total = counts.value, .unsummarized = counts.unsummarized };
    }

    /// Writes `,"nearest":{"before":…,"after":…}`: the dates of the entries
    /// just outside `range`, or null where there are none.
    fn writeNearestDates(self: *Store, a: std.mem.Allocator, range: DateRange, writer: *std.Io.Writer) !void {
        const before = try self.neighborDate(
            a,
            "SELECT id, entry_date FROM journal_entry WHERE entry_date < ?1 ORDER BY entry_date DESC LIMIT 1;",
            &range.from,
        );
        const after = try self.neighborDate(
            a,
            "SELECT id, entry_date FROM journal_entry WHERE entry_date > ?1 ORDER BY entry_date ASC LIMIT 1;",
            &range.to,
        );
        try writer.writeAll(",\"nearest\":{\"before\":");
        if (before) |date| try writeJsonStringStreaming(writer, date) else try writer.writeAll("null");
        try writer.writeAll(",\"after\":");
        if (after) |date| try writeJsonStringStreaming(writer, date) else try writer.writeAll("null");
        try writer.writeByte('}');
    }

    fn neighborDate(self: *Store, a: std.mem.Allocator, sql: []const u8, edge: []const u8) !?[]const u8 {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(sql, &.{.{ .text = edge }}, &rows, QueryRows.collect);
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        return try a.dupe(u8, rows.rows.items[0].date);
    }

    pub fn chatList(self: *Store, output: []u8) ![]const u8 {
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, title, updated_at, event_format FROM chat_conversation ORDER BY updated_at DESC, id DESC;",
            &.{},
            &rows,
            ChatRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"conversations\":[");
        for (rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            const title = try self.decryptFromStorage(vault_mod.aad_chat_title, row.title);
            defer self.allocator.free(title);
            try writeChatMeta(&writer, row.id, title, row.updated_at);
        }
        // Chats whose events an earlier eve wrote, for Chat to convert once.
        try writer.writeAll("],\"unconverted\":[");
        var first = true;
        for (rows.rows.items) |row| {
            if (row.event_format != 26) continue;
            if (!first) try writer.writeByte(',');
            try writer.print("{d}", .{row.id});
            first = false;
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    pub fn listChatExportMeta(self: *Store) ![]ChatExportMeta {
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, title, eve_session_id, stream_index, created_at, updated_at, model, thinking, context_length FROM chat_conversation ORDER BY id;",
            &.{},
            &rows,
            ChatRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        const items = try self.allocator.alloc(ChatExportMeta, rows.rows.items.len);
        var initialized: usize = 0;
        errdefer {
            for (items[0..initialized]) |item| freeChatExportMetaItem(self.allocator, item);
            self.allocator.free(items);
        }

        for (rows.rows.items, 0..) |row, index| {
            items[index] = .{};
            initialized += 1;
            const title = try self.decryptFromStorage(vault_mod.aad_chat_title, row.title);
            items[index].title = title;
            if (row.eve_session_id.len > 0) {
                items[index].eve_session_id = try self.allocator.dupe(u8, row.eve_session_id);
            }
            items[index].context_length = row.context_length;
            items[index].created_at = try self.allocator.dupe(u8, row.created_at);
            items[index].id = row.id;
            items[index].model = try self.allocator.dupe(u8, row.model);
            items[index].stream_index = row.stream_index;
            items[index].thinking = if (row.thinking) |value| value != 0 else null;
            items[index].updated_at = try self.allocator.dupe(u8, row.updated_at);
        }
        return items;
    }

    pub fn freeChatExportMeta(self: *Store, items: []ChatExportMeta) void {
        for (items) |item| freeChatExportMetaItem(self.allocator, item);
        self.allocator.free(items);
    }

    pub fn chatExportEventPage(self: *Store, id: i64, offset: i64) !ChatExportEventPage {
        if (id <= 0 or offset < 0) return error.InvalidRequest;
        if (!try self.chatConversationExists(id)) return error.NotFound;
        const total = try self.chatEventCount(id);

        var rows = ChatEventRows.init(self.allocator);
        defer rows.deinit();
        if (offset < total) {
            const outcome = self.db.query(
                "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq >= ?2 ORDER BY seq LIMIT 32;",
                &.{ .{ .integer = id }, .{ .integer = offset } },
                &rows,
                ChatEventRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
        }

        var events: std.ArrayList([]u8) = .empty;
        errdefer {
            for (events.items) |event| self.allocator.free(event);
            events.deinit(self.allocator);
        }
        var next_seq = offset;
        for (rows.rows.items) |row| {
            var aad_buf: [80]u8 = undefined;
            const aad = chatEventAad(&aad_buf, id, row.seq);
            const plaintext = try self.decryptFromStorage(aad, row.event);
            events.append(self.allocator, plaintext) catch |err| {
                self.allocator.free(plaintext);
                return err;
            };
            next_seq = row.seq + 1;
        }
        if (events.items.len == 0 and offset < total) return error.ChatEventPageMissing;
        return .{
            .done = next_seq >= total,
            .events = try events.toOwnedSlice(self.allocator),
            .next_seq = next_seq,
        };
    }

    pub fn chatSearch(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [4096]u8 = undefined;
        var used: usize = 0;
        const query = jsonString(payload, "query", &string_buf, &used) orelse return error.InvalidRequest;
        if (query.len == 0) {
            var empty = std.Io.Writer.fixed(output);
            try empty.writeAll("{\"hits\":[]}");
            return empty.buffered();
        }

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var matches: std.ArrayList(ChatSearchMatch) = .empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = ChatRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT id, title, updated_at FROM chat_conversation WHERE id > ?1 ORDER BY id LIMIT ?2;",
                &.{ .{ .integer = last_id }, .{ .integer = page_size } },
                &rows,
                ChatRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                try self.collectChatSearchHits(a, &matches, row, query);
            }
        }

        std.mem.sort(ChatSearchMatch, matches.items, {}, ChatSearchMatch.newerFirst);

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"hits\":[");
        for (matches.items[0..@min(matches.items.len, chat_search_max_hits)], 0..) |match, index| {
            if (index > 0) try writer.writeAll(",");
            try writeChatSearchHit(&writer, match);
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    fn collectChatSearchHits(
        self: *Store,
        arena: std.mem.Allocator,
        matches: *std.ArrayList(ChatSearchMatch),
        row: ChatRows.Row,
        query: []const u8,
    ) !void {
        const title = try self.decryptFromStorage(vault_mod.aad_chat_title, row.title);
        defer self.allocator.free(title);
        const title_copy = try arena.dupe(u8, title);
        const updated_at = try arena.dupe(u8, row.updated_at);
        const title_match = std.ascii.indexOfIgnoreCase(title, query) != null;

        const before = matches.items.len;
        var last_seq: i64 = -1;
        var event_page: i64 = 32;
        while (true) {
            var event_rows = ChatEventRows.init(self.allocator);
            defer event_rows.deinit();
            const outcome = self.db.query(
                "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3;",
                &.{ .{ .integer = row.id }, .{ .integer = last_seq }, .{ .integer = event_page } },
                &event_rows,
                ChatEventRows.collect,
            );
            if (outcome == .rejected and event_page > 1) {
                event_page = @max(1, @divTrunc(event_page, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (event_rows.failed) return error.SqlitePageFailed;
            if (event_rows.rows.items.len == 0) break;
            for (event_rows.rows.items) |event_row| {
                last_seq = event_row.seq;
                var aad_buf: [80]u8 = undefined;
                const aad = chatEventAad(&aad_buf, row.id, event_row.seq);
                const plaintext = try self.decryptFromStorage(aad, event_row.event);
                defer self.allocator.free(plaintext);
                try self.matchChatSearchEvent(arena, matches, row.id, event_row.seq, plaintext, query, title_copy, updated_at);
            }
        }

        capNewestMessageHits(matches, before, chat_search_hits_per_conversation);
        try self.finishTitleOnlyHit(arena, matches, before, row.id, title_copy, updated_at, title, query, title_match);
    }

    fn finishTitleOnlyHit(
        self: *Store,
        arena: std.mem.Allocator,
        matches: *std.ArrayList(ChatSearchMatch),
        before: usize,
        conversation_id: i64,
        title: []const u8,
        updated_at: []const u8,
        title_plain: []const u8,
        query: []const u8,
        title_match: bool,
    ) !void {
        _ = self;
        if (!title_match or matches.items.len > before) return;
        const excerpt_buf = try arena.alloc(u8, 160);
        try matches.append(arena, .{
            .conversation_id = conversation_id,
            .excerpt = excerptFor(title_plain, "", query, excerpt_buf),
            .role = null,
            .seq = null,
            .title = title,
            .updated_at = updated_at,
        });
    }

    fn matchChatSearchEvent(
        self: *Store,
        arena: std.mem.Allocator,
        matches: *std.ArrayList(ChatSearchMatch),
        conversation_id: i64,
        seq: i64,
        raw: []const u8,
        query: []const u8,
        title: []const u8,
        updated_at: []const u8,
    ) !void {
        var parsed = std.json.parseFromSlice(std.json.Value, self.allocator, raw, .{ .allocate = .alloc_always }) catch return;
        defer parsed.deinit();
        const extracted = readChatEventText(parsed.value) orelse return;
        if (std.ascii.indexOfIgnoreCase(extracted.text, query) == null) return;
        const excerpt_buf = try arena.alloc(u8, 160);
        try matches.append(arena, .{
            .conversation_id = conversation_id,
            .excerpt = excerptFor("", extracted.text, query, excerpt_buf),
            .role = extracted.role,
            .seq = seq,
            .title = title,
            .updated_at = updated_at,
        });
    }

    pub fn chatGet(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        const offset = jsonI64(payload, "offset") orelse 0;
        if (offset < 0) return error.InvalidRequest;

        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, title, eve_session_id, stream_index, created_at, updated_at, model, thinking, context_length, event_format FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            ChatRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;

        const row = rows.rows.items[0];
        const title = try self.decryptFromStorage(vault_mod.aad_chat_title, row.title);
        defer self.allocator.free(title);
        const total = try self.chatEventCount(id);

        var event_rows = ChatEventRows.init(self.allocator);
        defer event_rows.deinit();
        if (offset < total) {
            // One query's staged result caps at 8 MiB. 32 rows fit even at
            // the 256 KiB row cap, and the response budget below usually
            // ends a page earlier.
            const events_outcome = self.db.query(
                "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq >= ?2 ORDER BY seq LIMIT 32;",
                &.{ .{ .integer = id }, .{ .integer = offset } },
                &event_rows,
                ChatEventRows.collect,
            );
            if (events_outcome != .ok) return error.SqliteQueryFailed;
            if (event_rows.failed) return error.SqlitePageFailed;
        }

        const events_budget: usize = if (output.len > 8192)
            @min(chat_read_events_budget, output.len - 4096)
        else
            output.len / 2;

        var opened: std.ArrayList([]u8) = .empty;
        defer {
            for (opened.items) |item| self.allocator.free(item);
            opened.deinit(self.allocator);
        }

        var events_bytes: usize = 0;
        var next_seq: i64 = offset;
        for (event_rows.rows.items) |event_row| {
            var aad_buf: [80]u8 = undefined;
            const aad = chatEventAad(&aad_buf, id, event_row.seq);
            const plaintext = try self.decryptFromStorage(aad, event_row.event);
            const extra = plaintext.len + if (opened.items.len > 0) @as(usize, 1) else 0;
            if (opened.items.len > 0 and events_bytes + extra > events_budget) {
                self.allocator.free(plaintext);
                break;
            }
            opened.append(self.allocator, plaintext) catch |err| {
                self.allocator.free(plaintext);
                return err;
            };
            events_bytes += extra;
            next_seq = event_row.seq + 1;
        }
        const done = next_seq >= total;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"id\":");
        try writer.print("{d}", .{row.id});
        try writer.writeAll(",\"title\":");
        try writeJsonString(&writer, title);
        try writer.writeAll(",\"eveSessionId\":");
        if (row.eve_session_id.len == 0)
            try writer.writeAll("null")
        else
            try writeJsonString(&writer, row.eve_session_id);
        try writer.writeAll(",\"streamIndex\":");
        try writer.print("{d}", .{row.stream_index});
        try writer.writeAll(",\"model\":");
        try writeJsonString(&writer, row.model);
        try writer.writeAll(",\"thinking\":");
        try writeChatThinking(&writer, row.thinking);
        try writer.writeAll(",\"contextLength\":");
        try writeChatContextLength(&writer, row.context_length);
        try writer.writeAll(",\"createdAt\":");
        try writeJsonString(&writer, row.created_at);
        try writer.writeAll(",\"updatedAt\":");
        try writeJsonString(&writer, row.updated_at);
        try writer.writeAll(",\"eventFormat\":");
        try writer.print("{d}", .{row.event_format});
        try writer.writeAll(",\"events\":[");
        for (opened.items, 0..) |event, index| {
            if (index > 0) try writer.writeByte(',');
            try writer.writeAll(event);
        }
        try writer.writeAll("],\"nextSeq\":");
        try writer.print("{d}", .{next_seq});
        try writer.writeAll(",\"done\":");
        try writer.writeAll(if (done) "true" else "false");
        try writer.writeByte('}');
        return writer.buffered();
    }

    pub fn chatSave(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [128 * 1024]u8 = undefined;
        var used: usize = 0;
        const convert = jsonBool(payload, "convert") orelse false;
        const title = jsonString(payload, "title", &string_buf, &used) orelse
            if (convert) "" else return error.InvalidRequest;
        const chunk = jsonString(payload, "chunk", &string_buf, &used) orelse return error.InvalidRequest;
        const offset: usize = @intCast(jsonI64(payload, "offset") orelse 0);
        const done = jsonBool(payload, "done") orelse false;
        const stream_index = jsonI64(payload, "streamIndex") orelse 0;
        const new_row = jsonIsNull(payload, "id") or jsonRaw(payload, "id") == null;
        const id = if (new_row) 0 else jsonI64(payload, "id") orelse return error.InvalidRequest;
        const has_session = !(jsonIsNull(payload, "eveSessionId") or jsonRaw(payload, "eveSessionId") == null);
        const session_id = if (has_session)
            jsonString(payload, "eveSessionId", &string_buf, &used) orelse return error.InvalidRequest
        else
            "";
        const base_seq = jsonI64(payload, "baseSeq") orelse 0;
        defer if (done) self.resetPendingChatSave();
        const has_model = !(jsonIsNull(payload, "model") or jsonRaw(payload, "model") == null);
        const model = if (has_model)
            jsonString(payload, "model", &string_buf, &used) orelse return error.InvalidRequest
        else
            "";
        const thinking = try readChatThinking(payload);
        const context_length = jsonI64(payload, "contextLength");

        if (offset == 0) {
            if (base_seq < 0) return error.InvalidSaveChunk;
            if (new_row and base_seq != 0) return error.InvalidSaveChunk;
            // A conversion replaces every event of a chat that exists.
            if (convert and (new_row or base_seq != 0)) return error.InvalidSaveChunk;
            self.chat_save_events.clearRetainingCapacity();
            self.chat_save_title.clearRetainingCapacity();
            self.chat_save_session.clearRetainingCapacity();
            self.chat_save_model.clearRetainingCapacity();
            try self.chat_save_title.appendSlice(self.allocator, title);
            if (has_session) try self.chat_save_session.appendSlice(self.allocator, session_id);
            if (has_model) try self.chat_save_model.appendSlice(self.allocator, model);
            self.chat_save_thinking = thinking;
            self.chat_save_context_length = context_length;
            self.chat_save_active = true;
            self.chat_save_new = new_row;
            self.chat_save_convert = convert;
            self.chat_save_has_session = has_session;
            self.chat_save_id = id;
            self.chat_save_stream_index = stream_index;
            self.chat_save_base_seq = base_seq;
            self.chat_save_generation = self.chat_write_generation;
        } else if (self.chat_save_generation != self.chat_write_generation) {
            self.resetPendingChatSave();
            return error.InvalidSaveChunk;
        } else if (!self.chat_save_active or self.chat_save_new != new_row or self.chat_save_convert != convert or self.chat_save_id != id or offset != self.chat_save_events.items.len) {
            return error.InvalidSaveChunk;
        }

        try self.chat_save_events.appendSlice(self.allocator, chunk);
        if (!done) {
            var writer = std.Io.Writer.fixed(output);
            try writer.writeAll("{\"id\":");
            if (new_row) try writer.writeAll("null") else try writer.print("{d}", .{id});
            try writer.writeAll(",\"done\":false}");
            return writer.buffered();
        }

        const elements = try splitJsonArrayElements(self.allocator, self.chat_save_events.items);
        defer self.allocator.free(elements);
        // Reject before any write: an oversized event would store a row that
        // reads cannot page back, and checking up front keeps the save atomic.
        for (elements) |element| {
            if (element.len > chat_event_max_plaintext_bytes) return error.ChatEventTooLarge;
        }

        const written_id = if (self.chat_save_convert) blk: {
            try self.convertChatEvents(id, elements);
            break :blk id;
        } else if (new_row) blk: {
            const created_id = try self.insertChat(
                self.chat_save_title.items,
                if (self.chat_save_has_session) self.chat_save_session.items else null,
                self.chat_save_stream_index,
                self.chat_save_model.items,
                self.chat_save_thinking,
                self.chat_save_context_length,
            );
            try self.insertChatEventRange(created_id, 0, elements, &.{}, .saved);
            break :blk created_id;
        } else blk: {
            if (!try self.chatConversationExists(id)) return error.NotFound;
                try self.replaceChatTail(
                id,
                if (self.chat_save_has_session) self.chat_save_session.items else null,
                self.chat_save_stream_index,
                self.chat_save_model.items,
                self.chat_save_thinking,
                self.chat_save_context_length,
                self.chat_save_base_seq,
                elements,
            );
            break :blk id;
        };

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"id\":");
        try writer.print("{d}", .{written_id});
        try writer.writeAll("}");
        return writer.buffered();
    }

    /// Delete chat `id` and what Dream took from it. With `end_session`, the
    /// chat's eve session goes into `chat_session_end` in the same write, so
    /// it is ended later even when Chat's agent cannot hear about it now.
    pub fn chatDelete(self: *Store, payload: []const u8, output: []u8, session_id_buf: []u8, end_session: bool) !ChatDeleteResult {
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;

        var session_id: ?[]const u8 = null;
        var json_session: []const u8 = "";
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const lookup = self.db.query(
            "SELECT eve_session_id FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            ChatRows.collect,
        );
        if (lookup == .ok and !rows.failed and rows.rows.items.len > 0) {
            const stored = rows.rows.items[0].eve_session_id;
            if (stored.len > 0) {
                json_session = stored;
                if (stored.len <= session_id_buf.len) {
                    @memcpy(session_id_buf[0..stored.len], stored);
                    session_id = session_id_buf[0..stored.len];
                    json_session = session_id.?;
                }
            }
        }

        const outcome = self.db.exec(&.{
            .{
                .sql = "DELETE FROM chat_event WHERE conversation_id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM chat_index_skip WHERE conversation_id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM chat_index_state WHERE conversation_id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM chat_conversation WHERE id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM semantic_fact WHERE source_type = ?1 AND source_id = ?2;",
                .params = &.{ .{ .text = DreamSource.conversation.sqlName() }, .{ .integer = id } },
            },
            .{
                .sql = "DELETE FROM episodic_event WHERE source_type = ?1 AND source_id = ?2;",
                .params = &.{ .{ .text = DreamSource.conversation.sqlName() }, .{ .integer = id } },
            },
            .{
                .sql = "DELETE FROM dream_state WHERE source_type = ?1 AND source_id = ?2;",
                .params = &.{ .{ .text = DreamSource.conversation.sqlName() }, .{ .integer = id } },
            },
            .{
                .sql = delete_source_support_sql,
                .params = &.{ .{ .text = DreamSource.conversation.sqlName() }, .{ .integer = id } },
            },
            .{ .sql = delete_unsupported_lines_sql },
            .{
                .sql = delete_source_mentions_sql,
                .params = &.{ .{ .text = DreamSource.conversation.sqlName() }, .{ .integer = id } },
            },
            .{ .sql = delete_empty_topics_sql },
            .{ .sql = delete_orphan_notes_sql },
            .{
                .sql = "INSERT OR IGNORE INTO chat_session_end (session_id) SELECT ?1 WHERE ?2 = 1 AND length(?1) > 0;",
                .params = &.{ .{ .text = session_id orelse "" }, .{ .integer = @intFromBool(end_session) } },
            },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        self.clearTopicNames();
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ok\":true,\"eveSessionId\":");
        if (json_session.len == 0)
            try writer.writeAll("null")
        else
            try writeJsonString(&writer, json_session);
        try writer.writeByte('}');
        return .{ .json = writer.buffered(), .session_id = session_id };
    }

    /// The eve sessions of deleted chats still to end, oldest first, at most
    /// `max`. The caller owns the slice and each id.
    pub fn sessionsToEnd(self: *Store, allocator: std.mem.Allocator, max: usize) ![][]u8 {
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const lookup = self.db.query(
            "SELECT session_id AS eve_session_id FROM chat_session_end ORDER BY rowid LIMIT ?1;",
            &.{.{ .integer = @intCast(max) }},
            &rows,
            ChatRows.collect,
        );
        if (lookup != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        var ids = std.ArrayList([]u8).empty;
        errdefer {
            for (ids.items) |item| allocator.free(item);
            ids.deinit(allocator);
        }
        for (rows.rows.items) |row| {
            const copy = try allocator.dupe(u8, row.eve_session_id);
            ids.append(allocator, copy) catch |err| {
                allocator.free(copy);
                return err;
            };
        }
        return ids.toOwnedSlice(allocator);
    }

    /// Forget a session from `chat_session_end` once Chat's agent ended it.
    pub fn sessionEnded(self: *Store, session_id: []const u8) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "DELETE FROM chat_session_end WHERE session_id = ?1;",
            .params = &.{.{ .text = session_id }},
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// Every stored eve session id. Used to sweep orphaned workflow files.
    /// The caller owns the slice and each id.
    pub fn chatSessionIds(self: *Store, allocator: std.mem.Allocator) ![][]const u8 {
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const lookup = self.db.query(
            "SELECT eve_session_id FROM chat_conversation WHERE eve_session_id IS NOT NULL;",
            &.{},
            &rows,
            ChatRows.collect,
        );
        if (lookup != .ok or rows.failed) return error.SqliteReadFailed;

        var collected: std.ArrayList([]const u8) = .empty;
        errdefer {
            for (collected.items) |id| allocator.free(id);
            collected.deinit(allocator);
        }
        for (rows.rows.items) |row| {
            if (row.eve_session_id.len == 0) continue;
            const copy = try allocator.dupe(u8, row.eve_session_id);
            try collected.append(allocator, copy);
        }
        if (collected.items.len == 0) {
            collected.deinit(allocator);
            return &.{};
        }
        return collected.toOwnedSlice(allocator);
    }

    pub fn chatSavePrefs(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [512]u8 = undefined;
        var used: usize = 0;
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        const model = jsonString(payload, "model", &string_buf, &used) orelse return error.InvalidRequest;
        if (jsonRaw(payload, "thinking") == null) return error.InvalidRequest;
        const thinking = try readChatThinking(payload);

        if (!try self.chatConversationExists(id)) return error.NotFound;

        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE chat_conversation SET model = ?1, thinking = ?2 WHERE id = ?3;",
            .params = &.{
                .{ .text = model },
                chatThinkingValue(thinking),
                .{ .integer = id },
            },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ok\":true}");
        return writer.buffered();
    }

    pub fn chatRename(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [512]u8 = undefined;
        var used: usize = 0;
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        const title = jsonString(payload, "title", &string_buf, &used) orelse return error.InvalidRequest;

        if (!try self.chatConversationExists(id)) return error.NotFound;

        const stored_title = try self.encryptForStorage(vault_mod.aad_chat_title, title);
        defer self.allocator.free(stored_title);
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE chat_conversation SET title = ?1, title_locked = 1 WHERE id = ?2;",
            .params = &.{
                .{ .text = stored_title },
                .{ .integer = id },
            },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ok\":true}");
        return writer.buffered();
    }

    /// Write a Dream-generated title when the chat is not locked. Leaves
    /// `updated_at` alone so the sidebar order does not change. A locked
    /// row is a no-op.
    pub fn applyDreamChatTitle(self: *Store, id: i64, title: []const u8) !void {
        if (title.len == 0) return;
        const stored_title = try self.encryptForStorage(vault_mod.aad_chat_title, title);
        defer self.allocator.free(stored_title);
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE chat_conversation SET title = ?1 WHERE id = ?2 AND title_locked = 0;",
            .params = &.{
                .{ .text = stored_title },
                .{ .integer = id },
            },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    fn insertChat(
        self: *Store,
        title: []const u8,
        session_id: ?[]const u8,
        stream_index: i64,
        model: []const u8,
        thinking: ?bool,
        context_length: ?i64,
    ) !i64 {
        const stored_title = try self.encryptForStorage(vault_mod.aad_chat_title, title);
        defer self.allocator.free(stored_title);
        // The id comes from chat_id_counter, not from SQLite's MAX(id) + 1, so
        // it is never an id a deleted chat had. The insert moves the counter.
        const insert_outcome = self.db.exec(&.{.{
            .sql = "INSERT INTO chat_conversation (id, title, eve_session_id, stream_index, events, model, thinking, context_length) VALUES ((SELECT last_id + 1 FROM chat_id_counter WHERE slot = 1), ?1, ?2, ?3, '', ?4, ?5, ?6);",
            .params = &.{
                .{ .text = stored_title },
                if (session_id) |value| .{ .text = value } else .null_value,
                .{ .integer = stream_index },
                .{ .text = model },
                chatThinkingValue(thinking),
                chatContextLengthValue(context_length),
            },
        }});
        if (insert_outcome != .ok) return error.SqliteWriteFailed;

        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT last_id AS id FROM chat_id_counter WHERE slot = 1;",
            &.{},
            &rows,
            ChatRows.collect,
        );
        if (outcome != .ok or rows.failed or rows.rows.items.len == 0) return error.SqliteQueryFailed;
        return rows.rows.items[0].id;
    }

    fn chatConversationExists(self: *Store, id: i64) !bool {
        var rows = ChatRows.init(self.allocator);
        defer rows.deinit();
        const found = self.db.query(
            "SELECT id FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            ChatRows.collect,
        );
        if (found != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        return rows.rows.items.len > 0;
    }

    fn replaceChatTail(
        self: *Store,
        id: i64,
        session_id: ?[]const u8,
        stream_index: i64,
        model: []const u8,
        thinking: ?bool,
        context_length: ?i64,
        base_seq: i64,
        elements: []const []const u8,
    ) !void {
        const count = try self.chatEventCount(id);
        if (base_seq > count) return error.InvalidSaveChunk;

        const events_changed = base_seq < count or elements.len > 0;
        const update_params = [_]native_sdk.relational_store.Value{
            if (session_id) |value| .{ .text = value } else .null_value,
            .{ .integer = stream_index },
            .{ .text = model },
            chatThinkingValue(thinking),
            chatContextLengthValue(context_length),
            .{ .integer = id },
        };
        if (!events_changed) {
            const outcome = self.db.exec(&.{.{
                .sql = "UPDATE chat_conversation SET eve_session_id = ?1, stream_index = ?2, model = ?3, thinking = ?4, context_length = COALESCE(context_length, ?5) WHERE id = ?6;",
                .params = &update_params,
            }});
            if (outcome != .ok) return error.SqliteWriteFailed;
            return;
        }
        const delete_params = [_]native_sdk.relational_store.Value{
            .{ .integer = id },
            .{ .integer = base_seq },
        };
        const prefix = [_]native_sdk.relational_store.Statement{
            .{
                .sql = "UPDATE chat_conversation SET eve_session_id = ?1, stream_index = ?2, model = ?3, thinking = ?4, context_length = COALESCE(context_length, ?5), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?6;",
                .params = &update_params,
            },
            .{
                .sql = "DELETE FROM chat_event WHERE conversation_id = ?1 AND seq >= ?2;",
                .params = &delete_params,
            },
            // Index rows are keyed by seq, so the replaced events lose theirs.
            .{
                .sql = "DELETE FROM chat_embedding WHERE conversation_id = ?1 AND chunk_index >= ?2;",
                .params = &delete_params,
            },
            .{
                .sql = "DELETE FROM chat_index_skip WHERE conversation_id = ?1;",
                .params = &.{.{ .integer = id }},
            },
        };
        try self.insertChatEventRange(id, base_seq, elements, &prefix, .saved);
    }

    /// Replace every event of chat `id` with `elements`, the same transcript
    /// in eve's newer event format, and mark the chat converted. The chat
    /// keeps its `updated_at`, so the sidebar order and Dream's work stay.
    /// Each row's `saved_at` is the time eve recorded for its event, or none
    /// when eve recorded none, so a search by time still places old messages.
    /// Event numbers change, so the message index starts over for this chat.
    ///
    /// A long chat takes several writes. They go to `chat_event_convert`
    /// first, and one last write swaps them in, so a conversion that fails
    /// or stops partway leaves the chat's saved events and its format as
    /// they were, and the next pass tries again.
    fn convertChatEvents(self: *Store, id: i64, elements: []const []const u8) !void {
        const format = try self.chatEventFormat(id) orelse return error.NotFound;
        // A converted chat may hold turns saved since. Converting it again
        // would replace them with an older copy.
        if (format != legacy_event_format) return error.ChatConverted;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const stamps = try a.alloc(?[]const u8, elements.len);
        for (elements, stamps) |element, *stamp| stamp.* = try convertedEventStamp(a, element);

        const id_param = [_]native_sdk.relational_store.Value{.{ .integer = id }};
        // Rows a conversion that stopped partway left behind.
        const clear = [_]native_sdk.relational_store.Statement{
            .{ .sql = "DELETE FROM chat_event_convert WHERE conversation_id = ?1;", .params = &id_param },
        };
        errdefer _ = self.db.exec(&clear);
        try self.insertChatEventRange(id, 0, elements, &clear, .{ .staged = stamps });

        const swap = [_]native_sdk.relational_store.Statement{
            .{ .sql = "DELETE FROM chat_event WHERE conversation_id = ?1;", .params = &id_param },
            .{
                .sql = "INSERT INTO chat_event (conversation_id, seq, event, saved_at) SELECT conversation_id, seq, event, saved_at FROM chat_event_convert WHERE conversation_id = ?1 ORDER BY seq;",
                .params = &id_param,
            },
            clear[0],
            .{ .sql = "DELETE FROM chat_embedding WHERE conversation_id = ?1;", .params = &id_param },
            .{ .sql = "DELETE FROM chat_index_skip WHERE conversation_id = ?1;", .params = &id_param },
            .{ .sql = "DELETE FROM chat_index_state WHERE conversation_id = ?1;", .params = &id_param },
            .{ .sql = "UPDATE chat_conversation SET event_format = 27 WHERE id = ?1;", .params = &id_param },
        };
        if (self.db.exec(&swap) != .ok) return error.SqliteWriteFailed;
    }

    /// Clear rows a conversion left in `chat_event_convert` when the app
    /// stopped partway. Run at launch, before any conversion.
    pub fn clearStagedConversions(self: *Store) !void {
        if (self.db.exec(&.{.{ .sql = "DELETE FROM chat_event_convert;" }}) != .ok) return error.SqliteWriteFailed;
    }

    fn chatEventFormat(self: *Store, id: i64) !?i64 {
        var counts = CountRows{};
        const outcome = self.db.query(
            "SELECT event_format AS n FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        return if (counts.found) counts.value else null;
    }

    fn chatEventCount(self: *Store, conversation_id: i64) !i64 {
        var counts = CountRows{};
        const outcome = self.db.query(
            "SELECT COUNT(*) AS n FROM chat_event WHERE conversation_id = ?1;",
            &.{.{ .integer = conversation_id }},
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        return counts.value;
    }

    fn encryptChatEvent(self: *Store, conversation_id: i64, seq: i64, plaintext: []const u8) ![]u8 {
        var aad_buf: [80]u8 = undefined;
        const aad = chatEventAad(&aad_buf, conversation_id, seq);
        return self.encryptForStorage(aad, plaintext);
    }

    fn insertChatEventRange(
        self: *Store,
        conversation_id: i64,
        base_seq: i64,
        elements: []const []const u8,
        prefix: []const native_sdk.relational_store.Statement,
        target: ChatEventTarget,
    ) !void {
        const max_statements = native_sdk.relational_store.max_exec_statements;
        var index: usize = 0;
        var first = true;
        while (true) {
            if (!first and index >= elements.len) break;
            if (first and prefix.len == 0 and elements.len == 0) break;

            const reserved: usize = if (first) prefix.len else 0;
            var writes: std.ArrayList(ChatEventWrite) = .empty;
            defer {
                for (writes.items) |item| self.allocator.free(item.stored);
                writes.deinit(self.allocator);
            }

            var param_bytes: usize = 0;
            const insert_room = max_statements - reserved;
            while (index < elements.len and writes.items.len < insert_room) {
                const seq = base_seq + @as(i64, @intCast(index));
                const stored = try self.encryptChatEvent(conversation_id, seq, elements[index]);
                if (writes.items.len > 0 and param_bytes + stored.len > chat_event_insert_bytes) {
                    self.allocator.free(stored);
                    break;
                }
                const stamp: native_sdk.relational_store.Value = switch (target) {
                    .saved => .null_value,
                    .staged => |all| if (all[index]) |at| .{ .text = at } else .null_value,
                };
                writes.append(self.allocator, .{
                    .params = .{
                        .{ .integer = conversation_id },
                        .{ .integer = seq },
                        .{ .text = stored },
                        stamp,
                    },
                    .stored = stored,
                }) catch |err| {
                    self.allocator.free(stored);
                    return err;
                };
                param_bytes += stored.len;
                index += 1;
            }

            var statements: std.ArrayList(native_sdk.relational_store.Statement) = .empty;
            defer statements.deinit(self.allocator);
            if (first) try statements.appendSlice(self.allocator, prefix);
            for (writes.items) |*item| {
                try statements.append(self.allocator, switch (target) {
                    .saved => .{ .sql = chat_event_insert_sql, .params = item.params[0..3] },
                    .staged => .{ .sql = chat_event_stage_sql, .params = item.params[0..] },
                });
            }
            first = false;
            if (statements.items.len == 0) break;
            if (self.db.exec(statements.items) != .ok) return error.SqliteWriteFailed;
            if (index >= elements.len) break;
        }
    }

    /// Read one TEXT/BLOB column in byte slices that fit a query page.
    /// SQLite `substr` on a BLOB is 1-based and counts bytes, so we CAST first.
    fn loadStoredColumn(self: *Store, comptime table: []const u8, comptime column: []const u8, id: i64) ![]u8 {
        const length_sql = "SELECT length(CAST(" ++ column ++ " AS BLOB)) AS n FROM " ++ table ++ " WHERE id = ?1;";
        const slice_sql = "SELECT substr(CAST(" ++ column ++ " AS BLOB), ?2, ?3) AS chunk FROM " ++ table ++ " WHERE id = ?1;";

        var counts = CountRows{};
        const len_outcome = self.db.query(
            length_sql,
            &.{.{ .integer = id }},
            &counts,
            CountRows.collect,
        );
        if (len_outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        if (!counts.found) return error.NotFound;
        if (counts.value < 0) return error.SqlitePageFailed;
        const total: usize = @intCast(counts.value);
        if (total == 0) return self.allocator.dupe(u8, "");

        const stored = try self.allocator.alloc(u8, total);
        errdefer self.allocator.free(stored);
        var at: usize = 0;
        while (at < total) {
            const want: i64 = @intCast(@min(stored_column_read_bytes, total - at));
            const start: i64 = @intCast(at + 1);
            var slice = BlobSliceRows.init(self.allocator);
            defer slice.deinit();
            const outcome = self.db.query(
                slice_sql,
                &.{ .{ .integer = id }, .{ .integer = start }, .{ .integer = want } },
                &slice,
                BlobSliceRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (slice.failed) return error.SqlitePageFailed;
            if (slice.bytes.len == 0) return error.SqlitePageFailed;
            if (at + slice.bytes.len > stored.len) return error.SqlitePageFailed;
            @memcpy(stored[at .. at + slice.bytes.len], slice.bytes);
            at += slice.bytes.len;
        }
        if (at != total) return error.SqlitePageFailed;
        return stored;
    }

    pub fn save(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [128 * 1024]u8 = undefined;
        var used: usize = 0;
        const title = jsonString(payload, "title", &string_buf, &used) orelse return error.InvalidRequest;
        const date = jsonString(payload, "date", &string_buf, &used) orelse return error.InvalidRequest;
        const format = jsonString(payload, "format", &string_buf, &used) orelse return error.InvalidRequest;
        const chunk = jsonString(payload, "chunk", &string_buf, &used) orelse return error.InvalidRequest;
        const word_count = jsonI64(payload, "wordCount") orelse return error.InvalidRequest;
        const offset = std.math.cast(usize, jsonI64(payload, "offset") orelse 0) orelse return error.InvalidSaveChunk;
        const done = jsonBool(payload, "done") orelse false;
        defer if (done) self.resetPendingJournalSave();
        const new_entry = jsonIsNull(payload, "id") or jsonRaw(payload, "id") == null;
        const id = if (new_entry) 0 else jsonI64(payload, "id") orelse return error.InvalidRequest;

        if (offset == 0) {
            if (chunk.len > max_save_body_bytes) return error.TooLarge;
            self.clearSaveBody();
            self.save_active = true;
            self.save_new = new_entry;
            self.save_id = id;
            self.save_generation = self.journal_write_generation;
        } else {
            if (self.save_generation != self.journal_write_generation) {
                self.resetPendingJournalSave();
                return error.InvalidSaveChunk;
            }
            if (!self.save_active or self.save_new != new_entry or self.save_id != id or offset != self.save_body.items.len) {
                return error.InvalidSaveChunk;
            }
            if (self.save_body.items.len > max_save_body_bytes) return error.TooLarge;
            if (chunk.len > max_save_body_bytes - self.save_body.items.len) return error.TooLarge;
        }

        try self.save_body.appendSlice(self.allocator, chunk);
        if (!done) {
            var writer = std.Io.Writer.fixed(output);
            try writer.writeAll("{\"id\":");
            if (new_entry) try writer.writeAll("null") else try writer.print("{d}", .{id});
            try writer.writeAll(",\"done\":false}");
            return writer.buffered();
        }

        const body = self.save_body.items;
        const written_id = if (new_entry)
            try self.insertEntry(date, title, body, word_count, format)
        else blk: {
            try self.updateEntry(id, date, title, body, word_count, format);
            break :blk id;
        };

        var updated_rows = QueryRows.init(self.allocator);
        defer updated_rows.deinit();
        const updated_outcome = self.db.query(
            "SELECT updated_at FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = written_id }},
            &updated_rows,
            QueryRows.collect,
        );
        const updated_at = if (updated_outcome == .ok and !updated_rows.failed and updated_rows.rows.items.len > 0)
            updated_rows.rows.items[0].updated_at
        else
            "";

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"id\":");
        try writer.print("{d}", .{written_id});
        try writer.writeAll(",\"updatedAt\":");
        try writeJsonString(&writer, updated_at);
        try writer.writeByte('}');
        return writer.buffered();
    }

    pub fn delete(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        const outcome = self.db.exec(&.{
            .{
                .sql = "DELETE FROM entry_summary WHERE entry_id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM entry_embedding WHERE entry_id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM journal_entry WHERE id = ?1;",
                .params = &.{.{ .integer = id }},
            },
            .{
                .sql = "DELETE FROM semantic_fact WHERE source_type = ?1 AND source_id = ?2;",
                .params = &.{ .{ .text = DreamSource.entry.sqlName() }, .{ .integer = id } },
            },
            .{
                .sql = "DELETE FROM episodic_event WHERE source_type = ?1 AND source_id = ?2;",
                .params = &.{ .{ .text = DreamSource.entry.sqlName() }, .{ .integer = id } },
            },
            .{
                .sql = "DELETE FROM dream_state WHERE source_type = ?1 AND source_id = ?2;",
                .params = &.{ .{ .text = DreamSource.entry.sqlName() }, .{ .integer = id } },
            },
            .{
                .sql = delete_source_support_sql,
                .params = &.{ .{ .text = DreamSource.entry.sqlName() }, .{ .integer = id } },
            },
            .{ .sql = delete_unsupported_lines_sql },
            .{
                .sql = delete_source_mentions_sql,
                .params = &.{ .{ .text = DreamSource.entry.sqlName() }, .{ .integer = id } },
            },
            .{ .sql = delete_empty_topics_sql },
            .{ .sql = delete_orphan_notes_sql },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        self.clearTopicNames();

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ok\":true}");
        return writer.buffered();
    }

    /// Remove Chat transcripts and every memory before an off-mode build can
    /// resume a session that already recalled memory. Journal entries,
    /// embeddings, summaries, and journal Dream timestamps remain. Rebuild the file so
    /// deleted plaintext does not linger in free pages or the write-ahead log.
    pub fn disableMemoriesAndChats(self: *Store) !void {
        self.beginDataWipe(false, true);
        const outcome = self.db.exec(&.{
            .{ .sql = "DELETE FROM chat_event;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_skip;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_state;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_summary;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_conversation;", .params = &.{} },
            // The wipe deletes eve's workflow data too, sessions and all.
            .{ .sql = "DELETE FROM chat_session_end;", .params = &.{} },
            .{ .sql = "DELETE FROM semantic_fact;", .params = &.{} },
            .{ .sql = "DELETE FROM episodic_event;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line_source;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_note;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_mention;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_alias;", .params = &.{} },
            .{ .sql = "DELETE FROM topic;", .params = &.{} },
            .{ .sql = "DELETE FROM dream_state WHERE source_type = 'conversation';", .params = &.{} },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        try self.scrubStorage();
    }

    /// Move what a person kept of the old facts and events into Your notes, once,
    /// and delete the old rows. A memory build runs it on the loop thread after
    /// unlock, and never while the journal is securing.
    ///
    /// What moves is each row that is not hidden and that a person pinned, edited,
    /// or added. A row Dream wrote and nobody touched does not, and a hidden row,
    /// which is a memory the person deleted, is deleted with the rest and never
    /// comes back.
    ///
    /// - A profile sentence goes to the About you note as it reads.
    /// - A fact whose subject is a topic's name or other name, in the way the names
    ///   step matches them, goes to that topic's note as the fact. A hidden topic
    ///   does not take it.
    /// - Any other fact goes to the About you note as `<subject>: <fact>`.
    /// - An event goes to the About you note as `<day>: <event>`.
    ///
    /// Each line is added to the end of a note, after a blank line, so what a person
    /// wrote there stays.
    ///
    /// The notes and the record of the move are written in one exec, so a stop in
    /// the middle moves nothing, and a stop after it never moves a second time. More
    /// than `notes_per_move_exec` notes take more than one exec, and the record then
    /// holds the last note done. The old rows are deleted in a later exec. When the
    /// record says the move is done, a run only deletes what is left.
    pub fn moveMemoriesIntoNotes(self: *Store) !NotesMove {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const relational = native_sdk.relational_store;
        var moved: NotesMove = .{};

        var record = try self.queryGrid("SELECT value FROM app_setting WHERE key = ?1;", &.{.{ .text = notes_move_key }});
        defer record.deinit();
        const recorded: []const u8 = if (record.len() > 0) record.text(0, "value") else "";
        const finished = std.mem.eql(u8, recorded, notes_move_done);
        // The last note a stopped move finished. Notes go in order of topic id, and
        // About you, which is 0, first.
        var through: i64 = -1;
        if (!finished and recorded.len > 0) through = std.fmt.parseInt(i64, recorded, 10) catch -1;

        if (!finished) {
            const lines = try self.collectMovedLines(a);
            var targets = std.ArrayList(i64).empty;
            for (lines) |line| {
                if (line.target <= through) continue;
                if (std.mem.indexOfScalar(i64, targets.items, line.target) == null) try targets.append(a, line.target);
            }
            std.mem.sort(i64, targets.items, {}, std.sort.asc(i64));

            var at: usize = 0;
            while (true) {
                const batch = targets.items[at..@min(targets.items.len, at + notes_per_move_exec)];
                at += batch.len;
                const last = at >= targets.items.len;

                var statements = std.ArrayList(relational.Statement).empty;
                for (batch) |target| {
                    var note = std.ArrayList(u8).empty;
                    const existing = std.mem.trimEnd(u8, try self.topicNote(a, target), " \t\r\n");
                    try note.appendSlice(a, existing);
                    var added = std.ArrayList([]const u8).empty;
                    for (lines) |line| {
                        if (line.target != target) continue;
                        // The same line twice is kept once.
                        var repeated = false;
                        for (added.items) |earlier| {
                            if (std.mem.eql(u8, earlier, line.text)) repeated = true;
                        }
                        if (repeated) continue;
                        try added.append(a, line.text);
                        try note.appendSlice(a, if (added.items.len > 1) "\n" else if (existing.len > 0) "\n\n" else "");
                        try note.appendSlice(a, line.text);
                    }
                    var aad: [96]u8 = undefined;
                    try statements.append(a, .{
                        .sql = "INSERT INTO topic_note (topic_id, note, updated_at) VALUES (?1, ?2, " ++ now_sql ++ ") " ++
                            "ON CONFLICT(topic_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at;",
                        .params = try a.dupe(relational.Value, &.{
                            .{ .integer = target },
                            .{ .text = try self.sealIn(a, vault_mod.aadTopicNote(&aad, target), note.items) },
                        }),
                    });
                    moved.notes += 1;
                    moved.lines += added.items.len;
                }
                const progress: []const u8 = if (last) notes_move_done else try std.fmt.allocPrint(a, "{d}", .{batch[batch.len - 1]});
                try statements.append(a, .{
                    .sql = "INSERT INTO app_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value;",
                    .params = try a.dupe(relational.Value, &.{ .{ .text = notes_move_key }, .{ .text = progress } }),
                });
                if (self.db.exec(statements.items) != .ok) return error.SqliteWriteFailed;
                if (last) break;
            }
        }

        // The old rows go in a later exec. A stop before it leaves the record done,
        // so the next run only deletes.
        const left = try self.countDataRows("SELECT (SELECT count(*) FROM semantic_fact) + (SELECT count(*) FROM episodic_event) AS n;");
        if (left > 0) {
            const outcome = self.db.exec(&.{
                .{ .sql = "DELETE FROM semantic_fact;", .params = &.{} },
                .{ .sql = "DELETE FROM episodic_event;", .params = &.{} },
            });
            if (outcome != .ok) return error.SqliteWriteFailed;
            moved.deleted = @intCast(left);
        }
        return moved;
    }

    const MovedLine = struct { target: i64, text: []const u8 };

    /// The lines `moveMemoriesIntoNotes` adds, in order: sentences and facts by id, then
    /// events by id. Each has the topic whose note takes it, or 0 for About you.
    /// Lives in `a`.
    fn collectMovedLines(self: *Store, a: std.mem.Allocator) ![]MovedLine {
        const names = try self.topicNames();
        var lines = std.ArrayList(MovedLine).empty;
        const kept = "hidden = 0 AND (pinned = 1 OR length(origin_text) > 0 OR source_type = 'user')";

        var last_fact: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT id, kind, subject, fact FROM semantic_fact WHERE " ++ kept ++ " AND id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_fact }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "id");
                last_fact = id;
                var subject_aad: [80]u8 = undefined;
                var fact_aad: [80]u8 = undefined;
                const subject = std.mem.trim(u8, try self.openIn(a, vault_mod.aadSemanticSubject(&subject_aad, id), grid.text(row, "subject")), " \t\r\n");
                const fact = std.mem.trim(u8, try self.openIn(a, vault_mod.aadSemanticFact(&fact_aad, id), grid.text(row, "fact")), " \t\r\n");
                if (fact.len == 0) continue;
                if (std.mem.eql(u8, grid.text(row, "kind"), "profile")) {
                    try lines.append(a, .{ .target = 0, .text = fact });
                    continue;
                }
                const known = if (subject.len > 0) names.find(try topics_mod.normalizeName(a, subject)) else null;
                if (known) |topic| {
                    if (!topic.hidden) {
                        try lines.append(a, .{ .target = topic.id, .text = fact });
                        continue;
                    }
                }
                const text = if (subject.len > 0) try std.fmt.allocPrint(a, "{s}: {s}", .{ subject, fact }) else fact;
                try lines.append(a, .{ .target = 0, .text = text });
            }
        }

        var last_event: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT id, event, occurred_at FROM episodic_event WHERE " ++ kept ++ " AND id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_event }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "id");
                last_event = id;
                var aad: [80]u8 = undefined;
                const event = std.mem.trim(u8, try self.openIn(a, vault_mod.aadEpisodicEvent(&aad, id), grid.text(row, "event")), " \t\r\n");
                if (event.len == 0) continue;
                const day = std.mem.trim(u8, grid.text(row, "occurred_at"), " \t\r\n");
                try lines.append(a, .{
                    .target = 0,
                    .text = if (day.len > 0) try std.fmt.allocPrint(a, "{s}: {s}", .{ day, event }) else event,
                });
            }
        }
        return lines.items;
    }

    /// Mark every source as pending so names and About you lines are read after
    /// an enabled build returns. Existing journal indexes remain reusable because
    /// their own embedding and summary freshness checks are separate.
    pub fn refreshMemoryExtractions(self: *Store) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "DELETE FROM dream_state;",
            .params = &.{},
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    pub fn dataCounts(self: *Store, output: []u8) ![]const u8 {
        var rows = DataCountRows{};
        const outcome = self.db.query(
            \\SELECT
            \\  (SELECT count(*) FROM journal_entry) AS entries,
            \\  (SELECT count(*) FROM chat_conversation) AS conversations,
            \\  (SELECT count(*) FROM entry_embedding) +
            \\    (SELECT count(*) FROM entry_summary) +
            \\    (SELECT count(*) FROM chat_embedding) +
            \\    (SELECT count(*) FROM chat_summary) AS embeddings,
            \\  (SELECT count(*) FROM semantic_fact WHERE hidden = 0) +
            \\    (SELECT count(*) FROM episodic_event WHERE hidden = 0) +
            \\    (SELECT count(*) FROM topic WHERE hidden = 0) +
            \\    (SELECT count(*) FROM topic_line WHERE hidden = 0) +
            \\    (SELECT count(*) FROM topic_note) AS memories;
        ,
            &.{},
            &rows,
            DataCountRows.collect,
        );
        if (outcome != .ok or rows.failed or !rows.found) return error.SqliteQueryFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"entries\":");
        try writer.print("{d}", .{rows.entries});
        try writer.writeAll(",\"conversations\":");
        try writer.print("{d}", .{rows.conversations});
        try writer.writeAll(",\"embeddings\":");
        try writer.print("{d}", .{rows.embeddings});
        try writer.writeAll(",\"memories\":");
        try writer.print("{d}", .{rows.memories});
        try writer.writeByte('}');
        return writer.buffered();
    }

    /// Whether the journal holds any entry or chat. First-launch setup uses it
    /// to keep people who already use Sage out of setup. A new journal is
    /// empty, as migration 17 explains.
    pub fn hasEntriesOrChats(self: *Store) !bool {
        const found = try self.countDataRows(
            "SELECT EXISTS(SELECT 1 FROM journal_entry) OR EXISTS(SELECT 1 FROM chat_conversation) AS n;",
        );
        return found != 0;
    }

    pub fn countDataRows(self: *Store, sql: []const u8) !i64 {
        var rows = CountRows{};
        const outcome = self.db.query(sql, &.{}, &rows, CountRows.collect);
        if (outcome != .ok or rows.failed or !rows.found) return error.SqliteQueryFailed;
        return rows.value;
    }

    pub fn deleteEntries(self: *Store, output: []u8) ![]const u8 {
        self.beginDataWipe(true, false);
        const outcome = self.db.exec(&.{
            .{ .sql = "DELETE FROM entry_summary;", .params = &.{} },
            .{ .sql = "DELETE FROM entry_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM journal_entry;", .params = &.{} },
            .{ .sql = "DELETE FROM semantic_fact WHERE source_type = 'entry';", .params = &.{} },
            .{ .sql = "DELETE FROM episodic_event WHERE source_type = 'entry';", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line_source WHERE source_type = 'entry';", .params = &.{} },
            .{ .sql = delete_unsupported_lines_sql },
            .{ .sql = "DELETE FROM topic_mention WHERE source_type = 'entry';", .params = &.{} },
            .{ .sql = delete_empty_topics_sql },
            .{ .sql = delete_orphan_notes_sql },
            .{ .sql = "DELETE FROM dream_state WHERE source_type = 'entry';", .params = &.{} },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        return self.dataWipeResult(output);
    }

    pub fn deleteConversations(self: *Store, output: []u8) ![]const u8 {
        self.beginDataWipe(false, true);
        const outcome = self.db.exec(&.{
            .{ .sql = "DELETE FROM chat_event;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_skip;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_state;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_summary;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_conversation;", .params = &.{} },
            // The wipe deletes eve's workflow data too, sessions and all.
            .{ .sql = "DELETE FROM chat_session_end;", .params = &.{} },
            .{ .sql = "DELETE FROM semantic_fact WHERE source_type = 'conversation';", .params = &.{} },
            .{ .sql = "DELETE FROM episodic_event WHERE source_type = 'conversation';", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line_source WHERE source_type = 'conversation';", .params = &.{} },
            .{ .sql = delete_unsupported_lines_sql },
            .{ .sql = "DELETE FROM topic_mention WHERE source_type = 'conversation';", .params = &.{} },
            .{ .sql = delete_empty_topics_sql },
            .{ .sql = delete_orphan_notes_sql },
            .{ .sql = "DELETE FROM dream_state WHERE source_type = 'conversation';", .params = &.{} },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        return self.dataWipeResult(output);
    }

    pub fn deleteEmbeddings(self: *Store, output: []u8) ![]const u8 {
        self.beginDataWipe(false, false);
        const outcome = self.db.exec(&.{
            .{ .sql = "DELETE FROM entry_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM entry_summary;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_state;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_summary;", .params = &.{} },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        return self.dataWipeResult(output);
    }

    pub fn deleteMemories(self: *Store, output: []u8) ![]const u8 {
        self.beginDataWipe(false, false);
        const outcome = self.db.exec(&.{
            .{ .sql = "DELETE FROM semantic_fact;", .params = &.{} },
            .{ .sql = "DELETE FROM episodic_event;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line_source;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_note;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_mention;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_alias;", .params = &.{} },
            .{ .sql = "DELETE FROM topic;", .params = &.{} },
            .{ .sql = "DELETE FROM dream_state;", .params = &.{} },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        return self.dataWipeResult(output);
    }

    fn dataWipeResult(self: *Store, output: []u8) ![]const u8 {
        self.scrubStorage() catch {};

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ok\":true}");
        return writer.buffered();
    }

    /// Wipe journal entries, chats, embeddings, summaries, and dreamed
    /// memories. Lock and encryption rows in `app_setting` stay so the app
    /// does not reset. Extra Chat instructions in `agent_instruction` stay
    /// too. Rebuilds the file afterwards so deleted plaintext
    /// does not linger in free pages or the write-ahead log. A failed
    /// rebuild still reports ok; the rows are already gone.
    pub fn deleteAllData(self: *Store, output: []u8) ![]const u8 {
        self.beginDataWipe(true, true);
        const outcome = self.db.exec(&.{
            .{ .sql = "DELETE FROM chat_event;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_skip;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_index_state;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_summary;", .params = &.{} },
            .{ .sql = "DELETE FROM chat_conversation;", .params = &.{} },
            // The wipe deletes eve's workflow data too, sessions and all.
            .{ .sql = "DELETE FROM chat_session_end;", .params = &.{} },
            .{ .sql = "DELETE FROM entry_summary;", .params = &.{} },
            .{ .sql = "DELETE FROM entry_embedding;", .params = &.{} },
            .{ .sql = "DELETE FROM journal_entry;", .params = &.{} },
            .{ .sql = "DELETE FROM semantic_fact;", .params = &.{} },
            .{ .sql = "DELETE FROM episodic_event;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line_source;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_line;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_note;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_mention;", .params = &.{} },
            .{ .sql = "DELETE FROM topic_alias;", .params = &.{} },
            .{ .sql = "DELETE FROM topic;", .params = &.{} },
            .{ .sql = "DELETE FROM dream_state;", .params = &.{} },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
        return self.dataWipeResult(output);
    }

    /// Read the shipped Chat prompt plus any extra instructions from Settings.
    pub fn agentInstructionsGet(self: *Store, output: []u8) ![]const u8 {
        const user = try self.loadAgentUserInstruction();
        defer self.allocator.free(user);
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"builtin\":");
        try writeJsonStringStreaming(&writer, builtin_agent_instructions);
        try writer.writeAll(",\"user\":");
        try writeJsonStringStreaming(&writer, user);
        try writer.writeByte('}');
        return writer.buffered();
    }

    /// Write extra Chat instructions from Settings. Empty text deletes the row.
    pub fn agentInstructionsSave(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [agent_user_instruction_max_bytes + 64]u8 = undefined;
        var used: usize = 0;
        const user = jsonString(payload, "user", &string_buf, &used) orelse return error.InvalidRequest;
        if (user.len > agent_user_instruction_max_bytes) return error.TooLarge;
        if (user.len == 0) {
            const outcome = self.db.exec(&.{.{
                .sql = "DELETE FROM agent_instruction WHERE key = ?1;",
                .params = &.{.{ .text = agent_user_instruction_key }},
            }});
            if (outcome != .ok) return error.SqliteWriteFailed;
        } else {
            const stored = try self.encryptForStorage(vault_mod.aad_agent_user, user);
            defer self.allocator.free(stored);
            const outcome = self.db.exec(&.{.{
                .sql = "INSERT INTO agent_instruction (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value;",
                .params = &.{ .{ .text = agent_user_instruction_key }, .{ .text = stored } },
            }});
            if (outcome != .ok) return error.SqliteWriteFailed;
        }
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"ok\":true}");
        return writer.buffered();
    }

    /// Decrypted extra instructions for the Chat agent. Missing row is `""`.
    pub fn writeAgentUserInstructionsJson(self: *Store, writer: *std.Io.Writer) !void {
        const user = try self.loadAgentUserInstruction();
        defer self.allocator.free(user);
        try writer.writeAll("{\"user\":");
        try writeJsonStringStreaming(writer, user);
        try writer.writeByte('}');
    }

    fn loadAgentUserInstruction(self: *Store) ![]u8 {
        var rows = KvRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT key, value FROM agent_instruction WHERE key = ?1;",
            &.{.{ .text = agent_user_instruction_key }},
            &rows,
            KvRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return self.allocator.dupe(u8, "");
        return self.decryptFromStorage(vault_mod.aad_agent_user, rows.rows.items[0].value);
    }

    /// Load the raw body and format for a single entry, without chunking.
    /// Returns an owned slice (caller frees via the store's allocator).
    pub fn loadBody(self: *Store, id: i64) !struct { body: []u8, format: []u8 } {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT body_format FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;
        const row = rows.rows.items[0];
        const stored_body = try self.loadStoredColumn("journal_entry", "body", id);
        defer self.allocator.free(stored_body);
        const body = try self.decryptFromStorage(vault_mod.aad_entry_body, stored_body);
        errdefer self.allocator.free(body);
        const format = try self.allocator.dupe(u8, if (row.format.len > 0) row.format else "plain");
        return .{ .body = body, .format = format };
    }

    /// Decrypted id/date/title for every entry, oldest id first. Caller frees
    /// with `freeExportMeta`. Bodies are loaded separately via `loadBody` so a
    /// query page never holds the whole column.
    pub const ExportMeta = struct {
        date: []u8,
        id: i64,
        title: []u8,
    };

    pub fn listExportMeta(self: *Store) ![]ExportMeta {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date, title FROM journal_entry ORDER BY id ASC;",
            &.{},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        var collected: std.ArrayList(ExportMeta) = .empty;
        errdefer {
            for (collected.items) |item| {
                self.allocator.free(item.date);
                self.allocator.free(item.title);
            }
            collected.deinit(self.allocator);
        }

        for (rows.rows.items) |row| {
            const title = try self.decryptFromStorage(vault_mod.aad_entry_title, row.title);
            errdefer self.allocator.free(title);
            const date = try self.allocator.dupe(u8, row.date);
            errdefer self.allocator.free(date);
            try collected.append(self.allocator, .{ .date = date, .id = row.id, .title = title });
        }
        return collected.toOwnedSlice(self.allocator);
    }

    pub fn freeExportMeta(self: *Store, items: []ExportMeta) void {
        for (items) |item| {
            self.allocator.free(item.date);
            self.allocator.free(item.title);
        }
        self.allocator.free(items);
    }

    /// Replace all embeddings for an entry. The delete and the first inserts run
    /// in one `exec` call, which the store wraps in a single transaction, so the
    /// entry keeps its old embeddings unless the new ones commit. An entry with
    /// more chunks than one call holds writes the rest in further calls, and a
    /// failure in one of those removes the chunks written, so the entry reads as
    /// not embedded and is tried again. `vectors[i]` must be `f32` slices; they
    /// are serialized as little-endian bytes into BLOBs.
    pub fn replaceEmbeddings(
        self: *Store,
        entry_id: i64,
        chunks: []const []const u8,
        vectors: []const []const f32,
        model_name: []const u8,
    ) !void {
        if (chunks.len != vectors.len) return error.EmbeddingCountMismatch;
        const relational = native_sdk.relational_store;

        // Statements, params, and blobs must all outlive the exec call; an
        // arena frees them together afterwards.
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        // A call stays under the store's statement limit. The first one also
        // deletes, so it holds one chunk fewer.
        const per_call = relational.max_exec_statements - 1;
        var start: usize = 0;
        var first = true;
        while (first or start < chunks.len) {
            const room = if (first) per_call - 1 else per_call;
            const end = @min(chunks.len, start + room);
            var statements = std.ArrayList(relational.Statement).empty;
            if (first) {
                const delete_params = try a.alloc(relational.Value, 1);
                delete_params[0] = .{ .integer = entry_id };
                try statements.append(a, .{
                    .sql = "DELETE FROM entry_embedding WHERE entry_id = ?1;",
                    .params = delete_params,
                });
            }
            for (chunks[start..end], vectors[start..end], start..) |chunk_text, vec, index| {
                const stored_text = if (self.vault) |v|
                    try v.encryptField(a, vault_mod.aad_chunk_text, chunk_text)
                else
                    chunk_text;
                const params = try a.alloc(relational.Value, 5);
                params[0] = .{ .integer = entry_id };
                params[1] = .{ .integer = @as(i64, @intCast(index)) };
                params[2] = .{ .text = stored_text };
                params[3] = .{ .blob = try encodeVector(a, vec) };
                params[4] = .{ .text = model_name };
                try statements.append(a, .{
                    .sql = "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (?1, ?2, ?3, ?4, ?5);",
                    .params = params,
                });
            }
            if (self.db.exec(statements.items) != .ok) {
                if (!first) self.dropEntryEmbeddings(entry_id);
                return error.SqliteWriteFailed;
            }
            first = false;
            start = end;
        }
    }

    /// Remove an entry's chunk rows after a write that stopped partway.
    fn dropEntryEmbeddings(self: *Store, entry_id: i64) void {
        _ = self.db.exec(&.{.{
            .sql = "DELETE FROM entry_embedding WHERE entry_id = ?1;",
            .params = &.{.{ .integer = entry_id }},
        }});
    }

    /// Replace the summary row for an entry. The delete and insert run in
    /// one `exec` call, which the store wraps in a single transaction.
    /// `vector` is serialized as little-endian f32 bytes into a BLOB.
    pub fn replaceSummary(
        self: *Store,
        entry_id: i64,
        summary: []const u8,
        vector: []const f32,
        model_name: []const u8,
        embed_model: []const u8,
    ) !void {
        if (vector.len == 0) return error.InvalidEmbedding;
        const relational = native_sdk.relational_store;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        const blob = try a.alloc(u8, vector.len * @sizeOf(f32));
        for (vector, 0..) |val, vi| {
            const bits: u32 = @bitCast(val);
            std.mem.writeInt(u32, blob[vi * 4 ..][0..4], bits, .little);
        }
        const stored_summary = if (self.vault) |v|
            try v.encryptField(a, vault_mod.aad_entry_summary, summary)
        else
            summary;

        const delete_params = try a.alloc(relational.Value, 1);
        delete_params[0] = .{ .integer = entry_id };
        const insert_params = try a.alloc(relational.Value, 6);
        insert_params[0] = .{ .integer = entry_id };
        insert_params[1] = .{ .text = stored_summary };
        insert_params[2] = .{ .blob = blob };
        insert_params[3] = .{ .text = model_name };
        insert_params[4] = .{ .text = embed_model };
        // A new summary is embedded the way a query is now, so it is current.
        insert_params[5] = .{ .integer = summary_embed_version };

        const outcome = self.db.exec(&.{
            .{
                .sql = "DELETE FROM entry_summary WHERE entry_id = ?1;",
                .params = delete_params,
            },
            .{
                .sql = "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model, embed_version) VALUES (?1, ?2, ?3, ?4, ?5, ?6);",
                .params = insert_params,
            },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// A stored entry summary whose vector is from an older recipe.
    pub const SummaryReembed = struct {
        /// The decrypted summary, which is what gets embedded again.
        text: []u8,
        /// When the summary was written. The write checks it is still this.
        summarized_at: []u8,

        pub fn deinit(self: SummaryReembed, allocator: std.mem.Allocator) void {
            allocator.free(self.text);
            allocator.free(self.summarized_at);
        }
    };

    /// The summary of entry `entry_id` when its vector was made by an older
    /// recipe, so it needs embedding again. Null when the vector is current.
    /// `error.NotFound` when the entry has no summary. Caller frees the result.
    pub fn summaryToReembed(self: *Store, entry_id: i64) !?SummaryReembed {
        var rows = EmbeddingRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            \\SELECT entry_id AS id, summary AS chunk_text, summarized_at, embed_version
            \\FROM entry_summary
            \\WHERE entry_id = ?1;
        ,
            &.{.{ .integer = entry_id }},
            &rows,
            EmbeddingRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;
        const row = rows.rows.items[0];
        if (row.embed_version >= summary_embed_version) return null;
        const text = try self.decryptFromStorage(vault_mod.aad_entry_summary, row.chunk_text);
        errdefer self.allocator.free(text);
        return .{ .text = text, .summarized_at = try self.allocator.dupe(u8, row.summarized_at) };
    }

    /// Give entry `entry_id`'s summary a new vector and the current
    /// `summary_embed_version`. Nothing else about the row changes, and it is
    /// written only when the summary is still the one read at `summarized_at`.
    /// A Dream that wrote a newer summary in between has already given it a
    /// current vector, so this returns false and leaves it alone.
    pub fn updateSummaryEmbedding(
        self: *Store,
        entry_id: i64,
        summarized_at: []const u8,
        vector: []const f32,
        embed_model: []const u8,
    ) !bool {
        if (vector.len == 0) return error.InvalidEmbedding;
        var rows = EmbeddingRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT entry_id AS id, summarized_at, embed_version FROM entry_summary WHERE entry_id = ?1;",
            &.{.{ .integer = entry_id }},
            &rows,
            EmbeddingRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return false;
        if (!std.mem.eql(u8, rows.rows.items[0].summarized_at, summarized_at)) return false;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        // The loop thread is the only writer, so nothing changes between the
        // check above and this write. The same test in the statement keeps it
        // true if that ever stops being so.
        const written = self.db.exec(&.{.{
            .sql = "UPDATE entry_summary SET embedding = ?1, embed_model = ?2, embed_version = ?3 WHERE entry_id = ?4 AND summarized_at = ?5;",
            .params = &.{
                .{ .blob = try encodeVector(a, vector) },
                .{ .text = embed_model },
                .{ .integer = summary_embed_version },
                .{ .integer = entry_id },
                .{ .text = summarized_at },
            },
        }});
        if (written != .ok) return error.SqliteWriteFailed;
        return true;
    }

    pub fn replaceChatSummary(
        self: *Store,
        conversation_id: i64,
        summary: []const u8,
        vector: []const f32,
        model_name: []const u8,
        embed_model: []const u8,
    ) !void {
        if (vector.len == 0) return error.InvalidEmbedding;
        const relational = native_sdk.relational_store;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        const blob = try encodeVector(a, vector);
        var aad_buf: [80]u8 = undefined;
        const aad = vault_mod.aadChatSummary(&aad_buf, conversation_id);
        const stored_summary = if (self.vault) |v|
            try v.encryptField(a, aad, summary)
        else
            summary;

        const delete_params = try a.alloc(relational.Value, 1);
        delete_params[0] = .{ .integer = conversation_id };
        const insert_params = try a.alloc(relational.Value, 5);
        insert_params[0] = .{ .integer = conversation_id };
        insert_params[1] = .{ .text = stored_summary };
        insert_params[2] = .{ .blob = blob };
        insert_params[3] = .{ .text = model_name };
        insert_params[4] = .{ .text = embed_model };

        const outcome = self.db.exec(&.{
            .{
                .sql = "DELETE FROM chat_summary WHERE conversation_id = ?1;",
                .params = delete_params,
            },
            .{
                .sql = "INSERT INTO chat_summary (conversation_id, summary, embedding, model, embed_model) VALUES (?1, ?2, ?3, ?4, ?5);",
                .params = insert_params,
            },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// Replace this source's unpinned facts and events and mark it dreamed,
    /// in one transaction. Pinned and hidden rows stay. Profile facts whose
    /// trimmed text already exists (ignoring case) on another source, or
    /// earlier in this batch, are skipped. Extracted facts and events whose
    /// text matches a remaining pinned or hidden row for this source
    /// (current wording or origin_text) are skipped too. A missing source
    /// inserts nothing, so an in-flight Dream cannot recreate memories
    /// after the journal entry or chat is deleted.
    pub fn commitDreamMemory(
        self: *Store,
        source: DreamSource,
        source_id: i64,
        facts: []const NewFact,
        events: []const NewEvent,
        model_name: []const u8,
    ) !struct { facts: usize, events: usize } {
        if (!try self.sourceExists(source, source_id)) {
            return .{ .facts = 0, .events = 0 };
        }
        for (facts) |item| {
            if (std.mem.eql(u8, item.kind, "fact") and (item.embedding == null or item.embedding.?.len == 0))
                return error.InvalidEmbedding;
        }
        for (events) |item| {
            if (item.embedding.len == 0) return error.InvalidEmbedding;
        }

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        const existing_profile = try self.profileTextsExcluding(a, source, source_id);
        const skip_profile = try self.pinnedSemanticSkipTexts(a, source, source_id, "profile");
        const skip_facts = try self.pinnedSemanticSkipTexts(a, source, source_id, "fact");
        const skip_events = try self.pinnedEventSkipTexts(a, source, source_id);

        var kept_facts = std.ArrayList(NewFact).empty;
        for (facts) |item| {
            if (std.mem.eql(u8, item.kind, "profile") and
                (profileTextSeen(existing_profile, kept_facts.items, item.fact) or
                    memoryTextSeen(skip_profile, item.fact)))
            {
                continue;
            }
            if (std.mem.eql(u8, item.kind, "fact") and memoryTextSeen(skip_facts, item.fact)) {
                continue;
            }
            try kept_facts.append(a, item);
        }
        var kept_events = std.ArrayList(NewEvent).empty;
        for (events) |item| {
            if (memoryTextSeen(skip_events, item.event)) continue;
            try kept_events.append(a, item);
        }

        const relational = native_sdk.relational_store;
        const statement_count = 3 + kept_facts.items.len + kept_events.items.len;
        if (statement_count > relational.max_exec_statements) return error.TooManyChunks;

        const statements = try a.alloc(relational.Statement, statement_count);
        const source_name = source.sqlName();

        const delete_fact_params = try a.alloc(relational.Value, 2);
        delete_fact_params[0] = .{ .text = source_name };
        delete_fact_params[1] = .{ .integer = source_id };
        statements[0] = .{
            .sql = "DELETE FROM semantic_fact WHERE source_type = ?1 AND source_id = ?2 AND pinned = 0;",
            .params = delete_fact_params,
        };
        const delete_event_params = try a.alloc(relational.Value, 2);
        delete_event_params[0] = .{ .text = source_name };
        delete_event_params[1] = .{ .integer = source_id };
        statements[1] = .{
            .sql = "DELETE FROM episodic_event WHERE source_type = ?1 AND source_id = ?2 AND pinned = 0;",
            .params = delete_event_params,
        };

        var next_fact_id = try self.maxTableId("semantic_fact") + 1;
        var next_event_id = try self.maxTableId("episodic_event") + 1;
        var at: usize = 2;
        for (kept_facts.items) |item| {
            var subject_aad: [80]u8 = undefined;
            var fact_aad: [80]u8 = undefined;
            const stored_subject = if (self.vault) |v|
                try v.encryptField(a, vault_mod.aadSemanticSubject(&subject_aad, next_fact_id), item.subject)
            else
                item.subject;
            const stored_fact = if (self.vault) |v|
                try v.encryptField(a, vault_mod.aadSemanticFact(&fact_aad, next_fact_id), item.fact)
            else
                item.fact;
            const params = try a.alloc(relational.Value, 8);
            params[0] = .{ .integer = next_fact_id };
            params[1] = .{ .text = item.kind };
            params[2] = .{ .text = stored_subject };
            params[3] = .{ .text = stored_fact };
            params[4] = if (item.embedding) |vec|
                .{ .blob = try encodeVector(a, vec) }
            else
                .null_value;
            params[5] = .{ .text = source_name };
            params[6] = .{ .integer = source_id };
            params[7] = .{ .text = model_name };
            statements[at] = .{
                .sql = "INSERT INTO semantic_fact (id, kind, subject, fact, embedding, source_type, source_id, model, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, strftime('%Y-%m-%dT%H:%M:%fZ','now'));",
                .params = params,
            };
            at += 1;
            next_fact_id += 1;
        }
        for (kept_events.items) |item| {
            var aad_buf: [80]u8 = undefined;
            const stored_event = if (self.vault) |v|
                try v.encryptField(a, vault_mod.aadEpisodicEvent(&aad_buf, next_event_id), item.event)
            else
                item.event;
            const params = try a.alloc(relational.Value, 7);
            params[0] = .{ .integer = next_event_id };
            params[1] = .{ .text = stored_event };
            params[2] = .{ .text = item.occurred_at };
            params[3] = .{ .blob = try encodeVector(a, item.embedding) };
            params[4] = .{ .text = source_name };
            params[5] = .{ .integer = source_id };
            params[6] = .{ .text = model_name };
            statements[at] = .{
                .sql = "INSERT INTO episodic_event (id, event, occurred_at, embedding, source_type, source_id, model, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ','now'));",
                .params = params,
            };
            at += 1;
            next_event_id += 1;
        }

        const mark_params = try a.alloc(relational.Value, 2);
        mark_params[0] = .{ .text = source_name };
        mark_params[1] = .{ .integer = source_id };
        statements[at] = .{
            .sql = "INSERT INTO dream_state (source_type, source_id, dreamed_at) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(source_type, source_id) DO UPDATE SET dreamed_at = excluded.dreamed_at;",
            .params = mark_params,
        };

        const outcome = self.db.exec(statements);
        if (outcome != .ok) return error.SqliteWriteFailed;
        return .{ .facts = kept_facts.items.len, .events = kept_events.items.len };
    }

    fn profileTextsExcluding(
        self: *Store,
        allocator: std.mem.Allocator,
        source: DreamSource,
        source_id: i64,
    ) ![][]const u8 {
        var texts = std.ArrayList([]const u8).empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, fact FROM semantic_fact
                \\WHERE kind = 'profile' AND id > ?1
                \\  AND NOT (source_type = ?2 AND source_id = ?3)
                \\ORDER BY id
                \\LIMIT ?4;
            ,
                &.{
                    .{ .integer = last_id },
                    .{ .text = source.sqlName() },
                    .{ .integer = source_id },
                    .{ .integer = page_size },
                },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                var fact_aad: [80]u8 = undefined;
                const fact = try self.decryptFromStorage(vault_mod.aadSemanticFact(&fact_aad, row.id), row.fact);
                defer self.allocator.free(fact);
                try texts.append(allocator, try allocator.dupe(u8, fact));
            }
        }
        return texts.toOwnedSlice(allocator);
    }

    fn pinnedSemanticSkipTexts(
        self: *Store,
        allocator: std.mem.Allocator,
        source: DreamSource,
        source_id: i64,
        kind: []const u8,
    ) ![][]const u8 {
        var texts = std.ArrayList([]const u8).empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, fact, origin_text FROM semantic_fact
                \\WHERE kind = ?1 AND source_type = ?2 AND source_id = ?3
                \\  AND pinned = 1 AND id > ?4
                \\ORDER BY id
                \\LIMIT ?5;
            ,
                &.{
                    .{ .text = kind },
                    .{ .text = source.sqlName() },
                    .{ .integer = source_id },
                    .{ .integer = last_id },
                    .{ .integer = page_size },
                },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                try appendSkipText(self, allocator, &texts, vault_mod.aadSemanticFact, row.id, row.fact);
                if (row.origin_text.len > 0) {
                    try appendSkipText(self, allocator, &texts, vault_mod.aadSemanticOrigin, row.id, row.origin_text);
                }
            }
        }
        return texts.toOwnedSlice(allocator);
    }

    fn pinnedEventSkipTexts(
        self: *Store,
        allocator: std.mem.Allocator,
        source: DreamSource,
        source_id: i64,
    ) ![][]const u8 {
        var texts = std.ArrayList([]const u8).empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, event AS fact, origin_text FROM episodic_event
                \\WHERE source_type = ?1 AND source_id = ?2 AND pinned = 1 AND id > ?3
                \\ORDER BY id
                \\LIMIT ?4;
            ,
                &.{
                    .{ .text = source.sqlName() },
                    .{ .integer = source_id },
                    .{ .integer = last_id },
                    .{ .integer = page_size },
                },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                try appendSkipText(self, allocator, &texts, vault_mod.aadEpisodicEvent, row.id, row.fact);
                if (row.origin_text.len > 0) {
                    try appendSkipText(self, allocator, &texts, vault_mod.aadEpisodicOrigin, row.id, row.origin_text);
                }
            }
        }
        return texts.toOwnedSlice(allocator);
    }

    fn appendSkipText(
        self: *Store,
        allocator: std.mem.Allocator,
        texts: *std.ArrayList([]const u8),
        comptime aadFn: fn ([]u8, i64) []u8,
        id: i64,
        stored: []const u8,
    ) !void {
        var aad_buf: [80]u8 = undefined;
        const text = try self.decryptFromStorage(aadFn(&aad_buf, id), stored);
        defer self.allocator.free(text);
        try texts.append(allocator, try allocator.dupe(u8, text));
    }

    pub fn sourceExists(self: *Store, source: DreamSource, source_id: i64) !bool {
        const sql = switch (source) {
            .entry => "SELECT id AS n FROM journal_entry WHERE id = ?1;",
            .conversation => "SELECT id AS n FROM chat_conversation WHERE id = ?1;",
        };
        return self.idMatches(sql, source_id);
    }

    pub fn markDreamed(self: *Store, source: DreamSource, source_id: i64) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "INSERT INTO dream_state (source_type, source_id, dreamed_at) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(source_type, source_id) DO UPDATE SET dreamed_at = excluded.dreamed_at;",
            .params = &.{ .{ .text = source.sqlName() }, .{ .integer = source_id } },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// The `updated_at` of an entry or chat. A Dream job reads it before it loads
    /// the source's text and gives it back to `replaceMentions`, which drops the
    /// job's names if a save has moved it since. `error.NotFound` when the source
    /// is gone. Caller frees the slice via the store allocator.
    pub fn sourceUpdatedAt(self: *Store, source: DreamSource, source_id: i64) ![]u8 {
        var rows = KvRows.init(self.allocator);
        defer rows.deinit();
        const sql = switch (source) {
            .entry => "SELECT 'updated_at' AS key, updated_at AS value FROM journal_entry WHERE id = ?1;",
            .conversation => "SELECT 'updated_at' AS key, updated_at AS value FROM chat_conversation WHERE id = ?1;",
        };
        const outcome = self.db.query(sql, &.{.{ .integer = source_id }}, &rows, KvRows.collect);
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;
        return self.allocator.dupe(u8, rows.rows.items[0].value);
    }

    /// Put a source back to unread by the names step, so it is pending for the
    /// next Dream. The source's other Dream state stays.
    pub fn resetScan(self: *Store, source: DreamSource, source_id: i64) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE dream_state SET scan_version = 0 WHERE source_type = ?1 AND source_id = ?2;",
            .params = &.{ .{ .text = source.sqlName() }, .{ .integer = source_id } },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// Record which topics an entry or chat names, in place of what it named
    /// before. In one write, this:
    ///
    /// - deletes the source's mentions,
    /// - creates a topic for each name no topic has, with the other names the
    ///   text gives it, under the rules in `topics.plan`,
    /// - records a mention of each topic, on `mentioned_on`,
    /// - marks the source read by the names step, and
    /// - deletes each Dream topic that no source mentions now, unless it is
    ///   pinned or hidden.
    ///
    /// `expected_updated_at` is the source's `updated_at` from when its job
    /// started. If a save has moved it, or the source is gone, nothing is written
    /// and the answer is `.stale`, so the source stays pending. A name of a hidden
    /// topic adds no mention and no topic. Only the loop thread calls this.
    pub fn replaceMentions(
        self: *Store,
        source: DreamSource,
        source_id: i64,
        expected_updated_at: []const u8,
        mentioned_on: []const u8,
        names: []const topics_mod.FoundName,
    ) !MentionWrite {
        const current = self.sourceUpdatedAt(source, source_id) catch |err| switch (err) {
            error.NotFound => return .stale,
            else => return err,
        };
        defer self.allocator.free(current);
        if (!std.mem.eql(u8, current, expected_updated_at)) return .stale;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const relational = native_sdk.relational_store;

        const cache = try self.topicNames();
        const plan = try topics_mod.plan(a, cache, names);

        const first_topic_id = try self.topicLastId() + 1;
        var next_alias_id = try self.maxTableId("topic_alias") + 1;
        const source_name = source.sqlName();

        var statements = std.ArrayList(relational.Statement).empty;
        // What this source says on a topic's page is read again, so its support
        // goes first, and a line nothing else supports goes with it. What it says
        // about you is the About you step's to read again, not this one's.
        try statements.append(a, .{
            .sql = delete_source_topic_support_sql,
            .params = try a.dupe(relational.Value, &.{ .{ .text = source_name }, .{ .integer = source_id } }),
        });
        try statements.append(a, .{ .sql = delete_unsupported_lines_sql });
        try statements.append(a, .{
            .sql = delete_source_mentions_sql,
            .params = try a.dupe(relational.Value, &.{ .{ .text = source_name }, .{ .integer = source_id } }),
        });

        // New topics, a multi-row insert at a time. A statement binds at most
        // `max_parameters` values, so 21 rows of 3.
        var at: usize = 0;
        while (at < plan.new_topics.len) {
            const count: usize = @min(topic_rows_per_statement, plan.new_topics.len - at);
            const params = try a.alloc(relational.Value, count * 3);
            for (plan.new_topics[at..][0..count], 0..) |topic, row| {
                const id = first_topic_id + @as(i64, @intCast(at + row));
                var aad_buf: [80]u8 = undefined;
                const stored_name = if (self.vault) |v|
                    try v.encryptField(a, vault_mod.aadTopicName(&aad_buf, id), topic.name)
                else
                    topic.name;
                params[row * 3] = .{ .integer = id };
                params[row * 3 + 1] = .{ .text = topic.kind.sqlName() };
                params[row * 3 + 2] = .{ .text = stored_name };
            }
            try statements.append(a, .{
                .sql = try valuesInsertSql(
                    a,
                    "INSERT INTO topic (id, kind, name, origin, changed_at, created_at) SELECT column1, column2, column3, 'dream', " ++
                        "strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM (VALUES ",
                    count,
                    3,
                    1,
                ),
                .params = params,
            });
            at += count;
        }

        // Their other names.
        const AliasRow = struct { topic_id: i64, text: []const u8 };
        var alias_rows = std.ArrayList(AliasRow).empty;
        for (plan.new_topics, 0..) |topic, index| {
            for (topic.aliases.items) |alias| {
                try alias_rows.append(a, .{ .topic_id = first_topic_id + @as(i64, @intCast(index)), .text = alias });
            }
        }
        at = 0;
        while (at < alias_rows.items.len) {
            const count: usize = @min(topic_rows_per_statement, alias_rows.items.len - at);
            const params = try a.alloc(relational.Value, count * 3);
            for (alias_rows.items[at..][0..count], 0..) |row_data, row| {
                var aad_buf: [80]u8 = undefined;
                const stored_alias = if (self.vault) |v|
                    try v.encryptField(a, vault_mod.aadTopicAlias(&aad_buf, next_alias_id), row_data.text)
                else
                    row_data.text;
                params[row * 3] = .{ .integer = next_alias_id };
                params[row * 3 + 1] = .{ .integer = row_data.topic_id };
                params[row * 3 + 2] = .{ .text = stored_alias };
                next_alias_id += 1;
            }
            try statements.append(a, .{
                .sql = try valuesInsertSql(
                    a,
                    "INSERT INTO topic_alias (id, topic_id, alias, origin) SELECT column1, column2, column3, 'dream' FROM (VALUES ",
                    count,
                    3,
                    1,
                ),
                .params = params,
            });
            at += count;
        }

        // The mentions. Three values are shared by every row.
        at = 0;
        while (at < plan.targets.len) {
            const count: usize = @min(mention_rows_per_statement, plan.targets.len - at);
            const params = try a.alloc(relational.Value, 3 + count);
            params[0] = .{ .text = source_name };
            params[1] = .{ .integer = source_id };
            params[2] = .{ .text = mentioned_on };
            for (plan.targets[at..][0..count], 0..) |target, row| {
                params[3 + row] = .{ .integer = switch (target) {
                    .existing => |id| id,
                    .created => |index| first_topic_id + @as(i64, @intCast(index)),
                } };
            }
            try statements.append(a, .{
                .sql = try valuesInsertSql(
                    a,
                    "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) SELECT column1, ?1, ?2, ?3 FROM (VALUES ",
                    count,
                    1,
                    4,
                ),
                .params = params,
            });
            at += count;
        }

        try statements.append(a, .{
            .sql = "INSERT INTO dream_state (source_type, source_id, dreamed_at, scan_version) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?3) " ++
                "ON CONFLICT(source_type, source_id) DO UPDATE SET scan_version = excluded.scan_version;",
            .params = try a.dupe(relational.Value, &.{ .{ .text = source_name }, .{ .integer = source_id }, .{ .integer = topics_mod.names_version } }),
        });
        try statements.append(a, .{ .sql = delete_empty_topics_sql });
        try statements.append(a, .{ .sql = delete_orphan_notes_sql });

        if (statements.items.len > relational.max_exec_statements) return error.TooManyChunks;
        const outcome = self.db.exec(statements.items);
        // The write may have added or removed topics, and the cache is stale
        // either way.
        self.clearTopicNames();
        if (outcome != .ok) return error.SqliteWriteFailed;
        return .written;
    }

    /// The decrypted names of every topic, built on first use.
    fn topicNames(self: *Store) !*const topics_mod.NameCache {
        if (self.topic_names) |*cache| return cache;
        var cache = topics_mod.NameCache.init(self.allocator);
        errdefer cache.deinit();
        try self.fillTopicNames(&cache, false);
        try self.fillTopicNames(&cache, true);
        self.topic_names = cache;
        return &self.topic_names.?;
    }

    /// Read every topic name, or every other name, into `cache`, a page at a
    /// time. A topic's names go in before any other name, so a name wins over an
    /// other name that spells the same.
    fn fillTopicNames(self: *Store, cache: *topics_mod.NameCache, comptime aliases: bool) !void {
        const sql = if (aliases)
            "SELECT topic_alias.id AS id, topic_alias.topic_id AS topic_id, topic_alias.alias AS text, topic.hidden AS hidden " ++
                "FROM topic_alias JOIN topic ON topic.id = topic_alias.topic_id WHERE topic_alias.id > ?1 ORDER BY topic_alias.id LIMIT ?2;"
        else
            "SELECT id, id AS topic_id, name AS text, hidden FROM topic WHERE id > ?1 ORDER BY id LIMIT ?2;";
        var last_id: i64 = 0;
        while (true) {
            var rows = TopicNameRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(sql, &.{ .{ .integer = last_id }, .{ .integer = topic_name_page_rows } }, &rows, TopicNameRows.collect);
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                var aad_buf: [80]u8 = undefined;
                const aad = if (aliases) vault_mod.aadTopicAlias(&aad_buf, row.id) else vault_mod.aadTopicName(&aad_buf, row.id);
                const name = try self.decryptFromStorage(aad, row.text);
                defer self.allocator.free(name);
                try cache.put(name, row.topic_id, row.hidden != 0);
            }
        }
    }

    /// The highest topic id Sage has given out, which no topic is given again.
    pub fn topicLastId(self: *Store) !i64 {
        return self.countDataRows("SELECT last_id AS n FROM topic_id_counter WHERE slot = 1;");
    }

    // --- Lines on topic pages and on About you ---

    fn sealIn(self: *Store, a: std.mem.Allocator, aad: []const u8, plaintext: []const u8) ![]const u8 {
        if (self.vault) |v| return v.encryptField(a, aad, plaintext);
        return a.dupe(u8, plaintext);
    }

    fn openIn(self: *Store, a: std.mem.Allocator, aad: []const u8, stored: []const u8) ![]const u8 {
        if (self.vault) |v| return v.decryptField(a, aad, stored);
        return a.dupe(u8, stored);
    }

    fn queryGrid(self: *Store, sql: []const u8, params: []const native_sdk.relational_store.Value) !Grid {
        var grid = Grid.init(self.allocator);
        errdefer grid.deinit();
        const outcome = self.db.query(sql, params, &grid, Grid.collect);
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (grid.failed) return error.SqlitePageFailed;
        return grid;
    }

    /// Every line of a topic, or of About you when `topic_id` is null, hidden ones
    /// too, with its text opened, a page at a time. Lives in `a`.
    fn loadExistingLines(self: *Store, a: std.mem.Allocator, topic_id: ?i64) ![]topics_mod.ExistingLine {
        var out = std.ArrayList(topics_mod.ExistingLine).empty;
        var last_id: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT id, text, origin, pinned, origin_text, hidden FROM topic_line WHERE topic_id IS ?1 AND id > ?2 ORDER BY id LIMIT 32;",
                &.{ topicParam(topic_id), .{ .integer = last_id } },
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "id");
                last_id = id;
                var aad: [96]u8 = undefined;
                const text = try self.openIn(a, vault_mod.aadTopicLineText(&aad, id), grid.text(row, "text"));
                var origin: []const u8 = "";
                const stored_origin = grid.text(row, "origin_text");
                if (stored_origin.len > 0) {
                    var origin_aad: [96]u8 = undefined;
                    origin = try self.openIn(a, vault_mod.aadTopicLineOrigin(&origin_aad, id), stored_origin);
                }
                try out.append(a, .{
                    .id = id,
                    .hidden = grid.int(row, "hidden") != 0,
                    .text = text,
                    .origin_text = origin,
                    .plain = std.mem.eql(u8, grid.text(row, "origin"), "dream") and grid.int(row, "pinned") == 0,
                });
            }
        }
        return out.toOwnedSlice(a);
    }

    /// Replace what one source says on a topic's page, or on About you, with
    /// `candidates`, which have passed `topics.parseQuotes`: the user's own
    /// sentences, word for word, with their vectors. In one write, this:
    ///
    /// - deletes the source's support for the scope's lines,
    /// - adds the source and its day as support to each existing line whose
    ///   sentence a candidate repeats, under `topics.planMerge`, and inserts the
    ///   rest as new lines with this source as their only support. The sentence
    ///   is also stored as the quote of the support, so the two are the same,
    /// - drops a candidate that repeats a hidden line,
    /// - deletes each Dream line left with no support, unless it is pinned or
    ///   hidden, and
    /// - marks the mention, or the source's About you step, as read.
    ///
    /// A new About you line is a suggestion, which Chat does not read until a
    /// person adds it. Nothing is written, and the answer is `.stale`, when the
    /// source was saved or deleted since `expected_updated_at`, or the topic was
    /// edited (its `version` moved), hidden, deleted, or no longer mentioned by
    /// the source. Only the loop thread calls this.
    pub fn replaceLines(
        self: *Store,
        scope: LineScope,
        source: DreamSource,
        source_id: i64,
        expected_updated_at: []const u8,
        candidates: []const LineCandidate,
    ) !LineWrite {
        const current = self.sourceUpdatedAt(source, source_id) catch |err| switch (err) {
            error.NotFound => return .{ .outcome = .stale },
            else => return err,
        };
        defer self.allocator.free(current);
        if (!std.mem.eql(u8, current, expected_updated_at)) return .{ .outcome = .stale };

        const source_name = source.sqlName();
        if (scope == .topic) {
            var topic = try self.queryGrid(
                "SELECT version, hidden FROM topic WHERE id = ?1;",
                &.{.{ .integer = scope.topic.id }},
            );
            defer topic.deinit();
            if (topic.len() == 0 or topic.int(0, "hidden") != 0 or topic.int(0, "version") != scope.topic.version) {
                return .{ .outcome = .stale };
            }
            var mention = try self.queryGrid(
                "SELECT 1 AS n FROM topic_mention WHERE topic_id = ?1 AND source_type = ?2 AND source_id = ?3;",
                &.{ .{ .integer = scope.topic.id }, .{ .text = source_name }, .{ .integer = source_id } },
            );
            defer mention.deinit();
            if (mention.len() == 0) return .{ .outcome = .stale };
        }

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const relational = native_sdk.relational_store;
        const topic_id: ?i64 = switch (scope) {
            .about => null,
            .topic => |topic| topic.id,
        };

        const existing = try self.loadExistingLines(a, topic_id);
        const fresh = try a.alloc([]const u8, candidates.len);
        for (candidates, fresh) |candidate, *slot| slot.* = candidate.text;
        const actions = try topics_mod.planMerge(a, existing, fresh);

        var statements = std.ArrayList(relational.Statement).empty;
        try statements.append(a, .{
            .sql = "DELETE FROM topic_line_source WHERE source_type = ?1 AND source_id = ?2 AND line_id IN " ++
                "(SELECT id FROM topic_line WHERE topic_id IS ?3);",
            .params = try a.dupe(relational.Value, &.{ .{ .text = source_name }, .{ .integer = source_id }, topicParam(topic_id) }),
        });

        var next_id = try self.maxTableId("topic_line") + 1;
        var written: LineWrite = .{ .outcome = .written };
        for (candidates, actions) |candidate, action| {
            var line_id: i64 = 0;
            switch (action) {
                .drop => continue,
                .support => |existing_id| {
                    line_id = existing_id;
                    written.supported += 1;
                },
                .insert => {
                    line_id = next_id;
                    next_id += 1;
                    var aad: [96]u8 = undefined;
                    try statements.append(a, .{
                        .sql = "INSERT INTO topic_line (id, topic_id, text, embedding, origin) VALUES (?1, ?2, ?3, ?4, 'dream');",
                        .params = try a.dupe(relational.Value, &.{
                            .{ .integer = line_id },
                            topicParam(topic_id),
                            .{ .text = try self.sealIn(a, vault_mod.aadTopicLineText(&aad, line_id), candidate.text) },
                            .{ .blob = try encodeVector(a, candidate.vector) },
                        }),
                    });
                    written.inserted += 1;
                },
            }
            var quote_aad: [160]u8 = undefined;
            try statements.append(a, .{
                .sql = "INSERT OR IGNORE INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES (?1, ?2, ?3, ?4, ?5);",
                .params = try a.dupe(relational.Value, &.{
                    .{ .integer = line_id },
                    .{ .text = source_name },
                    .{ .integer = source_id },
                    .{ .text = candidate.said_on },
                    .{ .text = try self.sealIn(a, vault_mod.aadTopicLineQuote(&quote_aad, line_id, source_name, source_id), candidate.text) },
                }),
            });
        }
        try statements.append(a, .{ .sql = delete_unsupported_lines_sql });
        switch (scope) {
            .topic => |topic| try statements.append(a, .{
                .sql = "UPDATE topic_mention SET lines_at = " ++ now_sql ++ " WHERE topic_id = ?1 AND source_type = ?2 AND source_id = ?3;",
                .params = try a.dupe(relational.Value, &.{ .{ .integer = topic.id }, .{ .text = source_name }, .{ .integer = source_id } }),
            }),
            .about => try statements.append(a, .{
                .sql = "UPDATE dream_state SET about_version = ?3 WHERE source_type = ?1 AND source_id = ?2;",
                .params = try a.dupe(relational.Value, &.{ .{ .text = source_name }, .{ .integer = source_id }, .{ .integer = topics_mod.about_version } }),
            }),
        }

        if (statements.items.len > relational.max_exec_statements) return error.TooManyChunks;
        if (self.db.exec(statements.items) != .ok) return error.SqliteWriteFailed;
        return written;
    }

    /// Put a source back to unread by the About you step, so it is pending for the
    /// next Dream. The source's other Dream state stays.
    pub fn resetAbout(self: *Store, source: DreamSource, source_id: i64) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE dream_state SET about_version = 0 WHERE source_type = ?1 AND source_id = ?2;",
            .params = &.{ .{ .text = source.sqlName() }, .{ .integer = source_id } },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// Put a mention back to unread by the lines step, so it is pending for the
    /// next Dream.
    pub fn resetLines(self: *Store, item: LineItem) !void {
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE topic_mention SET lines_at = NULL WHERE topic_id = ?1 AND source_type = ?2 AND source_id = ?3;",
            .params = &.{ .{ .integer = item.topic_id }, .{ .text = item.source.sqlName() }, .{ .integer = item.id } },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// The mentions whose lines are due, `dream_pending_limit` at a time, ordered
    /// by topic, then entries before chats. A mention is due when its topic has a
    /// page, which is a topic that is not hidden and is mentioned by
    /// `topics.page_min_sources` sources or is pinned, and its excerpt has not been
    /// turned into lines since the source was saved. A mention whose source still
    /// waits on the names step is not due, because that step replaces it. It is
    /// always empty when `memory` is false. Caller frees the slice via the store
    /// allocator.
    pub fn listPendingLines(self: *Store, memory: bool) ![]LineItem {
        return self.listPendingLinesAfter(null, memory);
    }

    pub fn listPendingLinesAfter(self: *Store, after: ?LineItem, memory: bool) ![]LineItem {
        const after_topic: i64 = if (after) |item| item.topic_id else 0;
        const after_rank: i64 = if (after) |item| dreamSourceRank(item.source) else -1;
        const after_id: i64 = if (after) |item| item.id else 0;
        var grid = try self.queryGrid(line_pending_batch_sql, &.{
            .{ .integer = @intFromBool(memory) },
            .{ .integer = after_topic },
            .{ .integer = after_rank },
            .{ .integer = after_id },
        });
        defer grid.deinit();
        var items = try self.allocator.alloc(LineItem, grid.len());
        var count: usize = 0;
        errdefer self.allocator.free(items);
        for (0..grid.len()) |row| {
            const source = DreamSource.parse(grid.text(row, "source_type")) orelse continue;
            items[count] = .{ .topic_id = grid.int(row, "topic_id"), .source = source, .id = grid.int(row, "source_id") };
            count += 1;
        }
        return self.allocator.realloc(items, count);
    }

    /// How many mentions `listPendingLines` would return in all.
    pub fn countPendingLines(self: *Store, memory: bool) !usize {
        var counts = CountRows{};
        const outcome = self.db.query(
            "SELECT COUNT(*) AS n FROM (" ++ line_pending_select ++ ");",
            &.{.{ .integer = @intFromBool(memory) }},
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok or counts.failed or !counts.found) return error.SqliteQueryFailed;
        return @intCast(counts.value);
    }

    /// What a lines job needs to know about its topic and mention, read on the loop
    /// thread: the topic's name and other names, opened, its `version`, and the day
    /// the mention is dated. Null when the topic is gone or hidden, or the mention
    /// is. Lives in `a`.
    pub fn lineHead(self: *Store, a: std.mem.Allocator, item: LineItem) !?LineHead {
        var head = try self.queryGrid(
            "SELECT topic.name AS name, topic.version AS version, topic.hidden AS hidden, topic_mention.mentioned_on AS mentioned_on " ++
                "FROM topic JOIN topic_mention ON topic_mention.topic_id = topic.id " ++
                "WHERE topic.id = ?1 AND topic_mention.source_type = ?2 AND topic_mention.source_id = ?3;",
            &.{ .{ .integer = item.topic_id }, .{ .text = item.source.sqlName() }, .{ .integer = item.id } },
        );
        defer head.deinit();
        if (head.len() == 0 or head.int(0, "hidden") != 0) return null;
        var aad: [96]u8 = undefined;
        const name = try self.openIn(a, vault_mod.aadTopicName(&aad, item.topic_id), head.text(0, "name"));
        const mentioned_on = try a.dupe(u8, head.text(0, "mentioned_on"));
        const version = head.int(0, "version");

        var others = std.ArrayList([]const u8).empty;
        var aliases = try self.queryGrid(
            "SELECT id, alias FROM topic_alias WHERE topic_id = ?1 ORDER BY id LIMIT 64;",
            &.{.{ .integer = item.topic_id }},
        );
        defer aliases.deinit();
        for (0..aliases.len()) |row| {
            var alias_aad: [96]u8 = undefined;
            try others.append(a, try self.openIn(a, vault_mod.aadTopicAlias(&alias_aad, aliases.int(row, "id")), aliases.text(row, "alias")));
        }
        return .{ .version = version, .name = name, .others = try others.toOwnedSlice(a), .mentioned_on = mentioned_on };
    }

    // --- Pages ---

    /// The text of a topic's page, or of About you when `topic_id` is null, built
    /// in code from its lines and the person's note, with no model. Hidden lines
    /// never show. About you holds only the lines a person wrote, edited, or added
    /// from the suggestions. See `topics.pageText` for the shape. Lives in `a`.
    pub fn topicPageText(self: *Store, a: std.mem.Allocator, topic_id: ?i64) ![]const u8 {
        var lines = std.ArrayList(topics_mod.PageLine).empty;
        var last_id: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT l.id AS id, l.text AS text, l.origin AS origin, l.pinned AS pinned, l.updated_at AS updated_at, " ++
                    "(SELECT count(*) FROM topic_line_source s WHERE s.line_id = l.id) AS sources, " ++
                    "(SELECT max(s.said_on) FROM topic_line_source s WHERE s.line_id = l.id) AS newest " ++
                    "FROM topic_line l WHERE l.topic_id IS ?1 AND l.hidden = 0 AND l.id > ?2 ORDER BY l.id LIMIT 64;",
                &.{ topicParam(topic_id), .{ .integer = last_id } },
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "id");
                last_id = id;
                var aad: [96]u8 = undefined;
                const text = try self.openIn(a, vault_mod.aadTopicLineText(&aad, id), grid.text(row, "text"));
                const sources: usize = @intCast(grid.int(row, "sources"));
                const newest = grid.text(row, "newest");
                const updated = grid.text(row, "updated_at");
                const written = if (newest.len > 0) newest else updated[0..@min(updated.len, 10)];
                try lines.append(a, .{
                    .id = id,
                    .text = text,
                    .written = try a.dupe(u8, written),
                    .sources = sources,
                    .by_you = std.mem.eql(u8, grid.text(row, "origin"), "user") or grid.int(row, "pinned") != 0,
                });
            }
        }
        const note = try self.topicNote(a, topic_id orelse 0);
        return topics_mod.pageText(a, lines.items, note, topic_id == null);
    }

    /// A topic's note, or About you's for id 0. Empty when there is none. Lives in
    /// `a`.
    fn topicNote(self: *Store, a: std.mem.Allocator, topic_id: i64) ![]const u8 {
        var grid = try self.queryGrid("SELECT note FROM topic_note WHERE topic_id = ?1;", &.{.{ .integer = topic_id }});
        defer grid.deinit();
        if (grid.len() == 0) return "";
        var aad: [96]u8 = undefined;
        return self.openIn(a, vault_mod.aadTopicNote(&aad, topic_id), grid.text(0, "note"));
    }

    /// `GET /memory/about`: `{"text":"..."}`, the About you page. Empty when it has
    /// no lines and no note.
    pub fn writeAboutJson(self: *Store, writer: *std.Io.Writer) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const text = try self.topicPageText(arena.allocator(), null);
        try writer.writeAll("{\"text\":");
        try writeJsonStringStreaming(writer, text);
        try writer.writeByte('}');
    }

    /// `POST /memory/topics/search`: the topics whose name or other name the query
    /// holds, then the topics whose lines are closest in meaning to `vector`, best
    /// first. A line must reach `min_topic_line_score`. Without a vector only names
    /// are matched, and the answer says `keywordOnly`. A hidden topic and a hidden
    /// line never match. Each result carries the page text, built as
    /// `topicPageText` builds it. Names are found by the rules of the names step,
    /// so `Will` is not the verb in "I will".
    pub fn searchTopics(self: *Store, text: []const u8, vector: ?[]const f32, limit: i64, writer: *std.Io.Writer) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const take: usize = @intCast(@max(@min(limit, 25), 1));

        const Hit = struct { id: i64, name: []const u8, kind: []const u8, score: f32 };
        var hits = std.ArrayList(Hit).empty;

        // Names: every topic that is not hidden, with its other names.
        var named = std.AutoHashMapUnmanaged(i64, void).empty;
        {
            var aliases_by_topic = std.AutoHashMapUnmanaged(i64, std.ArrayList([]const u8)).empty;
            var last_alias: i64 = 0;
            while (true) {
                var grid = try self.queryGrid(
                    "SELECT topic_alias.id AS id, topic_alias.topic_id AS topic_id, topic_alias.alias AS alias FROM topic_alias " ++
                        "JOIN topic ON topic.id = topic_alias.topic_id WHERE topic.hidden = 0 AND topic_alias.id > ?1 ORDER BY topic_alias.id LIMIT 256;",
                    &.{.{ .integer = last_alias }},
                );
                defer grid.deinit();
                if (grid.len() == 0) break;
                for (0..grid.len()) |row| {
                    last_alias = grid.int(row, "id");
                    var aad: [96]u8 = undefined;
                    const alias = try self.openIn(a, vault_mod.aadTopicAlias(&aad, last_alias), grid.text(row, "alias"));
                    const entry = try aliases_by_topic.getOrPut(a, grid.int(row, "topic_id"));
                    if (!entry.found_existing) entry.value_ptr.* = .empty;
                    try entry.value_ptr.append(a, alias);
                }
            }
            var last_topic: i64 = 0;
            while (true) {
                var grid = try self.queryGrid(
                    "SELECT id, kind, name FROM topic WHERE hidden = 0 AND id > ?1 ORDER BY id LIMIT 256;",
                    &.{.{ .integer = last_topic }},
                );
                defer grid.deinit();
                if (grid.len() == 0) break;
                for (0..grid.len()) |row| {
                    const id = grid.int(row, "id");
                    last_topic = id;
                    var aad: [96]u8 = undefined;
                    const name = try self.openIn(a, vault_mod.aadTopicName(&aad, id), grid.text(row, "name"));
                    var matched = topics_mod.appearsInText(text, name);
                    if (!matched) {
                        if (aliases_by_topic.get(id)) |others| {
                            for (others.items) |other| {
                                if (topics_mod.appearsInText(text, other)) matched = true;
                            }
                        }
                    }
                    if (!matched) continue;
                    try named.put(a, id, {});
                    try hits.append(a, .{ .id = id, .name = name, .kind = try a.dupe(u8, grid.text(row, "kind")), .score = 1.0 });
                }
            }
        }

        // Meaning: the best line of each topic.
        var below_cutoff: i64 = 0;
        if (vector) |query_vector| {
            var best = std.AutoHashMapUnmanaged(i64, f32).empty;
            var last_id: i64 = 0;
            while (true) {
                var grid = try self.queryGrid(
                    "SELECT l.id AS id, l.topic_id AS topic_id, l.embedding AS embedding FROM topic_line l JOIN topic ON topic.id = l.topic_id " ++
                        "WHERE l.hidden = 0 AND topic.hidden = 0 AND l.embedding IS NOT NULL AND l.id > ?1 ORDER BY l.id LIMIT 32;",
                    &.{.{ .integer = last_id }},
                );
                defer grid.deinit();
                if (grid.len() == 0) break;
                for (0..grid.len()) |row| {
                    last_id = grid.int(row, "id");
                    const score = cosineSimilarityStored(query_vector, grid.text(row, "embedding")) orelse continue;
                    if (score < min_topic_line_score) {
                        below_cutoff += 1;
                        continue;
                    }
                    const entry = try best.getOrPut(a, grid.int(row, "topic_id"));
                    if (!entry.found_existing or entry.value_ptr.* < score) entry.value_ptr.* = score;
                }
            }
            var found = best.iterator();
            while (found.next()) |entry| {
                const id = entry.key_ptr.*;
                if (named.contains(id)) {
                    // A name hit is in the list already, with a score of 1.
                    continue;
                }
                var grid = try self.queryGrid("SELECT kind, name FROM topic WHERE id = ?1;", &.{.{ .integer = id }});
                defer grid.deinit();
                if (grid.len() == 0) continue;
                var aad: [96]u8 = undefined;
                const name = try self.openIn(a, vault_mod.aadTopicName(&aad, id), grid.text(0, "name"));
                try hits.append(a, .{ .id = id, .name = name, .kind = try a.dupe(u8, grid.text(0, "kind")), .score = entry.value_ptr.* });
            }
        }

        std.mem.sort(Hit, hits.items, {}, struct {
            fn better(_: void, left: Hit, right: Hit) bool {
                if (left.score != right.score) return left.score > right.score;
                return left.id < right.id;
            }
        }.better);

        try writer.writeAll("{\"results\":[");
        for (hits.items[0..@min(hits.items.len, take)], 0..) |hit, index| {
            if (index > 0) try writer.writeByte(',');
            const page = try self.topicPageText(a, hit.id);
            try writer.print("{{\"topicId\":{d},\"name\":", .{hit.id});
            try writeJsonStringStreaming(writer, hit.name);
            try writer.writeAll(",\"kind\":");
            try writeJsonStringStreaming(writer, hit.kind);
            try writer.writeAll(",\"pageText\":");
            try writeJsonStringStreaming(writer, page);
            try writer.print(",\"score\":{d:.4}}}", .{hit.score});
        }
        try writer.print("],\"belowCutoff\":{d},\"keywordOnly\":{}}}", .{ below_cutoff, vector == null });
    }

    // --- Recall ---

    /// Every topic that is not hidden, with its other names and how many sources
    /// mention it, names opened. Lives in `a`.
    fn loadRecallTopics(self: *Store, a: std.mem.Allocator) ![]recall_mod.TopicName {
        var others = std.AutoHashMapUnmanaged(i64, std.ArrayList([]const u8)).empty;
        var last_alias: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT topic_alias.id AS id, topic_alias.topic_id AS topic_id, topic_alias.alias AS alias FROM topic_alias " ++
                    "JOIN topic ON topic.id = topic_alias.topic_id WHERE topic.hidden = 0 AND topic_alias.id > ?1 ORDER BY topic_alias.id LIMIT 256;",
                &.{.{ .integer = last_alias }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                last_alias = grid.int(row, "id");
                var aad: [96]u8 = undefined;
                const alias = try self.openIn(a, vault_mod.aadTopicAlias(&aad, last_alias), grid.text(row, "alias"));
                const entry = try others.getOrPut(a, grid.int(row, "topic_id"));
                if (!entry.found_existing) entry.value_ptr.* = .empty;
                try entry.value_ptr.append(a, alias);
            }
        }

        var found = std.ArrayList(recall_mod.TopicName).empty;
        var last_topic: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT topic.id AS id, topic.kind AS kind, topic.name AS name, topic.pinned AS pinned, " ++
                    "(SELECT count(*) FROM topic_mention WHERE topic_mention.topic_id = topic.id) AS source_count " ++
                    "FROM topic WHERE topic.hidden = 0 AND topic.id > ?1 ORDER BY topic.id LIMIT 256;",
                &.{.{ .integer = last_topic }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "id");
                last_topic = id;
                var aad: [96]u8 = undefined;
                try found.append(a, .{
                    .id = id,
                    .kind = try a.dupe(u8, grid.text(row, "kind")),
                    .name = try self.openIn(a, vault_mod.aadTopicName(&aad, id), grid.text(row, "name")),
                    .others = if (others.get(id)) |names| names.items else &.{},
                    .sources = @intCast(grid.int(row, "source_count")),
                    .pinned = grid.int(row, "pinned") != 0,
                });
            }
        }
        return found.items;
    }

    /// Whether a turn needs a search of sources: its newest message has at least
    /// `recall.min_search_words` words, or names a topic. A shorter message that
    /// names no one, such as "ok", gets topic pages from the messages before it and
    /// nothing else.
    pub fn recallNeedsSources(self: *Store, request: *const recall_mod.Request) !bool {
        if (recall_mod.wordCount(request.latest) >= recall_mod.min_search_words) return true;
        if (std.mem.trim(u8, request.latest, " \t\r\n").len == 0) return false;
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        return recall_mod.namesTopic(try self.loadRecallTopics(arena.allocator()), request.latest);
    }

    /// `POST /memory/recall`, as JSON:
    ///
    ///     {"about":"...","topics":[{"id":7,"name":"Priya","kind":"person","pageText":"..."}],
    ///      "sources":[{"id":"entry-12","date":"2026-10-03","title":"...","text":"..."}],
    ///      "keywordOnly":false}
    ///
    /// - **about**: the About you page, only when `request.want_about`, and null when
    ///   the page is empty.
    /// - **topics**: up to `recall.max_topics` pages of the topics the conversation
    ///   names, with a page and not held by the session already, best first. A page
    ///   with no text is left out, so it can come back once it has some.
    /// - **sources**: up to `recall.max_sources` entries and chats, taken together, whose
    ///   vector reaches its cutoff against the newest message. Words alone never add
    ///   one. A source's `text` is its summary, or the first
    ///   `recall.excerpt_bytes` of its text when it has none. A chat's date is the day it
    ///   began.
    /// - **keywordOnly**: true when the query could not be embedded. There are then no
    ///   sources, and the topics and About you still come.
    ///
    /// `sources` says how the query went: `.skipped` when the newest message needs no
    /// search, `.failed` when it could not be embedded, or its vector.
    pub fn recall(
        self: *Store,
        request: *const recall_mod.Request,
        range: ?DateRange,
        chat_range: ?InstantRange,
        sources: RecallSources,
        writer: *std.Io.Writer,
    ) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        const matches = try recall_mod.rankTopics(a, try self.loadRecallTopics(a), request.text, request.latest, request.known);

        try writer.writeAll("{\"about\":");
        const about = if (request.want_about) try self.topicPageText(a, null) else "";
        if (about.len > 0) try writeJsonStringStreaming(writer, about) else try writer.writeAll("null");

        try writer.writeAll(",\"topics\":[");
        var written: usize = 0;
        for (matches) |match| {
            if (written >= recall_mod.max_topics) break;
            const page = try self.topicPageText(a, match.topic.id);
            if (page.len == 0) continue;
            if (written > 0) try writer.writeByte(',');
            written += 1;
            try writer.print("{{\"id\":{d},\"name\":", .{match.topic.id});
            try writeJsonStringStreaming(writer, match.topic.name);
            try writer.writeAll(",\"kind\":");
            try writeJsonStringStreaming(writer, match.topic.kind);
            try writer.writeAll(",\"pageText\":");
            try writeJsonStringStreaming(writer, page);
            try writer.writeByte('}');
        }

        try writer.writeAll("],\"sources\":[");
        switch (sources) {
            .vector => |vector| try self.writeRecallSources(a, request, range, chat_range, vector, writer),
            .skipped, .failed => {},
        }
        try writer.print("],\"keywordOnly\":{}}}", .{sources == .failed});
    }

    /// The entries and chats closest in meaning to the query vector, as the items
    /// of a `sources` list. Both searches ask for more than a turn keeps, so the
    /// ones the session already holds do not crowd out new ones.
    fn writeRecallSources(
        self: *Store,
        a: std.mem.Allocator,
        request: *const recall_mod.Request,
        range: ?DateRange,
        chat_range: ?InstantRange,
        vector: []const f32,
        writer: *std.Io.Writer,
    ) !void {
        var found = std.ArrayList(recall_mod.Candidate).empty;

        // The searches write JSON, and the fusion and the cutoffs are theirs. With
        // no words given, only a vector that reaches its cutoff keeps a result, so
        // a source that words alone found never comes back.
        var entries_out = std.Io.Writer.Allocating.init(a);
        const entry_limit = @min(recall_search_cap, recall_mod.max_sources + request.known.entries.len);
        try self.searchEntries(.{ .vector = vector, .range = range, .limit = @intCast(entry_limit) }, &entries_out.writer);
        const entries = try std.json.parseFromSlice(std.json.Value, a, entries_out.written(), .{});
        for (entries.value.object.get("entries").?.array.items) |item| {
            try found.append(a, .{ .kind = .entry, .id = jsonInteger(item, "id"), .score = jsonScore(item) });
        }

        var chats_out = std.Io.Writer.Allocating.init(a);
        const chat_limit = @min(recall_search_cap, (recall_mod.max_sources + request.known.chats.len) * chat_hits_per_conversation);
        try self.searchChats(.{ .vector = vector, .range = chat_range, .exclude = request.exclude_chat, .limit = @intCast(chat_limit) }, &chats_out.writer);
        const chats = try std.json.parseFromSlice(std.json.Value, a, chats_out.written(), .{});
        for (chats.value.object.get("hits").?.array.items) |item| {
            try found.append(a, .{ .kind = .chat, .id = jsonInteger(item, "chatId"), .score = jsonScore(item) });
        }

        const picked = try recall_mod.pickSources(a, found.items, request.known, request.exclude_chat);
        var written: usize = 0;
        for (picked) |pick| {
            const source = switch (pick.kind) {
                .entry => try self.loadEntryForRecall(a, pick.id),
                .chat => try self.loadChatForRecall(a, pick.id),
            } orelse continue;
            if (written > 0) try writer.writeByte(',');
            written += 1;
            try writer.print("{{\"id\":\"{s}-{d}\",\"date\":", .{ if (pick.kind == .entry) "entry" else "chat", pick.id });
            try writeJsonStringStreaming(writer, source.date);
            try writer.writeAll(",\"title\":");
            try writeJsonStringStreaming(writer, source.title);
            try writer.writeAll(",\"text\":");
            try writeJsonStringStreaming(writer, source.text);
            try writer.writeByte('}');
        }
    }

    const RecallSource = struct { date: []const u8, title: []const u8, text: []const u8 };

    /// An entry as recall shows it: its title and date, and its summary, or the
    /// start of its text when Dream has not summarized it. Null when it is gone.
    fn loadEntryForRecall(self: *Store, a: std.mem.Allocator, id: i64) !?RecallSource {
        var head = try self.queryGrid("SELECT entry_date, title FROM journal_entry WHERE id = ?1;", &.{.{ .integer = id }});
        defer head.deinit();
        if (head.len() == 0) return null;
        const title = try self.openIn(a, vault_mod.aad_entry_title, head.text(0, "title"));
        const date = try a.dupe(u8, head.text(0, "entry_date"));

        var summary = try self.queryGrid("SELECT summary FROM entry_summary WHERE entry_id = ?1;", &.{.{ .integer = id }});
        defer summary.deinit();
        if (summary.len() > 0) {
            const text = std.mem.trim(u8, try self.openIn(a, vault_mod.aad_entry_summary, summary.text(0, "summary")), " \t\r\n");
            if (text.len > 0) return .{ .date = date, .title = title, .text = try recall_mod.excerpt(a, text, recall_mod.summary_bytes) };
        }
        const loaded = self.loadBody(id) catch |err| switch (err) {
            error.NotFound => return null,
            else => return err,
        };
        defer self.allocator.free(loaded.body);
        defer self.allocator.free(loaded.format);
        const plain = try ollama.extractPlainText(a, loaded.body, loaded.format);
        return .{ .date = date, .title = title, .text = try recall_mod.excerpt(a, plain, recall_mod.excerpt_bytes) };
    }

    /// A chat as recall shows it: its title, the day it began, and its summary, or
    /// the start of its messages when Dream has not summarized it. Null when it is
    /// gone.
    fn loadChatForRecall(self: *Store, a: std.mem.Allocator, id: i64) !?RecallSource {
        const meta = try self.loadChatMeta(a, id) orelse return null;
        var day_buf: [10]u8 = undefined;
        const date = try a.dupe(u8, localDayOfInstant(meta.created_at, &day_buf));
        if (try self.loadChatSummary(a, id)) |summary| {
            const text = std.mem.trim(u8, summary, " \t\r\n");
            if (text.len > 0) return .{ .date = date, .title = meta.title, .text = try recall_mod.excerpt(a, text, recall_mod.summary_bytes) };
        }
        const loaded = self.loadConversationText(id) catch |err| switch (err) {
            error.NotFound => return null,
            else => return err,
        };
        defer self.allocator.free(loaded.date);
        defer self.allocator.free(loaded.mentioned_on);
        defer self.allocator.free(loaded.text);
        defer self.allocator.free(loaded.user_text);
        defer self.allocator.free(loaded.user_days);
        defer self.allocator.free(loaded.recent);
        return .{ .date = date, .title = meta.title, .text = try recall_mod.excerpt(a, loaded.text, recall_mod.excerpt_bytes) };
    }

    // --- What the Memories screen reads and writes ---

    /// `memory.topics`: every topic, hidden ones too, newest mention first. It
    /// stops before the answer would not fit, and says `truncated`.
    pub fn topicsList(self: *Store, output: []u8) ![]const u8 {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var aliases = std.AutoHashMapUnmanaged(i64, std.ArrayList([]const u8)).empty;
        var last_alias: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT id, topic_id, alias FROM topic_alias WHERE id > ?1 ORDER BY id LIMIT 256;",
                &.{.{ .integer = last_alias }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                last_alias = grid.int(row, "id");
                var aad: [96]u8 = undefined;
                const alias = try self.openIn(a, vault_mod.aadTopicAlias(&aad, last_alias), grid.text(row, "alias"));
                const entry = try aliases.getOrPut(a, grid.int(row, "topic_id"));
                if (!entry.found_existing) entry.value_ptr.* = .empty;
                try entry.value_ptr.append(a, alias);
            }
        }

        var grid = try self.queryGrid(topics_list_sql, &.{});
        defer grid.deinit();
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"topics\":[");
        var truncated = false;
        var written: usize = 0;
        for (0..grid.len()) |row| {
            const id = grid.int(row, "id");
            var entry = std.Io.Writer.Allocating.init(a);
            const w = &entry.writer;
            var aad: [96]u8 = undefined;
            const name = try self.openIn(a, vault_mod.aadTopicName(&aad, id), grid.text(row, "name"));
            const pinned = grid.int(row, "pinned") != 0;
            const hidden = grid.int(row, "hidden") != 0;
            const source_count = grid.int(row, "source_count");
            try w.print("{{\"id\":{d},\"kind\":", .{id});
            try writeJsonStringStreaming(w, grid.text(row, "kind"));
            try w.writeAll(",\"name\":");
            try writeJsonStringStreaming(w, name);
            try w.writeAll(",\"otherNames\":[");
            if (aliases.get(id)) |others| {
                for (others.items, 0..) |other, index| {
                    if (index > 0) try w.writeByte(',');
                    try writeJsonStringStreaming(w, other);
                }
            }
            try w.print("],\"pinned\":{},\"hidden\":{},\"origin\":", .{ pinned, hidden });
            try writeJsonStringStreaming(w, grid.text(row, "origin"));
            try w.print(",\"sourceCount\":{d},\"lastMentionedOn\":", .{source_count});
            if (grid.isNull(row, "last_mentioned_on")) {
                try w.writeAll("null");
            } else {
                try writeJsonStringStreaming(w, grid.text(row, "last_mentioned_on"));
            }
            try w.print(",\"hasPage\":{},\"firstLine\":", .{!hidden and (pinned or source_count >= topics_mod.page_min_sources)});
            if (grid.isNull(row, "first_line_id")) {
                try w.writeAll("null");
            } else {
                var line_aad: [96]u8 = undefined;
                const line = try self.openIn(a, vault_mod.aadTopicLineText(&line_aad, grid.int(row, "first_line_id")), grid.text(row, "first_line"));
                try writeJsonStringStreaming(w, line);
            }
            try w.writeByte('}');

            const piece = entry.written();
            // Room for the comma, this topic, and the closing text.
            if (writer.buffered().len + piece.len + 48 > output.len) {
                truncated = true;
                break;
            }
            if (written > 0) try writer.writeByte(',');
            try writer.writeAll(piece);
            written += 1;
        }
        try writer.print("],\"truncated\":{}}}", .{truncated});
        return writer.buffered();
    }

    /// `memory.topic`: one topic with its lines, hidden ones too, each with the
    /// sources that say it, plus its note and the page text. Each line says
    /// `edited` when it is Dream's and a person changed its words, which pinning
    /// alone does not. Id 0 is About you, whose lines each say `suggested`:
    /// Dream's sentence that nobody has added, pinned or hidden. A topic's lines stop at 300, and a line's sources at 20,
    /// newest first. About you lists the lines Chat reads first, then the
    /// suggestions, then the hidden ones, so a long list of suggestions cuts only
    /// the oldest of them. The lines also stop before the answer would not fit,
    /// and it then says `truncated`. Null when there is no such topic.
    pub fn topicDetail(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        if (id < 0) return error.InvalidRequest;
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var writer = std.Io.Writer.fixed(output);
        const topic_scope: ?i64 = if (id == 0) null else id;
        try writer.print("{{\"id\":{d},\"kind\":", .{id});
        if (id == 0) {
            try writer.writeAll("null,\"name\":\"About you\",\"otherNames\":[],\"pinned\":false,\"hidden\":false,\"origin\":null");
        } else {
            var head = try self.queryGrid("SELECT kind, name, origin, pinned, hidden FROM topic WHERE id = ?1;", &.{.{ .integer = id }});
            defer head.deinit();
            if (head.len() == 0) return error.NotFound;
            var aad: [96]u8 = undefined;
            const name = try self.openIn(a, vault_mod.aadTopicName(&aad, id), head.text(0, "name"));
            try writeJsonStringStreaming(&writer, head.text(0, "kind"));
            try writer.writeAll(",\"name\":");
            try writeJsonStringStreaming(&writer, name);
            try writer.writeAll(",\"otherNames\":[");
            var aliases = try self.queryGrid("SELECT id, alias FROM topic_alias WHERE topic_id = ?1 ORDER BY id LIMIT 256;", &.{.{ .integer = id }});
            defer aliases.deinit();
            for (0..aliases.len()) |row| {
                if (row > 0) try writer.writeByte(',');
                var alias_aad: [96]u8 = undefined;
                const alias = try self.openIn(a, vault_mod.aadTopicAlias(&alias_aad, aliases.int(row, "id")), aliases.text(row, "alias"));
                try writeJsonStringStreaming(&writer, alias);
            }
            try writer.print("],\"pinned\":{},\"hidden\":{},\"origin\":", .{ head.int(0, "pinned") != 0, head.int(0, "hidden") != 0 });
            try writeJsonStringStreaming(&writer, head.text(0, "origin"));
        }

        const note = try self.topicNote(a, id);
        try writer.writeAll(",\"note\":");
        try writeJsonStringStreaming(&writer, note);

        // The page text goes last, so its room is kept while the lines go in.
        var page_json = std.Io.Writer.Allocating.init(a);
        try writeJsonStringStreaming(&page_json.writer, try self.topicPageText(a, topic_scope));
        const closing_room = page_json.written().len + 64;

        try writer.writeAll(",\"lines\":[");
        var truncated = false;
        var piece = std.Io.Writer.Allocating.init(a);
        var lines = try self.queryGrid(
            "SELECT l.id AS id, l.text AS text, l.pinned AS pinned, l.hidden AS hidden, l.origin AS origin, " ++
                "(l.origin = 'dream' AND l.pinned = 0 AND l.hidden = 0) AS suggested, " ++
                "(l.origin = 'dream' AND COALESCE(length(l.origin_text), 0) > 0) AS edited, " ++
                "(SELECT count(*) FROM topic_line_source s WHERE s.line_id = l.id) AS source_count " ++
                "FROM topic_line l WHERE l.topic_id IS ?1 " ++
                "ORDER BY (CASE WHEN ?2 <> 0 THEN 0 WHEN l.hidden = 1 THEN 2 WHEN l.origin = 'dream' AND l.pinned = 0 THEN 1 ELSE 0 END), " ++
                "COALESCE((SELECT max(s.said_on) FROM topic_line_source s WHERE s.line_id = l.id), substr(l.updated_at, 1, 10)) DESC, l.id DESC LIMIT 300;",
            &.{ topicParam(topic_scope), .{ .integer = id } },
        );
        defer lines.deinit();
        for (0..lines.len()) |row| {
            piece.clearRetainingCapacity();
            const w = &piece.writer;
            const line_id = lines.int(row, "id");
            var aad: [96]u8 = undefined;
            const text = try self.openIn(a, vault_mod.aadTopicLineText(&aad, line_id), lines.text(row, "text"));
            try w.print("{{\"id\":{d},\"text\":", .{line_id});
            try writeJsonStringStreaming(w, text);
            try w.print(",\"pinned\":{},\"hidden\":{},\"origin\":", .{ lines.int(row, "pinned") != 0, lines.int(row, "hidden") != 0 });
            try writeJsonStringStreaming(w, lines.text(row, "origin"));
            try w.print(",\"edited\":{}", .{lines.int(row, "edited") != 0});
            if (id == 0) try w.print(",\"suggested\":{}", .{lines.int(row, "suggested") != 0});
            try w.print(",\"sourceCount\":{d},\"sources\":[", .{lines.int(row, "source_count")});

            var sources = try self.queryGrid(
                "SELECT s.source_type AS source_type, s.source_id AS source_id, s.said_on AS said_on, " ++
                    "e.title AS entry_title, c.title AS chat_title FROM topic_line_source s " ++
                    "LEFT JOIN journal_entry e ON s.source_type = 'entry' AND e.id = s.source_id " ++
                    "LEFT JOIN chat_conversation c ON s.source_type = 'conversation' AND c.id = s.source_id " ++
                    "WHERE s.line_id = ?1 ORDER BY s.said_on DESC, s.source_type, s.source_id LIMIT 20;",
                &.{.{ .integer = line_id }},
            );
            defer sources.deinit();
            for (0..sources.len()) |index| {
                if (index > 0) try w.writeByte(',');
                const source_type = sources.text(index, "source_type");
                const source_id = sources.int(index, "source_id");
                const is_entry = std.mem.eql(u8, source_type, "entry");
                const stored_title = if (is_entry) sources.text(index, "entry_title") else sources.text(index, "chat_title");
                const title = if (stored_title.len == 0) "" else try self.openIn(a, if (is_entry) vault_mod.aad_entry_title else vault_mod.aad_chat_title, stored_title);
                try w.print("{{\"type\":\"{s}\",\"id\":{d},\"saidOn\":", .{ if (is_entry) "entry" else "chat", source_id });
                try writeJsonStringStreaming(w, sources.text(index, "said_on"));
                try w.writeAll(",\"title\":");
                try writeJsonStringStreaming(w, title);
                try w.writeByte('}');
            }
            try w.writeAll("]}");

            // Room for the comma, this line, and the closing text.
            if (writer.buffered().len + 1 + piece.written().len + closing_room > output.len) {
                truncated = true;
                break;
            }
            if (row > 0) try writer.writeByte(',');
            try writer.writeAll(piece.written());
        }
        try writer.print("],\"truncated\":{},\"pageText\":", .{truncated});
        try writer.writeAll(page_json.written());
        try writer.writeByte('}');
        return writer.buffered();
    }

    /// `memory.topicSave`: apply every change in the payload in one write, then
    /// bump the topic's `version`, which drops the lines a Dream job is working
    /// on for it. With no `id`, it makes a topic from `name` and `kind`, which
    /// is yours and pinned. Id 0 is About you, which takes a note and lines only.
    ///
    /// - `name`, `kind`, `otherNames` (the whole list), `pinned`, `hidden`
    /// - `note`: the whole note, and empty text deletes it
    /// - `lineEdits` `[{id, text}]`: the line takes the text and is pinned, and a
    ///   Dream line keeps Dream's wording in `origin_text`
    /// - `hideLines` `[id]` and `showLines` `[id]`: a Dream line is hidden or
    ///   shown, and a line you wrote is deleted by `hideLines`. Hiding a suggestion
    ///   on About you dismisses it, and a dismissed sentence does not come back
    /// - `pinLines` `[id]` and `unpinLines` `[id]`: a Dream line is pinned or
    ///   unpinned. On About you, pinning adds a suggestion, so Chat reads it, and
    ///   unpinning takes it back to the suggestions, with Dream's sentence if you
    ///   had edited it. A line you wrote has no Dream sentence to go back to, so
    ///   neither changes it
    /// - `addLines` `[text]`: new lines, yours and pinned
    ///
    /// A name or other name that another topic has is refused with
    /// `error.NameTaken`. It answers `{"ok":true,"id":N}`.
    pub fn topicSave(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const relational = native_sdk.relational_store;

        const parsed = std.json.parseFromSlice(std.json.Value, a, payload, .{ .allocate = .alloc_always }) catch return error.InvalidRequest;
        if (parsed.value != .object) return error.InvalidRequest;
        const root = parsed.value.object;

        var creating = false;
        var id: i64 = 0;
        if (root.get("id")) |value| {
            id = switch (value) {
                .integer => |number| number,
                else => return error.InvalidRequest,
            };
            if (id < 0) return error.InvalidRequest;
        } else {
            creating = true;
            id = try self.topicLastId() + 1;
        }
        const about = !creating and id == 0;
        const topic_scope: ?i64 = if (about) null else id;

        var statements = std.ArrayList(relational.Statement).empty;

        // The topic's own fields.
        var name_key: ?[]const u8 = null;
        if (!about) {
            var head: ?Grid = null;
            defer if (head) |*grid| grid.deinit();
            if (!creating) {
                head = try self.queryGrid("SELECT 1 AS n FROM topic WHERE id = ?1;", &.{.{ .integer = id }});
                if (head.?.len() == 0) return error.NotFound;
            }
            const cache = try self.topicNames();

            if (root.get("name")) |value| {
                if (value != .string) return error.InvalidRequest;
                const clean = try topics_mod.cleanName(a, value.string);
                if (clean.len == 0 or clean.len > topics_mod.max_name_bytes) return error.InvalidRequest;
                const key = try topics_mod.normalizeName(a, clean);
                if (cache.find(key)) |known| {
                    if (known.id != id) return error.NameTaken;
                }
                name_key = key;
                var aad: [96]u8 = undefined;
                const stored = try self.sealIn(a, vault_mod.aadTopicName(&aad, id), clean);
                if (creating) {
                    const kind_value = root.get("kind") orelse return error.InvalidRequest;
                    if (kind_value != .string) return error.InvalidRequest;
                    const kind = topics_mod.Kind.parse(std.mem.trim(u8, kind_value.string, " \t\r\n")) orelse return error.InvalidRequest;
                    try statements.append(a, .{
                        .sql = "INSERT INTO topic (id, kind, name, origin, pinned, changed_at, created_at) VALUES (?1, ?2, ?3, 'user', 1, " ++ now_sql ++ ", " ++ now_sql ++ ");",
                        .params = try a.dupe(relational.Value, &.{ .{ .integer = id }, .{ .text = kind.sqlName() }, .{ .text = stored } }),
                    });
                } else {
                    try statements.append(a, .{
                        .sql = "UPDATE topic SET name = ?2 WHERE id = ?1;",
                        .params = try a.dupe(relational.Value, &.{ .{ .integer = id }, .{ .text = stored } }),
                    });
                }
            } else if (creating) {
                return error.InvalidRequest;
            }
            if (!creating) {
                if (root.get("kind")) |value| {
                    if (value != .string) return error.InvalidRequest;
                    const kind = topics_mod.Kind.parse(std.mem.trim(u8, value.string, " \t\r\n")) orelse return error.InvalidRequest;
                    try statements.append(a, .{
                        .sql = "UPDATE topic SET kind = ?2 WHERE id = ?1;",
                        .params = try a.dupe(relational.Value, &.{ .{ .integer = id }, .{ .text = kind.sqlName() } }),
                    });
                }
            }
            if (!creating) {
                for ([_][]const u8{ "pinned", "hidden" }) |flag| {
                    const value = root.get(flag) orelse continue;
                    if (value != .bool) return error.InvalidRequest;
                    try statements.append(a, .{
                        .sql = if (std.mem.eql(u8, flag, "pinned"))
                            "UPDATE topic SET pinned = ?2 WHERE id = ?1;"
                        else
                            "UPDATE topic SET hidden = ?2 WHERE id = ?1;",
                        .params = try a.dupe(relational.Value, &.{ .{ .integer = id }, .{ .integer = @intFromBool(value.bool) } }),
                    });
                }
            }

            if (root.get("otherNames")) |value| {
                if (value != .array) return error.InvalidRequest;
                if (value.array.items.len > max_other_names_per_save) return error.TooManyChunks;
                if (!creating) {
                    try statements.append(a, .{
                        .sql = "DELETE FROM topic_alias WHERE topic_id = ?1;",
                        .params = try a.dupe(relational.Value, &.{.{ .integer = id }}),
                    });
                }
                var next_alias = try self.maxTableId("topic_alias") + 1;
                var seen = std.ArrayList([]const u8).empty;
                if (name_key) |key| try seen.append(a, key);
                for (value.array.items) |item| {
                    if (item != .string) return error.InvalidRequest;
                    const clean = try topics_mod.cleanName(a, item.string);
                    if (clean.len == 0 or clean.len > topics_mod.max_name_bytes) continue;
                    const key = try topics_mod.normalizeName(a, clean);
                    var repeated = false;
                    for (seen.items) |earlier| {
                        if (std.mem.eql(u8, earlier, key)) repeated = true;
                    }
                    if (repeated) continue;
                    if (cache.find(key)) |known| {
                        if (known.id != id) return error.NameTaken;
                    }
                    try seen.append(a, key);
                    var aad: [96]u8 = undefined;
                    try statements.append(a, .{
                        .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (?1, ?2, ?3, 'user');",
                        .params = try a.dupe(relational.Value, &.{
                            .{ .integer = next_alias },
                            .{ .integer = id },
                            .{ .text = try self.sealIn(a, vault_mod.aadTopicAlias(&aad, next_alias), clean) },
                        }),
                    });
                    next_alias += 1;
                }
            }
        }

        // The note.
        if (root.get("note")) |value| {
            if (value != .string) return error.InvalidRequest;
            const note = std.mem.trim(u8, value.string, " \t\r\n");
            if (note.len > max_note_bytes) return error.TooLarge;
            if (note.len == 0) {
                try statements.append(a, .{
                    .sql = "DELETE FROM topic_note WHERE topic_id = ?1;",
                    .params = try a.dupe(relational.Value, &.{.{ .integer = id }}),
                });
            } else {
                var aad: [96]u8 = undefined;
                try statements.append(a, .{
                    .sql = "INSERT INTO topic_note (topic_id, note, updated_at) VALUES (?1, ?2, " ++ now_sql ++ ") " ++
                        "ON CONFLICT(topic_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at;",
                    .params = try a.dupe(relational.Value, &.{ .{ .integer = id }, .{ .text = try self.sealIn(a, vault_mod.aadTopicNote(&aad, id), note) } }),
                });
            }
        }

        // The lines.
        if (root.get("lineEdits")) |value| {
            if (value != .array) return error.InvalidRequest;
            for (value.array.items) |item| {
                if (item != .object) return error.InvalidRequest;
                const line_id = switch (item.object.get("id") orelse return error.InvalidRequest) {
                    .integer => |number| number,
                    else => return error.InvalidRequest,
                };
                const raw = switch (item.object.get("text") orelse return error.InvalidRequest) {
                    .string => |text| text,
                    else => return error.InvalidRequest,
                };
                const text = try collapseLineText(a, raw);
                if (text.len == 0 or text.len > max_edited_line_bytes) return error.InvalidRequest;

                var old = try self.queryGrid(
                    "SELECT text, origin, origin_text FROM topic_line WHERE id = ?1 AND topic_id IS ?2;",
                    &.{ .{ .integer = line_id }, topicParam(topic_scope) },
                );
                defer old.deinit();
                if (old.len() == 0) return error.NotFound;
                var aad: [96]u8 = undefined;
                var origin_param: native_sdk.relational_store.Value = .null_value;
                if (std.mem.eql(u8, old.text(0, "origin"), "dream") and old.text(0, "origin_text").len == 0) {
                    const old_text = try self.openIn(a, vault_mod.aadTopicLineText(&aad, line_id), old.text(0, "text"));
                    var origin_aad: [96]u8 = undefined;
                    origin_param = .{ .text = try self.sealIn(a, vault_mod.aadTopicLineOrigin(&origin_aad, line_id), old_text) };
                }
                var text_aad: [96]u8 = undefined;
                try statements.append(a, .{
                    .sql = "UPDATE topic_line SET text = ?2, origin_text = COALESCE(?3, origin_text), pinned = 1, updated_at = " ++ now_sql ++ " WHERE id = ?1;",
                    .params = try a.dupe(relational.Value, &.{
                        .{ .integer = line_id },
                        .{ .text = try self.sealIn(a, vault_mod.aadTopicLineText(&text_aad, line_id), text) },
                        origin_param,
                    }),
                });
            }
        }
        for ([_][]const u8{ "hideLines", "showLines" }) |key| {
            const value = root.get(key) orelse continue;
            if (value != .array) return error.InvalidRequest;
            for (value.array.items) |item| {
                const line_id = switch (item) {
                    .integer => |number| number,
                    else => return error.InvalidRequest,
                };
                const hiding = std.mem.eql(u8, key, "hideLines");
                try statements.append(a, .{
                    .sql = if (hiding)
                        "UPDATE topic_line SET hidden = 1, updated_at = " ++ now_sql ++ " WHERE id = ?1 AND topic_id IS ?2 AND origin = 'dream';"
                    else
                        "UPDATE topic_line SET hidden = 0, updated_at = " ++ now_sql ++ " WHERE id = ?1 AND topic_id IS ?2 AND origin = 'dream';",
                    .params = try a.dupe(relational.Value, &.{ .{ .integer = line_id }, topicParam(topic_scope) }),
                });
                // A line you wrote has nothing to keep it from, so hiding deletes it.
                if (hiding) try statements.append(a, .{
                    .sql = "DELETE FROM topic_line WHERE id = ?1 AND topic_id IS ?2 AND origin = 'user';",
                    .params = try a.dupe(relational.Value, &.{ .{ .integer = line_id }, topicParam(topic_scope) }),
                });
            }
        }
        if (root.get("pinLines")) |value| {
            if (value != .array) return error.InvalidRequest;
            for (value.array.items) |item| {
                const line_id = switch (item) {
                    .integer => |number| number,
                    else => return error.InvalidRequest,
                };
                try statements.append(a, .{
                    .sql = "UPDATE topic_line SET pinned = 1, updated_at = " ++ now_sql ++ " WHERE id = ?1 AND topic_id IS ?2 AND origin = 'dream' AND hidden = 0;",
                    .params = try a.dupe(relational.Value, &.{ .{ .integer = line_id }, topicParam(topic_scope) }),
                });
            }
        }
        if (root.get("unpinLines")) |value| {
            if (value != .array) return error.InvalidRequest;
            for (value.array.items) |item| {
                const line_id = switch (item) {
                    .integer => |number| number,
                    else => return error.InvalidRequest,
                };
                var old = try self.queryGrid(
                    "SELECT origin_text FROM topic_line WHERE id = ?1 AND topic_id IS ?2 AND origin = 'dream';",
                    &.{ .{ .integer = line_id }, topicParam(topic_scope) },
                );
                defer old.deinit();
                if (old.len() == 0) continue;
                if (old.text(0, "origin_text").len > 0) {
                    // A line you edited goes back to Dream's sentence, which is the
                    // user's own, and the edit is gone.
                    var origin_aad: [96]u8 = undefined;
                    const sentence = try self.openIn(a, vault_mod.aadTopicLineOrigin(&origin_aad, line_id), old.text(0, "origin_text"));
                    var text_aad: [96]u8 = undefined;
                    try statements.append(a, .{
                        .sql = "UPDATE topic_line SET text = ?2, origin_text = NULL, pinned = 0, updated_at = " ++ now_sql ++ " WHERE id = ?1;",
                        .params = try a.dupe(relational.Value, &.{
                            .{ .integer = line_id },
                            .{ .text = try self.sealIn(a, vault_mod.aadTopicLineText(&text_aad, line_id), sentence) },
                        }),
                    });
                } else {
                    try statements.append(a, .{
                        .sql = "UPDATE topic_line SET pinned = 0, updated_at = " ++ now_sql ++ " WHERE id = ?1;",
                        .params = try a.dupe(relational.Value, &.{.{ .integer = line_id }}),
                    });
                }
            }
        }
        if (root.get("addLines")) |value| {
            if (value != .array) return error.InvalidRequest;
            var next_line = try self.maxTableId("topic_line") + 1;
            for (value.array.items) |item| {
                if (item != .string) return error.InvalidRequest;
                const text = try collapseLineText(a, item.string);
                if (text.len == 0 or text.len > max_edited_line_bytes) return error.InvalidRequest;
                var aad: [96]u8 = undefined;
                try statements.append(a, .{
                    .sql = "INSERT INTO topic_line (id, topic_id, text, origin, pinned) VALUES (?1, ?2, ?3, 'user', 1);",
                    .params = try a.dupe(relational.Value, &.{
                        .{ .integer = next_line },
                        topicParam(topic_scope),
                        .{ .text = try self.sealIn(a, vault_mod.aadTopicLineText(&aad, next_line), text) },
                    }),
                });
                next_line += 1;
            }
        }

        if (!about) {
            try statements.append(a, .{
                .sql = "UPDATE topic SET version = version + 1, changed_at = " ++ now_sql ++ " WHERE id = ?1;",
                .params = try a.dupe(relational.Value, &.{.{ .integer = id }}),
            });
        }
        if (statements.items.len == 0) return error.InvalidRequest;
        if (statements.items.len > relational.max_exec_statements) return error.TooManyChunks;
        const outcome = self.db.exec(statements.items);
        self.clearTopicNames();
        if (outcome != .ok) return error.SqliteWriteFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.print("{{\"ok\":true,\"id\":{d}}}", .{id});
        return writer.buffered();
    }

    /// `memory.topicMerge`: fold topic `from` into `into`, then delete `from`. In
    /// one write, `into` takes:
    ///
    /// - `from`'s mentions. A source that names both keeps one mention, which is
    ///   read for lines again when either was not yet,
    /// - `from`'s other names, and `from`'s name as one more, unless `into` already
    ///   goes by it,
    /// - `from`'s lines with their support. A plain Dream line that is the same
    ///   sentence as a line of `into`, ignoring case, spacing, and punctuation,
    ///   gives its support to that line and is deleted, and the rest move as they
    ///   are, pinned and hidden ones included, and
    /// - `from`'s note, after its own.
    ///
    /// `into`'s `version` goes up, and `from`'s id is never given out again.
    pub fn topicMerge(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const into = jsonI64(payload, "into") orelse return error.InvalidRequest;
        const from = jsonI64(payload, "from") orelse return error.InvalidRequest;
        if (into < 1 or from < 1 or into == from) return error.InvalidRequest;

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const relational = native_sdk.relational_store;

        var into_row = try self.queryGrid("SELECT name, pinned FROM topic WHERE id = ?1;", &.{.{ .integer = into }});
        defer into_row.deinit();
        var from_row = try self.queryGrid("SELECT name, pinned FROM topic WHERE id = ?1;", &.{.{ .integer = from }});
        defer from_row.deinit();
        if (into_row.len() == 0 or from_row.len() == 0) return error.NotFound;

        var statements = std.ArrayList(relational.Statement).empty;
        const ids = try a.dupe(relational.Value, &.{ .{ .integer = into }, .{ .integer = from } });

        // The mentions.
        try statements.append(a, .{
            .sql = "UPDATE topic_mention SET lines_at = min(lines_at, (SELECT f.lines_at FROM topic_mention f WHERE f.topic_id = ?2 " ++
                "AND f.source_type = topic_mention.source_type AND f.source_id = topic_mention.source_id)) " ++
                "WHERE topic_id = ?1 AND EXISTS (SELECT 1 FROM topic_mention f WHERE f.topic_id = ?2 " ++
                "AND f.source_type = topic_mention.source_type AND f.source_id = topic_mention.source_id);",
            .params = ids,
        });
        try statements.append(a, .{
            .sql = "INSERT OR IGNORE INTO topic_mention (topic_id, source_type, source_id, mentioned_on, lines_at) " ++
                "SELECT ?1, source_type, source_id, mentioned_on, lines_at FROM topic_mention WHERE topic_id = ?2;",
            .params = ids,
        });

        // The lines. A plain Dream line of `from` that is the same sentence as a
        // line of `into` gives its support to that line and goes. A quote's label
        // names its line, so each quote that moves is sealed again for its new
        // line.
        const into_lines = try self.loadExistingLines(a, into);
        const from_lines = try self.loadExistingLines(a, from);
        var folded = std.ArrayList(i64).empty;
        // Five values for each support row that moves.
        var moved = std.ArrayList(relational.Value).empty;
        for (from_lines) |line| {
            if (folded.items.len >= max_merged_lines) break;
            if (!line.plain) continue;
            var keep: ?i64 = null;
            for (into_lines) |other| {
                if (other.hidden != line.hidden) continue;
                if (try topics_mod.lineSays(a, other, line.text)) {
                    keep = other.id;
                    break;
                }
            }
            const kept = keep orelse continue;
            var support = try self.queryGrid(
                "SELECT source_type, source_id, said_on, quote FROM topic_line_source WHERE line_id = ?1 " ++
                    "ORDER BY source_type, source_id LIMIT ?2;",
                &.{ .{ .integer = line.id }, .{ .integer = @intCast(max_merged_support + 1) } },
            );
            defer support.deinit();
            // A line with more support than the write has room for moves as it is.
            if (moved.items.len / 5 + support.len() > max_merged_support) continue;
            for (0..support.len()) |row| {
                const source_type = try a.dupe(u8, support.text(row, "source_type"));
                const source_id = support.int(row, "source_id");
                var old_aad: [160]u8 = undefined;
                const quote = try self.openIn(a, vault_mod.aadTopicLineQuote(&old_aad, line.id, source_type, source_id), support.text(row, "quote"));
                var new_aad: [160]u8 = undefined;
                try moved.appendSlice(a, &.{
                    .{ .integer = kept },
                    .{ .text = source_type },
                    .{ .integer = source_id },
                    .{ .text = try a.dupe(u8, support.text(row, "said_on")) },
                    .{ .text = try self.sealIn(a, vault_mod.aadTopicLineQuote(&new_aad, kept, source_type, source_id), quote) },
                });
            }
            try folded.append(a, line.id);
        }
        var at: usize = 0;
        const moved_rows = moved.items.len / 5;
        while (at < moved_rows) {
            const count = @min(support_rows_per_statement, moved_rows - at);
            try statements.append(a, .{
                .sql = try valuesInsertSql(
                    a,
                    "INSERT OR IGNORE INTO topic_line_source (line_id, source_type, source_id, said_on, quote) " ++
                        "SELECT column1, column2, column3, column4, column5 FROM (VALUES ",
                    count,
                    5,
                    1,
                ),
                .params = moved.items[at * 5 .. (at + count) * 5],
            });
            at += count;
        }
        for (folded.items) |line_id| {
            try statements.append(a, .{
                .sql = "DELETE FROM topic_line WHERE id = ?1;",
                .params = try a.dupe(relational.Value, &.{.{ .integer = line_id }}),
            });
        }
        try statements.append(a, .{ .sql = "UPDATE topic_line SET topic_id = ?1 WHERE topic_id = ?2;", .params = ids });

        // The names.
        var into_keys = std.ArrayList([]const u8).empty;
        {
            var aad: [96]u8 = undefined;
            const into_name = try self.openIn(a, vault_mod.aadTopicName(&aad, into), into_row.text(0, "name"));
            try into_keys.append(a, try topics_mod.normalizeName(a, into_name));
            var aliases = try self.queryGrid("SELECT id, alias FROM topic_alias WHERE topic_id = ?1 ORDER BY id LIMIT 256;", &.{.{ .integer = into }});
            defer aliases.deinit();
            for (0..aliases.len()) |row| {
                var alias_aad: [96]u8 = undefined;
                const alias = try self.openIn(a, vault_mod.aadTopicAlias(&alias_aad, aliases.int(row, "id")), aliases.text(row, "alias"));
                try into_keys.append(a, try topics_mod.normalizeName(a, alias));
            }
        }
        var duplicate_aliases: usize = 0;
        {
            var aliases = try self.queryGrid("SELECT id, alias FROM topic_alias WHERE topic_id = ?1 ORDER BY id LIMIT 256;", &.{.{ .integer = from }});
            defer aliases.deinit();
            for (0..aliases.len()) |row| {
                const alias_id = aliases.int(row, "id");
                var alias_aad: [96]u8 = undefined;
                const alias = try self.openIn(a, vault_mod.aadTopicAlias(&alias_aad, alias_id), aliases.text(row, "alias"));
                const key = try topics_mod.normalizeName(a, alias);
                var repeated = false;
                for (into_keys.items) |earlier| {
                    if (std.mem.eql(u8, earlier, key)) repeated = true;
                }
                if (repeated and duplicate_aliases < max_merged_aliases) {
                    try statements.append(a, .{
                        .sql = "DELETE FROM topic_alias WHERE id = ?1;",
                        .params = try a.dupe(relational.Value, &.{.{ .integer = alias_id }}),
                    });
                    duplicate_aliases += 1;
                } else if (!repeated) {
                    try into_keys.append(a, key);
                }
            }
        }
        try statements.append(a, .{ .sql = "UPDATE topic_alias SET topic_id = ?1 WHERE topic_id = ?2;", .params = ids });
        {
            var aad: [96]u8 = undefined;
            const from_name = try self.openIn(a, vault_mod.aadTopicName(&aad, from), from_row.text(0, "name"));
            const key = try topics_mod.normalizeName(a, from_name);
            var repeated = false;
            for (into_keys.items) |earlier| {
                if (std.mem.eql(u8, earlier, key)) repeated = true;
            }
            if (!repeated) {
                const alias_id = try self.maxTableId("topic_alias") + 1;
                var alias_aad: [96]u8 = undefined;
                try statements.append(a, .{
                    .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (?1, ?2, ?3, 'user');",
                    .params = try a.dupe(relational.Value, &.{
                        .{ .integer = alias_id },
                        .{ .integer = into },
                        .{ .text = try self.sealIn(a, vault_mod.aadTopicAlias(&alias_aad, alias_id), from_name) },
                    }),
                });
            }
        }

        // The notes: `from`'s after `into`'s.
        const from_note = try self.topicNote(a, from);
        if (from_note.len > 0) {
            const into_note = try self.topicNote(a, into);
            const combined = if (into_note.len > 0)
                try std.fmt.allocPrint(a, "{s}\n\n{s}", .{ into_note, from_note })
            else
                from_note;
            var aad: [96]u8 = undefined;
            try statements.append(a, .{
                .sql = "INSERT INTO topic_note (topic_id, note, updated_at) VALUES (?1, ?2, " ++ now_sql ++ ") " ++
                    "ON CONFLICT(topic_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at;",
                .params = try a.dupe(relational.Value, &.{ .{ .integer = into }, .{ .text = try self.sealIn(a, vault_mod.aadTopicNote(&aad, into), combined) } }),
            });
        }
        try statements.append(a, .{
            .sql = "DELETE FROM topic_note WHERE topic_id = ?1;",
            .params = try a.dupe(relational.Value, &.{.{ .integer = from }}),
        });

        try statements.append(a, .{
            .sql = "UPDATE topic SET pinned = max(pinned, ?3), version = version + 1, changed_at = " ++ now_sql ++ " WHERE id = ?1;",
            .params = try a.dupe(relational.Value, &.{ .{ .integer = into }, .{ .integer = from }, .{ .integer = from_row.int(0, "pinned") } }),
        });
        try statements.append(a, .{
            .sql = "DELETE FROM topic WHERE id = ?1;",
            .params = try a.dupe(relational.Value, &.{.{ .integer = from }}),
        });

        if (statements.items.len > relational.max_exec_statements) return error.TooManyChunks;
        const outcome = self.db.exec(statements.items);
        self.clearTopicNames();
        if (outcome != .ok) return error.SqliteWriteFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.print("{{\"ok\":true,\"id\":{d}}}", .{into});
        return writer.buffered();
    }

    /// `memory.topicDelete`: delete a topic you made, with its lines, support, and
    /// note. A topic Dream made is hidden instead, so the next Dream does not make
    /// it again, and it keeps its lines and note. The answer says which:
    /// `{"ok":true,"deleted":true}` or `{"ok":true,"deleted":false}`.
    pub fn topicDelete(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        const id = jsonI64(payload, "id") orelse return error.InvalidRequest;
        if (id < 1) return error.InvalidRequest;
        var head = try self.queryGrid("SELECT origin FROM topic WHERE id = ?1;", &.{.{ .integer = id }});
        defer head.deinit();
        if (head.len() == 0) return error.NotFound;
        const yours = std.mem.eql(u8, head.text(0, "origin"), "user");

        var outcome: native_sdk.relational_store.Outcome = undefined;
        if (yours) {
            outcome = self.db.exec(&.{
                .{ .sql = "DELETE FROM topic WHERE id = ?1;", .params = &.{.{ .integer = id }} },
                .{ .sql = delete_orphan_notes_sql },
            });
        } else {
            outcome = self.db.exec(&.{.{
                .sql = "UPDATE topic SET hidden = 1, version = version + 1, changed_at = " ++ now_sql ++ " WHERE id = ?1;",
                .params = &.{.{ .integer = id }},
            }});
        }
        self.clearTopicNames();
        if (outcome != .ok) return error.SqliteWriteFailed;

        var writer = std.Io.Writer.fixed(output);
        try writer.print("{{\"ok\":true,\"deleted\":{}}}", .{yours});
        return writer.buffered();
    }

    /// Newest `dreamed_at` across every source, or null when nothing has
    /// been dreamed. Caller frees a non-null slice via the store allocator.
    pub fn lastDreamedAt(self: *Store) !?[]u8 {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT MAX(dreamed_at) AS entry_date FROM dream_state;",
            &.{},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        const date = rows.rows.items[0].date;
        if (date.len == 0) return null;
        return try self.allocator.dupe(u8, date);
    }

    pub fn entryDate(self: *Store, id: i64) ![]u8 {
        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, entry_date FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return error.NotFound;
        return try self.allocator.dupe(u8, rows.rows.items[0].date);
    }

    /// Decrypt chat events and keep user/assistant text. Caller frees
    /// `date`, `mentioned_on`, `text`, `user_text`, and `recent` via the store
    /// allocator.
    pub fn loadConversationText(self: *Store, id: i64) !ConversationText {
        var meta = ChatRows.init(self.allocator);
        defer meta.deinit();
        const meta_outcome = self.db.query(
            "SELECT id, created_at, title_locked FROM chat_conversation WHERE id = ?1;",
            &.{.{ .integer = id }},
            &meta,
            ChatRows.collect,
        );
        if (meta_outcome != .ok) return error.SqliteQueryFailed;
        if (meta.failed) return error.SqlitePageFailed;
        if (meta.rows.items.len == 0) return error.NotFound;
        const created = meta.rows.items[0].created_at;
        const title_locked = meta.rows.items[0].title_locked != 0;
        var day_buf: [10]u8 = undefined;
        const date = try self.allocator.dupe(u8, localDayOfInstant(created, &day_buf));
        errdefer self.allocator.free(date);

        var out = std.ArrayList(u8).empty;
        errdefer out.deinit(self.allocator);
        var user_out = std.ArrayList(u8).empty;
        errdefer user_out.deinit(self.allocator);
        var recent_ring = RecentMessages.init(self.allocator);
        defer recent_ring.deinit();
        // The time of the newest User message that has one.
        var newest_user_at: [24]u8 = undefined;
        var newest_user_len: usize = 0;
        // The day of each User message, and whether its time said so.
        var spans = std.ArrayList(topics_mod.DaySpan).empty;
        errdefer spans.deinit(self.allocator);
        var span_known = std.ArrayList(bool).empty;
        defer span_known.deinit(self.allocator);

        var last_seq: i64 = -1;
        while (true) {
            var event_rows = ChatEventRows.init(self.allocator);
            defer event_rows.deinit();
            const outcome = self.db.query(
                "SELECT seq, event, saved_at FROM chat_event WHERE conversation_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 32;",
                &.{ .{ .integer = id }, .{ .integer = last_seq } },
                &event_rows,
                ChatEventRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (event_rows.failed) return error.SqlitePageFailed;
            if (event_rows.rows.items.len == 0) break;
            for (event_rows.rows.items) |event_row| {
                last_seq = event_row.seq;
                var aad_buf: [80]u8 = undefined;
                const aad = chatEventAad(&aad_buf, id, event_row.seq);
                const plaintext = try self.decryptFromStorage(aad, event_row.event);
                defer self.allocator.free(plaintext);
                const from_user = try appendTranscriptEvent(&out, &user_out, &recent_ring, self.allocator, plaintext);
                if (from_user and event_row.saved_at.len == newest_user_at.len) {
                    @memcpy(&newest_user_at, event_row.saved_at);
                    newest_user_len = newest_user_at.len;
                }
                if (from_user) {
                    var span: topics_mod.DaySpan = .{ .end = user_out.items.len, .day = "0000-00-00".* };
                    var known = false;
                    if (event_row.saved_at.len == newest_user_at.len) {
                        var message_day: [10]u8 = undefined;
                        const day = localDayOfInstant(event_row.saved_at, &message_day);
                        if (day.len == span.day.len) {
                            @memcpy(&span.day, day);
                            known = true;
                        }
                    }
                    try spans.append(self.allocator, span);
                    try span_known.append(self.allocator, known);
                }
            }
        }

        const mentioned_on = try self.allocator.dupe(u8, if (newest_user_len > 0)
            localDayOfInstant(newest_user_at[0..newest_user_len], &day_buf)
        else
            date);
        errdefer self.allocator.free(mentioned_on);
        // A message with no time was written on the day the mention is dated.
        for (spans.items, span_known.items) |*span, known| {
            if (!known and mentioned_on.len == span.day.len) @memcpy(&span.day, mentioned_on);
        }

        const recent = try recent_ring.format();
        errdefer self.allocator.free(recent);
        const text = try out.toOwnedSlice(self.allocator);
        errdefer self.allocator.free(text);
        return .{
            .date = date,
            .mentioned_on = mentioned_on,
            .recent = recent,
            .text = text,
            .title_locked = title_locked,
            .user_text = try user_out.toOwnedSlice(self.allocator),
            .user_days = try spans.toOwnedSlice(self.allocator),
        };
    }

    pub fn listProfile(self: *Store, limit: i64, writer: *std.Io.Writer) !void {
        const take: i64 = @max(@min(limit, profile_recall_limit), 1);
        var rows = MemoryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, subject, fact, source_type, source_id FROM semantic_fact WHERE kind = 'profile' AND hidden = 0 ORDER BY id DESC LIMIT ?1;",
            &.{.{ .integer = take }},
            &rows,
            MemoryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;

        try writer.writeAll("{\"facts\":[");
        for (rows.rows.items, 0..) |row, index| {
            if (index > 0) try writer.writeAll(",");
            var subject_aad: [80]u8 = undefined;
            var fact_aad: [80]u8 = undefined;
            const subject = try self.decryptFromStorage(vault_mod.aadSemanticSubject(&subject_aad, row.id), row.subject);
            defer self.allocator.free(subject);
            const fact = try self.decryptFromStorage(vault_mod.aadSemanticFact(&fact_aad, row.id), row.fact);
            defer self.allocator.free(fact);
            try writer.writeAll("{\"id\":");
            try writer.print("{d}", .{row.id});
            try writer.writeAll(",\"subject\":");
            try writeJsonStringStreaming(writer, subject);
            try writer.writeAll(",\"fact\":");
            try writeJsonStringStreaming(writer, fact);
            try writeMemorySource(writer, row.source_type, row.source_id);
            try writer.writeByte('}');
        }
        try writer.writeAll("]}");
    }

    pub fn semanticSearchFacts(self: *Store, query_vector: []const f32, limit: i64, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var hits = std.ArrayList(MemoryHit).empty;
        var below_cutoff: i64 = 0;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, subject, fact, embedding, source_type, source_id
                \\FROM semantic_fact
                \\WHERE kind = 'fact' AND hidden = 0 AND id > ?1
                \\ORDER BY id
                \\LIMIT ?2;
            ,
                &.{ .{ .integer = last_id }, .{ .integer = page_size } },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                if (row.embedding.len == 0) continue;
                const vec = decodeVectorAlloc(a, row.embedding) catch |err| switch (err) {
                    error.InvalidEmbedding => continue,
                    else => |e| return e,
                };
                if (vec.len != query_vector.len) continue;
                const score = cosineSimilarity(query_vector, vec);
                if (score < min_memory_score) {
                    below_cutoff += 1;
                    continue;
                }
                var subject_aad: [80]u8 = undefined;
                var fact_aad: [80]u8 = undefined;
                const subject = try self.decryptFromStorage(vault_mod.aadSemanticSubject(&subject_aad, row.id), row.subject);
                defer self.allocator.free(subject);
                const fact = try self.decryptFromStorage(vault_mod.aadSemanticFact(&fact_aad, row.id), row.fact);
                defer self.allocator.free(fact);
                try hits.append(a, .{
                    .date = "",
                    .id = row.id,
                    .score = score,
                    .source_id = row.source_id,
                    .source_type = try a.dupe(u8, row.source_type),
                    .subject = try a.dupe(u8, subject),
                    .text = try a.dupe(u8, fact),
                });
            }
        }

        std.mem.sort(MemoryHit, hits.items, {}, MemoryHit.higherScore);
        try writer.writeAll("{\"results\":[");
        const count = @min(hits.items.len, take);
        for (hits.items[0..count], 0..) |hit, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.writeAll("{\"id\":");
            try writer.print("{d}", .{hit.id});
            try writer.writeAll(",\"subject\":");
            try writeJsonStringStreaming(writer, hit.subject);
            try writer.writeAll(",\"fact\":");
            try writeJsonStringStreaming(writer, hit.text);
            try writer.writeAll(",\"score\":");
            try writer.print("{d:.4}", .{hit.score});
            try writeMemorySource(writer, hit.source_type, hit.source_id);
            try writer.writeByte('}');
        }
        try writer.print("],\"belowCutoff\":{d}}}", .{below_cutoff});
    }

    pub fn semanticSearchEvents(self: *Store, query_vector: []const f32, limit: i64, writer: *std.Io.Writer) !void {
        const take: usize = @intCast(@max(@min(limit, 25), 1));
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var hits = std.ArrayList(MemoryHit).empty;
        var below_cutoff: i64 = 0;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, event AS fact, occurred_at, embedding, source_type, source_id
                \\FROM episodic_event
                \\WHERE hidden = 0 AND id > ?1
                \\ORDER BY id
                \\LIMIT ?2;
            ,
                &.{ .{ .integer = last_id }, .{ .integer = page_size } },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                const vec = decodeVectorAlloc(a, row.embedding) catch |err| switch (err) {
                    error.InvalidEmbedding => continue,
                    else => |e| return e,
                };
                if (vec.len != query_vector.len) continue;
                const score = cosineSimilarity(query_vector, vec);
                if (score < min_memory_score) {
                    below_cutoff += 1;
                    continue;
                }
                var aad_buf: [80]u8 = undefined;
                const event_text = try self.decryptFromStorage(vault_mod.aadEpisodicEvent(&aad_buf, row.id), row.fact);
                defer self.allocator.free(event_text);
                try hits.append(a, .{
                    .date = try a.dupe(u8, row.occurred_at),
                    .id = row.id,
                    .score = score,
                    .source_id = row.source_id,
                    .source_type = try a.dupe(u8, row.source_type),
                    .subject = "",
                    .text = try a.dupe(u8, event_text),
                });
            }
        }

        std.mem.sort(MemoryHit, hits.items, {}, MemoryHit.higherScore);
        try writer.writeAll("{\"results\":[");
        const count = @min(hits.items.len, take);
        for (hits.items[0..count], 0..) |hit, index| {
            if (index > 0) try writer.writeAll(",");
            try writer.writeAll("{\"id\":");
            try writer.print("{d}", .{hit.id});
            try writer.writeAll(",\"event\":");
            try writeJsonStringStreaming(writer, hit.text);
            try writer.writeAll(",\"occurredAt\":");
            try writeJsonStringStreaming(writer, hit.date);
            try writer.writeAll(",\"score\":");
            try writer.print("{d:.4}", .{hit.score});
            try writeMemorySource(writer, hit.source_type, hit.source_id);
            try writer.writeByte('}');
        }
        try writer.print("],\"belowCutoff\":{d}}}", .{below_cutoff});
    }

    pub fn listMemories(self: *Store, output: []u8) ![]const u8 {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const profile = try self.collectSemanticList(a, "profile");
        const facts = try self.collectSemanticList(a, "fact");
        const events = try self.collectEventList(a);

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"profile\":[");
        try writeMemoryList(&writer, profile, .profile);
        try writer.writeAll("],\"facts\":[");
        try writeMemoryList(&writer, facts, .fact);
        try writer.writeAll("],\"events\":[");
        try writeMemoryList(&writer, events, .event);
        try writer.writeAll("]}");
        return writer.buffered();
    }

    pub fn memorySearch(self: *Store, payload: []const u8, output: []u8) ![]const u8 {
        var string_buf: [4096]u8 = undefined;
        var used: usize = 0;
        const query = jsonString(payload, "query", &string_buf, &used) orelse return error.InvalidRequest;
        if (query.len == 0) {
            var empty = std.Io.Writer.fixed(output);
            try empty.writeAll("{\"hits\":[]}");
            return empty.buffered();
        }

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();

        var matches: std.ArrayList(MemorySearchMatch) = .empty;
        try appendMemorySearchHits(a, &matches, try self.collectSemanticList(a, "profile"), .profile, query);
        try appendMemorySearchHits(a, &matches, try self.collectSemanticList(a, "fact"), .fact, query);
        try appendMemorySearchHits(a, &matches, try self.collectEventList(a), .event, query);
        std.mem.sort(MemorySearchMatch, matches.items, {}, MemorySearchMatch.newerFirst);

        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("{\"hits\":[");
        for (matches.items[0..@min(matches.items.len, memory_search_max_hits)], 0..) |match, index| {
            if (index > 0) try writer.writeAll(",");
            try writeMemorySearchHit(&writer, match);
        }
        try writer.writeAll("]}");
        return writer.buffered();
    }

    pub fn saveMemory(self: *Store, input: MemorySaveInput) !i64 {
        const fact = std.mem.trim(u8, input.fact, " \t\r\n");
        const event = std.mem.trim(u8, input.event, " \t\r\n");
        const subject = std.mem.trim(u8, input.subject, " \t\r\n");
        const occurred_at = std.mem.trim(u8, input.occurred_at, " \t\r\n");
        switch (input.kind) {
            .profile => {
                if (fact.len == 0) return error.InvalidRequest;
                if (input.embedding != null) return error.InvalidRequest;
            },
            .fact => {
                if (subject.len == 0 or fact.len == 0) return error.InvalidRequest;
                if (input.embedding == null or input.embedding.?.len == 0) return error.InvalidEmbedding;
            },
            .event => {
                if (event.len == 0) return error.InvalidRequest;
                if (input.embedding == null or input.embedding.?.len == 0) return error.InvalidEmbedding;
            },
        }

        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        return switch (input.kind) {
            .event => self.writeEventMemory(a, input, event, occurred_at),
            .fact => self.writeSemanticMemory(a, input, "fact", subject, fact),
            .profile => self.writeSemanticMemory(
                a,
                input,
                "profile",
                if (subject.len == 0) "user" else subject,
                fact,
            ),
        };
    }

    pub fn deleteMemory(self: *Store, kind: MemoryKind, id: i64) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        switch (kind) {
            .event => {
                const existing = try self.loadEventMemory(a, id) orelse return error.NotFound;
                if (std.mem.eql(u8, existing.source_type, user_memory_source)) {
                    const outcome = self.db.exec(&.{.{
                        .sql = "DELETE FROM episodic_event WHERE id = ?1;",
                        .params = &.{.{ .integer = id }},
                    }});
                    if (outcome != .ok) return error.SqliteWriteFailed;
                    return;
                }
                const origin = if (existing.origin_text.len > 0) existing.origin_text else existing.text;
                try self.hideEventMemory(a, existing.id, origin);
            },
            .fact, .profile => {
                const expected: []const u8 = if (kind == .profile) "profile" else "fact";
                const existing = try self.loadSemanticMemory(a, id) orelse return error.NotFound;
                if (!std.mem.eql(u8, existing.kind, expected)) return error.NotFound;
                if (std.mem.eql(u8, existing.source_type, user_memory_source)) {
                    const outcome = self.db.exec(&.{.{
                        .sql = "DELETE FROM semantic_fact WHERE id = ?1;",
                        .params = &.{.{ .integer = id }},
                    }});
                    if (outcome != .ok) return error.SqliteWriteFailed;
                    return;
                }
                const origin = if (existing.origin_text.len > 0) existing.origin_text else existing.fact;
                try self.hideSemanticMemory(a, existing.id, origin);
            },
        }
    }

    fn collectSemanticList(self: *Store, arena: std.mem.Allocator, kind: []const u8) ![]MemoryListItem {
        var items = std.ArrayList(MemoryListItem).empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT id, subject, fact, updated_at, pinned, source_type, source_id
                \\FROM semantic_fact
                \\WHERE kind = ?1 AND hidden = 0 AND id > ?2
                \\ORDER BY id
                \\LIMIT ?3;
            ,
                &.{ .{ .text = kind }, .{ .integer = last_id }, .{ .integer = page_size } },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                var subject_aad: [80]u8 = undefined;
                var fact_aad: [80]u8 = undefined;
                const subject = try self.decryptFromStorage(vault_mod.aadSemanticSubject(&subject_aad, row.id), row.subject);
                defer self.allocator.free(subject);
                const fact = try self.decryptFromStorage(vault_mod.aadSemanticFact(&fact_aad, row.id), row.fact);
                defer self.allocator.free(fact);
                try items.append(arena, .{
                    .id = row.id,
                    .pinned = row.pinned != 0,
                    .source_id = row.source_id,
                    .source_type = try arena.dupe(u8, row.source_type),
                    .subject = try arena.dupe(u8, subject),
                    .text = try arena.dupe(u8, fact),
                    .updated_at = try arena.dupe(u8, row.updated_at),
                });
            }
        }
        std.mem.sort(MemoryListItem, items.items, {}, MemoryListItem.newerFirst);
        return items.items;
    }

    fn collectEventList(self: *Store, arena: std.mem.Allocator) ![]MemoryListItem {
        var items = std.ArrayList(MemoryListItem).empty;
        var last_id: i64 = 0;
        var page_size: i64 = 32;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                \\SELECT episodic_event.id,
                \\       episodic_event.event AS fact,
                \\       episodic_event.occurred_at,
                \\       episodic_event.updated_at,
                \\       episodic_event.pinned,
                \\       episodic_event.source_type,
                \\       episodic_event.source_id,
                \\       CASE
                \\         WHEN episodic_event.source_type = 'entry' THEN journal_entry.title
                \\         WHEN episodic_event.source_type = 'conversation' THEN chat_conversation.title
                \\         ELSE ''
                \\       END AS source_title
                \\FROM episodic_event
                \\LEFT JOIN journal_entry
                \\  ON episodic_event.source_type = 'entry'
                \\ AND episodic_event.source_id = journal_entry.id
                \\LEFT JOIN chat_conversation
                \\  ON episodic_event.source_type = 'conversation'
                \\ AND episodic_event.source_id = chat_conversation.id
                \\WHERE episodic_event.hidden = 0 AND episodic_event.id > ?1
                \\ORDER BY episodic_event.id
                \\LIMIT ?2;
            ,
                &.{ .{ .integer = last_id }, .{ .integer = page_size } },
                &rows,
                MemoryRows.collect,
            );
            if (outcome == .rejected and page_size > 1) {
                page_size = @max(1, @divTrunc(page_size, 2));
                continue;
            }
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                var aad_buf: [80]u8 = undefined;
                const event_text = try self.decryptFromStorage(vault_mod.aadEpisodicEvent(&aad_buf, row.id), row.fact);
                defer self.allocator.free(event_text);
                const source_title = try self.decryptEventSourceTitle(row.source_type, row.source_title);
                defer self.allocator.free(source_title);
                try items.append(arena, .{
                    .id = row.id,
                    .occurred_at = try arena.dupe(u8, row.occurred_at),
                    .pinned = row.pinned != 0,
                    .source_id = row.source_id,
                    .source_title = try arena.dupe(u8, source_title),
                    .source_type = try arena.dupe(u8, row.source_type),
                    .text = try arena.dupe(u8, event_text),
                    .updated_at = try arena.dupe(u8, row.updated_at),
                });
            }
        }
        std.mem.sort(MemoryListItem, items.items, {}, MemoryListItem.laterEventFirst);
        return items.items;
    }

    fn writeSemanticMemory(
        self: *Store,
        arena: std.mem.Allocator,
        input: MemorySaveInput,
        kind: []const u8,
        subject: []const u8,
        fact: []const u8,
    ) !i64 {
        if (input.id) |id| {
            const existing = try self.loadSemanticMemory(arena, id) orelse return error.NotFound;
            if (!std.mem.eql(u8, existing.kind, kind)) return error.NotFound;
            const origin = if (existing.origin_text.len > 0) existing.origin_text else existing.fact;
            try self.updateSemanticMemory(arena, id, subject, fact, origin, input.embedding, input.model_name);
            return id;
        }
        const id = try self.maxTableId("semantic_fact") + 1;
        var subject_aad: [80]u8 = undefined;
        var fact_aad: [80]u8 = undefined;
        const stored_subject = if (self.vault) |v|
            try v.encryptField(arena, vault_mod.aadSemanticSubject(&subject_aad, id), subject)
        else
            subject;
        const stored_fact = if (self.vault) |v|
            try v.encryptField(arena, vault_mod.aadSemanticFact(&fact_aad, id), fact)
        else
            fact;
        const params = try arena.alloc(native_sdk.relational_store.Value, 8);
        params[0] = .{ .integer = id };
        params[1] = .{ .text = kind };
        params[2] = .{ .text = stored_subject };
        params[3] = .{ .text = stored_fact };
        params[4] = if (input.embedding) |vec|
            .{ .blob = try encodeVector(arena, vec) }
        else
            .null_value;
        params[5] = .{ .text = user_memory_source };
        params[6] = .{ .integer = 0 };
        params[7] = .{ .text = input.model_name };
        const outcome = self.db.exec(&.{.{
            .sql = "INSERT INTO semantic_fact (id, kind, subject, fact, embedding, source_type, source_id, model, pinned, hidden, origin_text, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 0, '', strftime('%Y-%m-%dT%H:%M:%fZ','now'));",
            .params = params,
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
        return id;
    }

    fn writeEventMemory(
        self: *Store,
        arena: std.mem.Allocator,
        input: MemorySaveInput,
        event: []const u8,
        occurred_at: []const u8,
    ) !i64 {
        const embedding = input.embedding orelse return error.InvalidEmbedding;
        if (input.id) |id| {
            const existing = try self.loadEventMemory(arena, id) orelse return error.NotFound;
            const origin = if (existing.origin_text.len > 0) existing.origin_text else existing.text;
            try self.updateEventMemory(arena, id, event, occurred_at, origin, embedding, input.model_name);
            return id;
        }
        const id = try self.maxTableId("episodic_event") + 1;
        var aad_buf: [80]u8 = undefined;
        const stored_event = if (self.vault) |v|
            try v.encryptField(arena, vault_mod.aadEpisodicEvent(&aad_buf, id), event)
        else
            event;
        const params = try arena.alloc(native_sdk.relational_store.Value, 7);
        params[0] = .{ .integer = id };
        params[1] = .{ .text = stored_event };
        params[2] = .{ .text = occurred_at };
        params[3] = .{ .blob = try encodeVector(arena, embedding) };
        params[4] = .{ .text = user_memory_source };
        params[5] = .{ .integer = 0 };
        params[6] = .{ .text = input.model_name };
        const outcome = self.db.exec(&.{.{
            .sql = "INSERT INTO episodic_event (id, event, occurred_at, embedding, source_type, source_id, model, pinned, hidden, origin_text, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, 0, '', strftime('%Y-%m-%dT%H:%M:%fZ','now'));",
            .params = params,
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
        return id;
    }

    fn updateSemanticMemory(
        self: *Store,
        arena: std.mem.Allocator,
        id: i64,
        subject: []const u8,
        fact: []const u8,
        origin: []const u8,
        embedding: ?[]const f32,
        model_name: []const u8,
    ) !void {
        var subject_aad: [80]u8 = undefined;
        var fact_aad: [80]u8 = undefined;
        var origin_aad: [80]u8 = undefined;
        const stored_subject = if (self.vault) |v|
            try v.encryptField(arena, vault_mod.aadSemanticSubject(&subject_aad, id), subject)
        else
            subject;
        const stored_fact = if (self.vault) |v|
            try v.encryptField(arena, vault_mod.aadSemanticFact(&fact_aad, id), fact)
        else
            fact;
        const stored_origin = try encryptOrigin(self, arena, vault_mod.aadSemanticOrigin(&origin_aad, id), origin);
        const outcome = if (embedding) |vec| blk: {
            const params = try arena.alloc(native_sdk.relational_store.Value, 6);
            params[0] = .{ .text = stored_subject };
            params[1] = .{ .text = stored_fact };
            params[2] = .{ .text = stored_origin };
            params[3] = .{ .blob = try encodeVector(arena, vec) };
            params[4] = .{ .text = model_name };
            params[5] = .{ .integer = id };
            break :blk self.db.exec(&.{.{
                .sql = "UPDATE semantic_fact SET subject = ?1, fact = ?2, origin_text = ?3, embedding = ?4, model = ?5, pinned = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?6;",
                .params = params,
            }});
        } else blk: {
            const params = try arena.alloc(native_sdk.relational_store.Value, 4);
            params[0] = .{ .text = stored_subject };
            params[1] = .{ .text = stored_fact };
            params[2] = .{ .text = stored_origin };
            params[3] = .{ .integer = id };
            break :blk self.db.exec(&.{.{
                .sql = "UPDATE semantic_fact SET subject = ?1, fact = ?2, origin_text = ?3, pinned = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?4;",
                .params = params,
            }});
        };
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    fn updateEventMemory(
        self: *Store,
        arena: std.mem.Allocator,
        id: i64,
        event: []const u8,
        occurred_at: []const u8,
        origin: []const u8,
        embedding: []const f32,
        model_name: []const u8,
    ) !void {
        var event_aad: [80]u8 = undefined;
        var origin_aad: [80]u8 = undefined;
        const stored_event = if (self.vault) |v|
            try v.encryptField(arena, vault_mod.aadEpisodicEvent(&event_aad, id), event)
        else
            event;
        const stored_origin = try encryptOrigin(self, arena, vault_mod.aadEpisodicOrigin(&origin_aad, id), origin);
        const params = try arena.alloc(native_sdk.relational_store.Value, 6);
        params[0] = .{ .text = stored_event };
        params[1] = .{ .text = occurred_at };
        params[2] = .{ .text = stored_origin };
        params[3] = .{ .blob = try encodeVector(arena, embedding) };
        params[4] = .{ .text = model_name };
        params[5] = .{ .integer = id };
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE episodic_event SET event = ?1, occurred_at = ?2, origin_text = ?3, embedding = ?4, model = ?5, pinned = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?6;",
            .params = params,
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    fn hideSemanticMemory(self: *Store, arena: std.mem.Allocator, id: i64, origin: []const u8) !void {
        var origin_aad: [80]u8 = undefined;
        const stored_origin = try encryptOrigin(self, arena, vault_mod.aadSemanticOrigin(&origin_aad, id), origin);
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE semantic_fact SET pinned = 1, hidden = 1, origin_text = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?2;",
            .params = &.{ .{ .text = stored_origin }, .{ .integer = id } },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    fn hideEventMemory(self: *Store, arena: std.mem.Allocator, id: i64, origin: []const u8) !void {
        var origin_aad: [80]u8 = undefined;
        const stored_origin = try encryptOrigin(self, arena, vault_mod.aadEpisodicOrigin(&origin_aad, id), origin);
        const outcome = self.db.exec(&.{.{
            .sql = "UPDATE episodic_event SET pinned = 1, hidden = 1, origin_text = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?2;",
            .params = &.{ .{ .text = stored_origin }, .{ .integer = id } },
        }});
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    fn loadSemanticMemory(self: *Store, arena: std.mem.Allocator, id: i64) !?LoadedSemantic {
        var rows = MemoryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, kind, subject, fact, origin_text, source_type, source_id, pinned, hidden FROM semantic_fact WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            MemoryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        const row = rows.rows.items[0];
        var subject_aad: [80]u8 = undefined;
        var fact_aad: [80]u8 = undefined;
        var origin_aad: [80]u8 = undefined;
        const subject = try self.decryptFromStorage(vault_mod.aadSemanticSubject(&subject_aad, row.id), row.subject);
        defer self.allocator.free(subject);
        const fact = try self.decryptFromStorage(vault_mod.aadSemanticFact(&fact_aad, row.id), row.fact);
        defer self.allocator.free(fact);
        const origin = if (row.origin_text.len == 0)
            ""
        else blk: {
            const decrypted = try self.decryptFromStorage(vault_mod.aadSemanticOrigin(&origin_aad, row.id), row.origin_text);
            defer self.allocator.free(decrypted);
            break :blk try arena.dupe(u8, decrypted);
        };
        return .{
            .fact = try arena.dupe(u8, fact),
            .hidden = row.hidden,
            .id = row.id,
            .kind = try arena.dupe(u8, row.kind),
            .origin_text = origin,
            .pinned = row.pinned,
            .source_id = row.source_id,
            .source_type = try arena.dupe(u8, row.source_type),
            .subject = try arena.dupe(u8, subject),
        };
    }

    fn loadEventMemory(self: *Store, arena: std.mem.Allocator, id: i64) !?LoadedEvent {
        var rows = MemoryRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            "SELECT id, event AS fact, occurred_at, origin_text, source_type, source_id, pinned, hidden FROM episodic_event WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            MemoryRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        if (rows.rows.items.len == 0) return null;
        const row = rows.rows.items[0];
        var event_aad: [80]u8 = undefined;
        var origin_aad: [80]u8 = undefined;
        const event_text = try self.decryptFromStorage(vault_mod.aadEpisodicEvent(&event_aad, row.id), row.fact);
        defer self.allocator.free(event_text);
        const origin = if (row.origin_text.len == 0)
            ""
        else blk: {
            const decrypted = try self.decryptFromStorage(vault_mod.aadEpisodicOrigin(&origin_aad, row.id), row.origin_text);
            defer self.allocator.free(decrypted);
            break :blk try arena.dupe(u8, decrypted);
        };
        return .{
            .hidden = row.hidden,
            .id = row.id,
            .occurred_at = try arena.dupe(u8, row.occurred_at),
            .origin_text = origin,
            .pinned = row.pinned,
            .source_id = row.source_id,
            .source_type = try arena.dupe(u8, row.source_type),
            .text = try arena.dupe(u8, event_text),
        };
    }

    fn encryptOrigin(self: *Store, arena: std.mem.Allocator, aad: []const u8, origin: []const u8) ![]const u8 {
        if (origin.len == 0) return "";
        if (self.vault) |v| return v.encryptField(arena, aad, origin);
        return origin;
    }

    fn maxTableId(self: *Store, comptime table: []const u8) !i64 {
        var counts = CountRows{};
        const outcome = self.db.query(
            "SELECT COALESCE(MAX(id), 0) AS n FROM " ++ table ++ ";",
            &.{},
            &counts,
            CountRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (counts.failed) return error.SqlitePageFailed;
        return counts.value;
    }

    fn insertEntry(
        self: *Store,
        date: []const u8,
        title: []const u8,
        body: []const u8,
        word_count: i64,
        format: []const u8,
    ) !i64 {
        const stored_title = try self.encryptForStorage(vault_mod.aad_entry_title, title);
        defer self.allocator.free(stored_title);
        const stored_body = try self.encryptForStorage(vault_mod.aad_entry_body, body);
        defer self.allocator.free(stored_body);
        // The id comes from entry_id_counter, not from SQLite's MAX(id) + 1,
        // so it is never an id a deleted entry had. The insert moves the counter.
        const insert_outcome = self.db.exec(&.{
            .{
                .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count, body_format, updated_at) VALUES ((SELECT last_id + 1 FROM entry_id_counter WHERE slot = 1), ?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'));",
                .params = &.{
                    .{ .text = date },
                    .{ .text = stored_title },
                    .{ .text = stored_body },
                    .{ .integer = word_count },
                    .{ .text = format },
                },
            },
        });
        if (insert_outcome != .ok) return error.SqliteWriteFailed;

        var rows = QueryRows.init(self.allocator);
        defer rows.deinit();
        // RelationalStore.query uses a separate read connection on disk, so
        // last_insert_rowid() would be 0 after exec(). The insert moved the
        // counter to the new row's id, which the reader sees after commit.
        const outcome = self.db.query(
            "SELECT last_id AS id FROM entry_id_counter WHERE slot = 1;",
            &.{},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok or rows.failed or rows.rows.items.len == 0) return error.SqliteQueryFailed;
        return rows.rows.items[0].id;
    }

    fn updateEntry(
        self: *Store,
        id: i64,
        date: []const u8,
        title: []const u8,
        body: []const u8,
        word_count: i64,
        format: []const u8,
    ) !void {
        const stored_title = try self.encryptForStorage(vault_mod.aad_entry_title, title);
        defer self.allocator.free(stored_title);
        const stored_body = try self.encryptForStorage(vault_mod.aad_entry_body, body);
        defer self.allocator.free(stored_body);
        const outcome = self.db.exec(&.{
            .{
                .sql = "UPDATE journal_entry SET entry_date = ?1, title = ?2, body = ?3, word_count = ?4, body_format = ?5, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?6;",
                .params = &.{
                    .{ .text = date },
                    .{ .text = stored_title },
                    .{ .text = stored_body },
                    .{ .integer = word_count },
                    .{ .text = format },
                    .{ .integer = id },
                },
            },
        });
        if (outcome != .ok) return error.SqliteWriteFailed;
    }

    /// Return true if any non-empty protected field lacks the ciphertext
    /// prefix. The query mirrors the fields visited by `setRowsEncrypted`.
    pub fn hasPlaintextProtectedFields(self: *Store) !bool {
        const sql =
            \\SELECT 'found' AS key, 'true' AS value WHERE EXISTS (
            \\  SELECT 1 FROM journal_entry
            \\  WHERE (length(title) > 0 AND substr(title, 1, length(?1)) <> ?1)
            \\     OR (length(body) > 0 AND substr(body, 1, length(?1)) <> ?1)
            \\  UNION ALL
            \\  SELECT 1 FROM entry_embedding
            \\  WHERE length(chunk_text) > 0 AND substr(chunk_text, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM entry_summary
            \\  WHERE length(summary) > 0 AND substr(summary, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM chat_conversation
            \\  WHERE length(title) > 0 AND substr(title, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM chat_event
            \\  WHERE length(event) > 0 AND substr(event, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM chat_embedding
            \\  WHERE length(chunk_text) > 0 AND substr(chunk_text, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM chat_summary
            \\  WHERE length(summary) > 0 AND substr(summary, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM semantic_fact
            \\  WHERE (length(subject) > 0 AND substr(subject, 1, length(?1)) <> ?1)
            \\     OR (length(fact) > 0 AND substr(fact, 1, length(?1)) <> ?1)
            \\     OR (length(origin_text) > 0 AND substr(origin_text, 1, length(?1)) <> ?1)
            \\  UNION ALL
            \\  SELECT 1 FROM episodic_event
            \\  WHERE (length(event) > 0 AND substr(event, 1, length(?1)) <> ?1)
            \\     OR (length(origin_text) > 0 AND substr(origin_text, 1, length(?1)) <> ?1)
            \\  UNION ALL
            \\  SELECT 1 FROM topic
            \\  WHERE length(name) > 0 AND substr(name, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM topic_alias
            \\  WHERE length(alias) > 0 AND substr(alias, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM topic_line
            \\  WHERE (length(text) > 0 AND substr(text, 1, length(?1)) <> ?1)
            \\     OR (length(origin_text) > 0 AND substr(origin_text, 1, length(?1)) <> ?1)
            \\  UNION ALL
            \\  SELECT 1 FROM topic_line_source
            \\  WHERE length(quote) > 0 AND substr(quote, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM topic_note
            \\  WHERE length(note) > 0 AND substr(note, 1, length(?1)) <> ?1
            \\  UNION ALL
            \\  SELECT 1 FROM agent_instruction
            \\  WHERE key = 'user' AND length(value) > 0
            \\    AND substr(value, 1, length(?1)) <> ?1
            \\);
        ;
        var rows = KvRows.init(self.allocator);
        defer rows.deinit();
        const outcome = self.db.query(
            sql,
            &.{.{ .text = vault_mod.field_prefix }},
            &rows,
            KvRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        return rows.rows.items.len > 0;
    }

    /// Rewrite every stored field into (or out of) the encrypted form. The
    /// caller persists the operation flag before the walk, and the prefix
    /// keeps reads correct if a crash leaves a mixed state. `updated_at` is
    /// left alone so embeddings and summaries do not go stale.
    pub fn setRowsEncrypted(self: *Store, encrypting: bool) !void {
        const v = self.vault orelse return error.VaultUnavailable;

        var last_id: i64 = 0;
        while (true) {
            var rows = QueryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT id, title FROM journal_entry WHERE id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_id }},
                &rows,
                QueryRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                const stored_body = try self.loadStoredColumn("journal_entry", "body", row.id);
                defer self.allocator.free(stored_body);
                const new_title = try rewriteField(self.allocator, v, encrypting, vault_mod.aad_entry_title, row.title);
                defer self.allocator.free(new_title);
                const new_body = try rewriteField(self.allocator, v, encrypting, vault_mod.aad_entry_body, stored_body);
                defer self.allocator.free(new_body);
                if (std.mem.eql(u8, new_title, row.title) and std.mem.eql(u8, new_body, stored_body)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE journal_entry SET title = ?1, body = ?2 WHERE id = ?3;",
                    .params = &.{ .{ .text = new_title }, .{ .text = new_body }, .{ .integer = row.id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_rowid: i64 = 0;
        while (true) {
            var rows = ChunkTextRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT rowid, chunk_text FROM entry_embedding WHERE rowid > ?1 ORDER BY rowid LIMIT 32;",
                &.{.{ .integer = last_rowid }},
                &rows,
                ChunkTextRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_rowid = row.rowid;
                const new_text = try rewriteField(self.allocator, v, encrypting, vault_mod.aad_chunk_text, row.text);
                defer self.allocator.free(new_text);
                if (std.mem.eql(u8, new_text, row.text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE entry_embedding SET chunk_text = ?1 WHERE rowid = ?2;",
                    .params = &.{ .{ .text = new_text }, .{ .integer = row.rowid } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        // INTEGER PRIMARY KEY `entry_id` is the rowid. `SELECT rowid` names the
        // column `entry_id`, so page by `entry_id` and alias it for ChunkTextRows.
        var last_summary_id: i64 = 0;
        while (true) {
            var rows = ChunkTextRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT entry_id AS rowid, summary AS chunk_text FROM entry_summary WHERE entry_id > ?1 ORDER BY entry_id LIMIT 32;",
                &.{.{ .integer = last_summary_id }},
                &rows,
                ChunkTextRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_summary_id = row.rowid;
                const new_text = try rewriteField(self.allocator, v, encrypting, vault_mod.aad_entry_summary, row.text);
                defer self.allocator.free(new_text);
                if (std.mem.eql(u8, new_text, row.text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE entry_summary SET summary = ?1 WHERE entry_id = ?2;",
                    .params = &.{ .{ .text = new_text }, .{ .integer = row.rowid } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_chat_id: i64 = 0;
        while (true) {
            var rows = ChatRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT id, title FROM chat_conversation WHERE id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_chat_id }},
                &rows,
                ChatRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_chat_id = row.id;
                const new_title = try rewriteField(self.allocator, v, encrypting, vault_mod.aad_chat_title, row.title);
                defer self.allocator.free(new_title);
                if (std.mem.eql(u8, new_title, row.title)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE chat_conversation SET title = ?1 WHERE id = ?2;",
                    .params = &.{ .{ .text = new_title }, .{ .integer = row.id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_event_conversation: i64 = 0;
        var last_event_seq: i64 = -1;
        while (true) {
            var rows = ChatEventRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT conversation_id, seq, event FROM chat_event WHERE conversation_id > ?1 OR (conversation_id = ?1 AND seq > ?2) ORDER BY conversation_id, seq LIMIT 32;",
                &.{ .{ .integer = last_event_conversation }, .{ .integer = last_event_seq } },
                &rows,
                ChatEventRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_event_conversation = row.conversation_id;
                last_event_seq = row.seq;
                var aad_buf: [80]u8 = undefined;
                const aad = chatEventAad(&aad_buf, row.conversation_id, row.seq);
                const new_event = try rewriteField(self.allocator, v, encrypting, aad, row.event);
                defer self.allocator.free(new_event);
                if (std.mem.eql(u8, new_event, row.event)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE chat_event SET event = ?1 WHERE conversation_id = ?2 AND seq = ?3;",
                    .params = &.{ .{ .text = new_event }, .{ .integer = row.conversation_id }, .{ .integer = row.seq } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_chat_embed_rowid: i64 = 0;
        while (true) {
            var rows = ChatEmbedRewriteRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT rowid, conversation_id, chunk_index, chunk_text FROM chat_embedding WHERE rowid > ?1 ORDER BY rowid LIMIT 32;",
                &.{.{ .integer = last_chat_embed_rowid }},
                &rows,
                ChatEmbedRewriteRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_chat_embed_rowid = row.rowid;
                var aad_buf: [80]u8 = undefined;
                const aad = vault_mod.aadChatChunk(&aad_buf, row.conversation_id, row.chunk_index);
                const new_text = try rewriteField(self.allocator, v, encrypting, aad, row.text);
                defer self.allocator.free(new_text);
                if (std.mem.eql(u8, new_text, row.text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE chat_embedding SET chunk_text = ?1 WHERE rowid = ?2;",
                    .params = &.{ .{ .text = new_text }, .{ .integer = row.rowid } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_chat_summary_id: i64 = 0;
        while (true) {
            var rows = ChunkTextRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT conversation_id AS rowid, summary AS chunk_text FROM chat_summary WHERE conversation_id > ?1 ORDER BY conversation_id LIMIT 32;",
                &.{.{ .integer = last_chat_summary_id }},
                &rows,
                ChunkTextRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_chat_summary_id = row.rowid;
                var aad_buf: [80]u8 = undefined;
                const aad = vault_mod.aadChatSummary(&aad_buf, row.rowid);
                const new_text = try rewriteField(self.allocator, v, encrypting, aad, row.text);
                defer self.allocator.free(new_text);
                if (std.mem.eql(u8, new_text, row.text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE chat_summary SET summary = ?1 WHERE conversation_id = ?2;",
                    .params = &.{ .{ .text = new_text }, .{ .integer = row.rowid } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_fact_id: i64 = 0;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT id, subject, fact, origin_text FROM semantic_fact WHERE id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_fact_id }},
                &rows,
                MemoryRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_fact_id = row.id;
                var subject_aad: [80]u8 = undefined;
                var fact_aad: [80]u8 = undefined;
                var origin_aad: [80]u8 = undefined;
                const new_subject = try rewriteField(self.allocator, v, encrypting, vault_mod.aadSemanticSubject(&subject_aad, row.id), row.subject);
                defer self.allocator.free(new_subject);
                const new_fact = try rewriteField(self.allocator, v, encrypting, vault_mod.aadSemanticFact(&fact_aad, row.id), row.fact);
                defer self.allocator.free(new_fact);
                const new_origin = if (row.origin_text.len == 0)
                    row.origin_text
                else
                    try rewriteField(self.allocator, v, encrypting, vault_mod.aadSemanticOrigin(&origin_aad, row.id), row.origin_text);
                defer if (row.origin_text.len > 0) self.allocator.free(new_origin);
                if (std.mem.eql(u8, new_subject, row.subject) and
                    std.mem.eql(u8, new_fact, row.fact) and
                    std.mem.eql(u8, new_origin, row.origin_text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE semantic_fact SET subject = ?1, fact = ?2, origin_text = ?3 WHERE id = ?4;",
                    .params = &.{ .{ .text = new_subject }, .{ .text = new_fact }, .{ .text = new_origin }, .{ .integer = row.id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        var last_event_id: i64 = 0;
        while (true) {
            var rows = MemoryRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT id, event AS fact, origin_text FROM episodic_event WHERE id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_event_id }},
                &rows,
                MemoryRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_event_id = row.id;
                var aad_buf: [80]u8 = undefined;
                var origin_aad: [80]u8 = undefined;
                const new_event = try rewriteField(self.allocator, v, encrypting, vault_mod.aadEpisodicEvent(&aad_buf, row.id), row.fact);
                defer self.allocator.free(new_event);
                const new_origin = if (row.origin_text.len == 0)
                    row.origin_text
                else
                    try rewriteField(self.allocator, v, encrypting, vault_mod.aadEpisodicOrigin(&origin_aad, row.id), row.origin_text);
                defer if (row.origin_text.len > 0) self.allocator.free(new_origin);
                if (std.mem.eql(u8, new_event, row.fact) and std.mem.eql(u8, new_origin, row.origin_text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE episodic_event SET event = ?1, origin_text = ?2 WHERE id = ?3;",
                    .params = &.{ .{ .text = new_event }, .{ .text = new_origin }, .{ .integer = row.id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }

        try self.rewriteTopicNames(v, encrypting, false);
        try self.rewriteTopicNames(v, encrypting, true);
        try self.rewriteTopicLines(v, encrypting);
        try self.rewriteLineQuotes(v, encrypting);
        try self.rewriteTopicNotes(v, encrypting);

        {
            var rows = KvRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(
                "SELECT key, value FROM agent_instruction;",
                &.{},
                &rows,
                KvRows.collect,
            );
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            for (rows.rows.items) |row| {
                if (!std.mem.eql(u8, row.key, agent_user_instruction_key)) continue;
                const new_value = try rewriteField(self.allocator, v, encrypting, vault_mod.aad_agent_user, row.value);
                defer self.allocator.free(new_value);
                if (std.mem.eql(u8, new_value, row.value)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE agent_instruction SET value = ?1 WHERE key = ?2;",
                    .params = &.{ .{ .text = new_value }, .{ .text = row.key } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }
    }

    /// The encryption walk for topic names, or for their other names, 32 rows at
    /// a time. Each row's label names its id, so a ciphertext moved to another
    /// row does not open.
    fn rewriteTopicNames(self: *Store, v: *vault_mod.Vault, encrypting: bool, comptime aliases: bool) !void {
        const select_sql = if (aliases)
            "SELECT id, topic_id, alias AS text, 0 AS hidden FROM topic_alias WHERE id > ?1 ORDER BY id LIMIT 32;"
        else
            "SELECT id, id AS topic_id, name AS text, hidden FROM topic WHERE id > ?1 ORDER BY id LIMIT 32;";
        const update_sql = if (aliases)
            "UPDATE topic_alias SET alias = ?1 WHERE id = ?2;"
        else
            "UPDATE topic SET name = ?1 WHERE id = ?2;";
        var last_id: i64 = 0;
        while (true) {
            var rows = TopicNameRows.init(self.allocator);
            defer rows.deinit();
            const outcome = self.db.query(select_sql, &.{.{ .integer = last_id }}, &rows, TopicNameRows.collect);
            if (outcome != .ok) return error.SqliteQueryFailed;
            if (rows.failed) return error.SqlitePageFailed;
            if (rows.rows.items.len == 0) break;
            for (rows.rows.items) |row| {
                last_id = row.id;
                var aad_buf: [80]u8 = undefined;
                const aad = if (aliases) vault_mod.aadTopicAlias(&aad_buf, row.id) else vault_mod.aadTopicName(&aad_buf, row.id);
                const new_text = try rewriteField(self.allocator, v, encrypting, aad, row.text);
                defer self.allocator.free(new_text);
                if (std.mem.eql(u8, new_text, row.text)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = update_sql,
                    .params = &.{ .{ .text = new_text }, .{ .integer = row.id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }
    }

    /// The encryption walk for the lines of topic pages and About you: each line's
    /// text and the wording Dream wrote before an edit, 32 rows at a time. Each
    /// label names its line, so a ciphertext moved to another line does not open.
    fn rewriteTopicLines(self: *Store, v: *vault_mod.Vault, encrypting: bool) !void {
        var last_id: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT id, text, origin_text FROM topic_line WHERE id > ?1 ORDER BY id LIMIT 32;",
                &.{.{ .integer = last_id }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "id");
                last_id = id;
                var aad: [96]u8 = undefined;
                const text = grid.text(row, "text");
                const origin = grid.text(row, "origin_text");
                const new_text = try rewriteField(self.allocator, v, encrypting, vault_mod.aadTopicLineText(&aad, id), text);
                defer self.allocator.free(new_text);
                var origin_aad: [96]u8 = undefined;
                const new_origin = if (origin.len == 0)
                    origin
                else
                    try rewriteField(self.allocator, v, encrypting, vault_mod.aadTopicLineOrigin(&origin_aad, id), origin);
                defer if (origin.len > 0) self.allocator.free(new_origin);
                if (std.mem.eql(u8, new_text, text) and std.mem.eql(u8, new_origin, origin)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE topic_line SET text = ?1, origin_text = ?2 WHERE id = ?3;",
                    .params = &.{
                        .{ .text = new_text },
                        if (origin.len == 0) .null_value else .{ .text = new_origin },
                        .{ .integer = id },
                    },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }
    }

    /// The encryption walk for the quotes that support a line, 32 rows at a time.
    /// A quote's label names its line and its source.
    fn rewriteLineQuotes(self: *Store, v: *vault_mod.Vault, encrypting: bool) !void {
        var last_line: i64 = 0;
        var last_type: []u8 = try self.allocator.dupe(u8, "");
        defer self.allocator.free(last_type);
        var last_source: i64 = 0;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT line_id, source_type, source_id, quote FROM topic_line_source " ++
                    "WHERE (line_id, source_type, source_id) > (?1, ?2, ?3) ORDER BY line_id, source_type, source_id LIMIT 32;",
                &.{ .{ .integer = last_line }, .{ .text = last_type }, .{ .integer = last_source } },
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const line_id = grid.int(row, "line_id");
                const source_type = grid.text(row, "source_type");
                const source_id = grid.int(row, "source_id");
                const next_type = try self.allocator.dupe(u8, source_type);
                self.allocator.free(last_type);
                last_type = next_type;
                last_line = line_id;
                last_source = source_id;
                var aad: [160]u8 = undefined;
                const quote = grid.text(row, "quote");
                const new_quote = try rewriteField(self.allocator, v, encrypting, vault_mod.aadTopicLineQuote(&aad, line_id, source_type, source_id), quote);
                defer self.allocator.free(new_quote);
                if (std.mem.eql(u8, new_quote, quote)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE topic_line_source SET quote = ?1 WHERE line_id = ?2 AND source_type = ?3 AND source_id = ?4;",
                    .params = &.{ .{ .text = new_quote }, .{ .integer = line_id }, .{ .text = source_type }, .{ .integer = source_id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }
    }

    /// The encryption walk for notes, 32 rows at a time. Id 0 is About you.
    fn rewriteTopicNotes(self: *Store, v: *vault_mod.Vault, encrypting: bool) !void {
        var last_id: i64 = -1;
        while (true) {
            var grid = try self.queryGrid(
                "SELECT topic_id, note FROM topic_note WHERE topic_id > ?1 ORDER BY topic_id LIMIT 32;",
                &.{.{ .integer = last_id }},
            );
            defer grid.deinit();
            if (grid.len() == 0) break;
            for (0..grid.len()) |row| {
                const id = grid.int(row, "topic_id");
                last_id = id;
                var aad: [96]u8 = undefined;
                const note = grid.text(row, "note");
                const new_note = try rewriteField(self.allocator, v, encrypting, vault_mod.aadTopicNote(&aad, id), note);
                defer self.allocator.free(new_note);
                if (std.mem.eql(u8, new_note, note)) continue;
                const write_outcome = self.db.exec(&.{.{
                    .sql = "UPDATE topic_note SET note = ?1 WHERE topic_id = ?2;",
                    .params = &.{ .{ .text = new_note }, .{ .integer = id } },
                }});
                if (write_outcome != .ok) return error.SqliteWriteFailed;
            }
        }
    }

    /// Zero the bytes of deleted or overwritten rows from now on. The setting
    /// is per-connection, so main re-applies it on every launch.
    pub fn setSecureDelete(self: *Store, on: bool) !void {
        try self.db.write_db.exec(if (on) "PRAGMA secure_delete=ON;" else "PRAGMA secure_delete=OFF;");
    }

    /// Remove overwritten bytes from the database file: checkpoint the WAL so
    /// old frames are gone, then rebuild the file so free pages come back
    /// without them. Uses the writer connection directly because VACUUM cannot
    /// run inside a transaction and the relational authorizer denies the ATTACH
    /// that VACUUM performs internally. The reader is closed for the rebuild;
    /// VACUUM needs exclusive access to the file.
    ///
    /// `setRelationalAuthorizer` is supposed to run under the store writer
    /// lock. Only the loop thread touches SQLite, so this stays single-threaded.
    pub fn scrubStorage(self: *Store) !void {
        if (self.fail_next_scrub) {
            self.fail_next_scrub = false;
            return error.Busy;
        }
        const had_reader = self.db.read_db != null;
        if (self.db.read_db) |*read| {
            read.close();
            self.db.read_db = null;
        }

        try self.db.write_db.setRelationalAuthorizer(false);
        var first_err: ?anyerror = null;
        self.checkpointAndVacuum() catch |err| {
            first_err = err;
        };
        self.db.write_db.setRelationalAuthorizer(true) catch |err| {
            if (first_err == null) first_err = err;
        };
        if (had_reader and self.db.read_db == null) {
            reopenReader(self) catch |err| {
                if (first_err == null) first_err = err;
            };
        }
        if (first_err) |err| return err;
    }

    fn checkpointAndVacuum(self: *Store) !void {
        try self.db.write_db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        try self.db.write_db.exec("VACUUM;");
        try self.db.write_db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    }
};

fn reopenReader(self: *Store) !void {
    var read_db = try @TypeOf(self.db.write_db).open(self.db.path);
    errdefer read_db.close();
    try read_db.exec("PRAGMA busy_timeout=250;");
    try read_db.exec("PRAGMA foreign_keys=ON;");
    try read_db.exec("PRAGMA query_only=ON;");
    try read_db.installRelationalAuthorizer();
    self.db.read_db = read_db;
}

fn rewriteField(allocator: std.mem.Allocator, v: *vault_mod.Vault, encrypting: bool, aad: []const u8, stored: []const u8) ![]u8 {
    if (encrypting) {
        if (vault_mod.Vault.isEncryptedField(stored)) {
            // Authenticate a prefixed value before treating it as ciphertext.
            // A plaintext prefix collision is encrypted as ordinary text.
            const opened = v.decryptField(allocator, aad, stored) catch |err| switch (err) {
                error.CorruptField => return v.encryptField(allocator, aad, stored),
                else => return err,
            };
            allocator.free(opened);
            return allocator.dupe(u8, stored);
        }
        return v.encryptField(allocator, aad, stored);
    }
    if (!try vault_mod.Vault.hasCiphertextEnvelope(allocator, stored)) {
        return allocator.dupe(u8, stored);
    }
    return v.decryptField(allocator, aad, stored);
}

const SearchMatch = struct {
    row: QueryRows.Row,
    excerpt: []const u8,

    fn newestFirst(_: void, first: SearchMatch, second: SearchMatch) bool {
        return switch (std.mem.order(u8, first.row.date, second.row.date)) {
            .gt => true,
            .lt => false,
            .eq => first.row.id > second.row.id,
        };
    }
};

pub const ChatEventRole = enum {
    assistant,
    user,

    fn json(self: ChatEventRole) []const u8 {
        return switch (self) {
            .assistant => "assistant",
            .user => "user",
        };
    }
};

const ChatSearchMatch = struct {
    conversation_id: i64,
    excerpt: []const u8,
    role: ?ChatEventRole,
    seq: ?i64,
    title: []const u8,
    updated_at: []const u8,

    fn newerFirst(_: void, first: ChatSearchMatch, second: ChatSearchMatch) bool {
        return switch (std.mem.order(u8, first.updated_at, second.updated_at)) {
            .gt => true,
            .lt => false,
            .eq => blk: {
                const first_seq = first.seq orelse -1;
                const second_seq = second.seq orelse -1;
                if (first_seq != second_seq) break :blk first_seq > second_seq;
                break :blk first.conversation_id > second.conversation_id;
            },
        };
    }
};

fn capNewestMessageHits(matches: *std.ArrayList(ChatSearchMatch), before: usize, max_hits: usize) void {
    const added = matches.items.len - before;
    if (added <= max_hits) return;
    const drop = added - max_hits;
    const kept = matches.items[before + drop ..];
    std.mem.copyForwards(ChatSearchMatch, matches.items[before..][0..kept.len], kept);
    matches.shrinkRetainingCapacity(before + kept.len);
}

const SemanticHit = struct {
    id: i64,
    date: []const u8,
    title: []const u8,
    snippet: []const u8,
    score: f32,

    fn higherScore(_: void, first: SemanticHit, second: SemanticHit) bool {
        return first.score > second.score;
    }
};

/// The score an entry's summary vector and its chunk vectors each need to count
/// as a match.
const EntryCutoffs = struct {
    summary: f32 = min_summary_score,
    chunk: f32 = min_chunk_score,
};

/// Where an entry stands in a search by meaning so far.
const EntryMatch = struct {
    /// The summary's score, when it reached the summary cutoff.
    summary: ?f32 = null,
    /// The best chunk's score, when one reached the chunk cutoff, and which
    /// chunk it is.
    chunk: ?f32 = null,
    chunk_index: i64 = 0,
    /// Some vector of the entry could be compared with the query.
    compared: bool = false,

    /// The better of the two scores, or null when neither reached its cutoff.
    fn best(self: EntryMatch) ?f32 {
        const summary = self.summary orelse return self.chunk;
        const chunk = self.chunk orelse return summary;
        return @max(summary, chunk);
    }

    /// Whether the summary is the text that scored best. It wins a tie.
    fn fromSummary(self: EntryMatch) bool {
        const summary = self.summary orelse return false;
        const chunk = self.chunk orelse return true;
        return summary >= chunk;
    }
};

const EntryVector = union(enum) { summary, chunk: i64 };

/// An entry and the score of one of its vectors.
const ScoredId = struct {
    id: i64,
    score: f32,

    fn ranksBefore(_: void, first: ScoredId, second: ScoredId) bool {
        if (first.score != second.score) return first.score > second.score;
        return first.id < second.id;
    }
};

/// The ids of `scored`, best first.
fn rankedIds(a: std.mem.Allocator, scored: []ScoredId) ![]const i64 {
    std.mem.sort(ScoredId, scored, {}, ScoredId.ranksBefore);
    const ids = try a.alloc(i64, scored.len);
    for (scored, ids) |item, *id| id.* = item.id;
    return ids;
}

/// Compare one stored vector with the query and record the result on its
/// entry. A vector is compared only when `readable` is true, it decodes, and
/// it is as long as the query. It becomes the entry's best of its kind when it
/// scores at least `cutoff` and beats the best so far.
fn noteEntryVector(
    matches: *std.AutoHashMap(i64, EntryMatch),
    query_vector: []const f32,
    entry_id: i64,
    blob: []const u8,
    readable: bool,
    kind: EntryVector,
    cutoff: f32,
) !void {
    const slot = try matches.getOrPut(entry_id);
    if (!slot.found_existing) slot.value_ptr.* = .{};
    if (!readable) return;
    const score = cosineSimilarityStored(query_vector, blob) orelse return;
    const match = slot.value_ptr;
    match.compared = true;
    if (score < cutoff) return;
    switch (kind) {
        .summary => {
            if (match.summary == null or score > match.summary.?) match.summary = score;
        },
        .chunk => |index| {
            if (match.chunk == null or score > match.chunk.?) {
                match.chunk = score;
                match.chunk_index = index;
            }
        },
    }
}

/// Scores the vectors of each page as the store hands it over, so a scan
/// copies none of them. A page holds `id` and `embedding`, and
/// `embed_version` for a summary or `chunk_index` for a chunk. The collector
/// keeps the last row it read, which the next page starts after. Scoring a
/// vector twice changes nothing, so a page the store refuses partway through
/// can be read again.
const VectorScanRows = struct {
    matches: *std.AutoHashMap(i64, EntryMatch),
    query_vector: []const f32,
    cutoff: f32,
    kind: enum { summary, chunk },
    rows: usize = 0,
    last_entry: i64 = 0,
    last_chunk: i64 = -1,
    failed: bool = false,

    const Column = enum { id, chunk_index, embed_version, embedding, other };

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *VectorScanRows = @ptrCast(@alignCast(context));
        self.notePage(bytes) catch {
            self.failed = true;
        };
    }

    fn notePage(self: *VectorScanRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var columns: [8]Column = undefined;
        if (column_count > columns.len) return error.TooManyColumns;
        for (columns[0..column_count]) |*column| {
            column.* = std.meta.stringToEnum(Column, try readBytes(bytes, &at)) orelse .other;
        }
        for (0..row_count) |_| {
            var entry_id: i64 = 0;
            var chunk_index: i64 = 0;
            var embed_version: i64 = 0;
            var embedding: []const u8 = &.{};
            for (columns[0..column_count]) |column| {
                const cell = try readCell(bytes, &at);
                switch (column) {
                    .id => entry_id = cellInteger(cell),
                    .chunk_index => chunk_index = cellInteger(cell),
                    .embed_version => embed_version = cellInteger(cell),
                    .embedding => embedding = switch (cell) {
                        .text, .blob => |value| value,
                        else => &.{},
                    },
                    .other => {},
                }
            }
            switch (self.kind) {
                // A summary from an older recipe has a vector that does not
                // fit a query made now. It waits to be embedded again.
                .summary => try noteEntryVector(self.matches, self.query_vector, entry_id, embedding, embed_version >= summary_embed_version, .summary, self.cutoff),
                .chunk => try noteEntryVector(self.matches, self.query_vector, entry_id, embedding, true, .{ .chunk = chunk_index }, self.cutoff),
            }
            self.rows += 1;
            self.last_entry = entry_id;
            self.last_chunk = chunk_index;
        }
    }
};

/// A chat message a search kept. `score` is its cosine, and null when only a
/// word of the query found it. `vector` is how its vector stood, which says
/// how to count it if words alone held it and the word ranking drops it.
const ChatHit = struct {
    conversation_id: i64,
    saved_at: ?[]const u8,
    score: ?f32,
    seq: i64,
    vector: VectorScore,
};

/// How one stored vector stands against the query.
const VectorScore = union(enum) {
    /// The vector cannot be compared with the query: it does not decode, or it
    /// has another length.
    unreadable,
    /// It was compared and scored under the cutoff.
    below,
    /// It scored at least the cutoff.
    kept: f32,
};

fn scoreVector(query_vector: []const f32, blob: []const u8, cutoff: f32) VectorScore {
    const score = cosineSimilarityStored(query_vector, blob) orelse return .unreadable;
    return if (score < cutoff) .below else .{ .kept = score };
}

/// Counts a message that was not kept: under the cutoff, or not comparable.
fn countMiss(vector: VectorScore, below_cutoff: *i64, unreadable: *i64) void {
    switch (vector) {
        .below => below_cutoff.* += 1,
        .unreadable => unreadable.* += 1,
        .kept => unreachable,
    }
}

/// The earlier of two optional ISO instants, which sort as text.
fn earlierInstant(first: ?[]const u8, second: ?[]const u8) ?[]const u8 {
    const left = first orelse return second;
    const right = second orelse return first;
    return if (std.mem.order(u8, left, right) == .gt) right else left;
}

/// The later of two optional ISO instants.
fn laterInstant(first: ?[]const u8, second: ?[]const u8) ?[]const u8 {
    const left = first orelse return second;
    const right = second orelse return first;
    return if (std.mem.order(u8, left, right) == .lt) right else left;
}

/// A chat with messages inside a listed range, and its first and last.
const ActiveChat = struct {
    first_at: []const u8,
    id: i64,
    last_at: []const u8,

    fn earlierFirst(_: void, first: ActiveChat, second: ActiveChat) bool {
        return switch (std.mem.order(u8, first.first_at, second.first_at)) {
            .lt => true,
            .gt => false,
            .eq => first.id < second.id,
        };
    }
};

const WindowMessage = struct {
    role: ChatEventRole,
    saved_at: ?[]const u8,
    seq: i64,
    text: []const u8,
};

const MemoryHit = struct {
    date: []const u8,
    id: i64,
    score: f32,
    source_id: i64,
    source_type: []const u8,
    subject: []const u8,
    text: []const u8,

    fn higherScore(_: void, first: MemoryHit, second: MemoryHit) bool {
        return first.score > second.score;
    }
};

const MemoryListItem = struct {
    id: i64,
    occurred_at: []const u8 = "",
    pinned: bool,
    source_id: i64,
    source_title: []const u8 = "",
    source_type: []const u8,
    subject: []const u8 = "",
    text: []const u8,
    updated_at: []const u8,

    fn newerFirst(_: void, first: MemoryListItem, second: MemoryListItem) bool {
        return switch (std.mem.order(u8, first.updated_at, second.updated_at)) {
            .gt => true,
            .lt => false,
            .eq => first.id > second.id,
        };
    }

    fn laterEventFirst(_: void, first: MemoryListItem, second: MemoryListItem) bool {
        const first_dated = isEventDate(first.occurred_at);
        const second_dated = isEventDate(second.occurred_at);
        if (!first_dated and !second_dated) {
            return first.id > second.id;
        }
        if (!first_dated) return false;
        if (!second_dated) return true;
        return switch (std.mem.order(u8, first.occurred_at, second.occurred_at)) {
            .gt => true,
            .lt => false,
            .eq => first.id > second.id,
        };
    }
};

const MemorySearchMatch = struct {
    excerpt: []const u8,
    item: MemoryListItem,
    kind: MemoryKind,

    fn newerFirst(_: void, first: MemorySearchMatch, second: MemorySearchMatch) bool {
        return MemoryListItem.newerFirst({}, first.item, second.item);
    }
};

fn appendMemorySearchHits(
    arena: std.mem.Allocator,
    matches: *std.ArrayList(MemorySearchMatch),
    items: []const MemoryListItem,
    kind: MemoryKind,
    query: []const u8,
) !void {
    for (items) |item| {
        if (!memorySearchItemMatches(kind, item, query)) continue;
        const excerpt_buf = try arena.alloc(u8, 160);
        try matches.append(arena, .{
            .excerpt = memorySearchExcerpt(kind, item, query, excerpt_buf),
            .item = item,
            .kind = kind,
        });
    }
}

fn memorySearchItemMatches(kind: MemoryKind, item: MemoryListItem, query: []const u8) bool {
    return switch (kind) {
        .profile, .event => std.ascii.indexOfIgnoreCase(item.text, query) != null,
        .fact => std.ascii.indexOfIgnoreCase(item.subject, query) != null or
            std.ascii.indexOfIgnoreCase(item.text, query) != null,
    };
}

fn memorySearchExcerpt(kind: MemoryKind, item: MemoryListItem, query: []const u8, buf: []u8) []const u8 {
    return switch (kind) {
        .profile => excerptFor("", item.text, query, buf),
        .fact => excerptFor(item.text, "", query, buf),
        .event => excerptFor(item.text, "", query, buf),
    };
}

fn writeMemorySearchHit(writer: *std.Io.Writer, match: MemorySearchMatch) !void {
    try writer.writeAll("{\"kind\":");
    try writeJsonStringStreaming(writer, @tagName(match.kind));
    try writer.writeAll(",\"id\":");
    try writer.print("{d}", .{match.item.id});
    try writer.writeAll(",\"subject\":");
    try writeJsonStringStreaming(writer, if (match.kind == .fact) match.item.subject else "");
    try writer.writeAll(",\"fact\":");
    try writeJsonStringStreaming(writer, if (match.kind == .event) "" else match.item.text);
    try writer.writeAll(",\"event\":");
    try writeJsonStringStreaming(writer, if (match.kind == .event) match.item.text else "");
    try writer.writeAll(",\"excerpt\":");
    try writeJsonStringStreaming(writer, match.excerpt);
    try writer.writeAll(",\"updatedAt\":");
    try writeJsonStringStreaming(writer, match.item.updated_at);
    try writer.writeAll(",\"occurredAt\":");
    try writeJsonStringStreaming(writer, if (match.kind == .event) match.item.occurred_at else "");
    try writer.writeAll(",\"sourceTitle\":");
    try writeJsonStringStreaming(writer, if (match.kind == .event) match.item.source_title else "");
    try writer.writeByte('}');
}

fn isEventDate(value: []const u8) bool {
    if (value.len < 10) return false;
    inline for (.{ 0, 1, 2, 3, 5, 6, 8, 9 }) |index| {
        if (value[index] < '0' or value[index] > '9') return false;
    }
    return value[4] == '-' and value[7] == '-';
}

const LoadedSemantic = struct {
    fact: []const u8,
    hidden: i64,
    id: i64,
    kind: []const u8,
    origin_text: []const u8,
    pinned: i64,
    source_id: i64,
    source_type: []const u8,
    subject: []const u8,
};

const LoadedEvent = struct {
    hidden: i64,
    id: i64,
    occurred_at: []const u8,
    origin_text: []const u8,
    pinned: i64,
    source_id: i64,
    source_type: []const u8,
    text: []const u8,
};

fn writeMemoryList(writer: *std.Io.Writer, items: []const MemoryListItem, kind: MemoryKind) !void {
    for (items, 0..) |item, index| {
        if (index > 0) try writer.writeAll(",");
        try writer.writeAll("{\"id\":");
        try writer.print("{d}", .{item.id});
        switch (kind) {
            .profile => {
                try writer.writeAll(",\"fact\":");
                try writeJsonStringStreaming(writer, item.text);
            },
            .fact => {
                try writer.writeAll(",\"subject\":");
                try writeJsonStringStreaming(writer, item.subject);
                try writer.writeAll(",\"fact\":");
                try writeJsonStringStreaming(writer, item.text);
            },
            .event => {
                try writer.writeAll(",\"event\":");
                try writeJsonStringStreaming(writer, item.text);
                try writer.writeAll(",\"occurredAt\":");
                try writeJsonStringStreaming(writer, item.occurred_at);
                try writer.writeAll(",\"sourceTitle\":");
                try writeJsonStringStreaming(writer, item.source_title);
            },
        }
        try writer.writeAll(",\"updatedAt\":");
        try writeJsonStringStreaming(writer, item.updated_at);
        try writer.writeAll(",\"pinned\":");
        try writer.writeAll(if (item.pinned) "true" else "false");
        try writeMemorySource(writer, item.source_type, item.source_id);
        try writer.writeByte('}');
    }
}

fn encodeVector(allocator: std.mem.Allocator, vec: []const f32) ![]u8 {
    const blob = try allocator.alloc(u8, vec.len * @sizeOf(f32));
    for (vec, 0..) |val, vi| {
        const bits: u32 = @bitCast(val);
        std.mem.writeInt(u32, blob[vi * 4 ..][0..4], bits, .little);
    }
    return blob;
}

const RecentMessages = struct {
    allocator: std.mem.Allocator,
    roles: [chat_title_recent_messages]ChatEventRole = undefined,
    texts: [chat_title_recent_messages][]u8 = undefined,
    start: usize = 0,
    count: usize = 0,

    fn init(allocator: std.mem.Allocator) RecentMessages {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *RecentMessages) void {
        var i: usize = 0;
        while (i < self.count) : (i += 1) {
            const index = (self.start + i) % chat_title_recent_messages;
            self.allocator.free(self.texts[index]);
        }
        self.count = 0;
    }

    fn push(self: *RecentMessages, role: ChatEventRole, text: []const u8) !void {
        const owned = try self.allocator.dupe(u8, text);
        if (self.count < chat_title_recent_messages) {
            self.roles[self.count] = role;
            self.texts[self.count] = owned;
            self.count += 1;
            return;
        }
        const index = self.start;
        self.allocator.free(self.texts[index]);
        self.roles[index] = role;
        self.texts[index] = owned;
        self.start = (self.start + 1) % chat_title_recent_messages;
    }

    fn format(self: *const RecentMessages) ![]u8 {
        var out = std.ArrayList(u8).empty;
        errdefer out.deinit(self.allocator);
        var i: usize = 0;
        while (i < self.count) : (i += 1) {
            const index = (self.start + i) % chat_title_recent_messages;
            try appendLabeledMessage(&out, self.allocator, self.roles[index], self.texts[index]);
        }
        return out.toOwnedSlice(self.allocator);
    }
};

fn appendLabeledMessage(
    out: *std.ArrayList(u8),
    allocator: std.mem.Allocator,
    role: ChatEventRole,
    text: []const u8,
) !void {
    const label: []const u8 = switch (role) {
        .assistant => "Sage",
        .user => "User",
    };
    if (out.items.len > 0) try out.appendSlice(allocator, "\n\n");
    try out.appendSlice(allocator, label);
    try out.appendSlice(allocator, ": ");
    try out.appendSlice(allocator, text);
}

/// Adds a User or Sage message event to the transcript in `out`, and a User
/// message to `user_out` as well. Any other event adds nothing. Returns true
/// for a User message.
fn appendTranscriptEvent(
    out: *std.ArrayList(u8),
    user_out: *std.ArrayList(u8),
    recent: *RecentMessages,
    allocator: std.mem.Allocator,
    raw: []const u8,
) !bool {
    var parsed = std.json.parseFromSlice(std.json.Value, allocator, raw, .{ .allocate = .alloc_always }) catch return false;
    defer parsed.deinit();
    const extracted = readChatEventText(parsed.value) orelse return false;
    try appendLabeledMessage(out, allocator, extracted.role, extracted.text);
    if (extracted.role == .user) try appendLabeledMessage(user_out, allocator, .user, extracted.text);
    try recent.push(extracted.role, extracted.text);
    return extracted.role == .user;
}

const ChatEventMessage = struct { role: ChatEventRole, text: []u8 };

/// The role and trimmed text of a User or Sage message event, or null for
/// any other event. The caller frees `text` with `allocator`.
fn chatEventMessage(allocator: std.mem.Allocator, raw: []const u8) !?ChatEventMessage {
    var parsed = std.json.parseFromSlice(std.json.Value, allocator, raw, .{ .allocate = .alloc_always }) catch return null;
    defer parsed.deinit();
    const extracted = readChatEventText(parsed.value) orelse return null;
    return .{ .role = extracted.role, .text = try allocator.dupe(u8, extracted.text) };
}

/// Whether a decrypted chat event is a User or Sage message with text. Most
/// events are not, so a look for the type names skips parsing them.
fn chatEventIsMessage(allocator: std.mem.Allocator, raw: []const u8) !bool {
    if (std.mem.indexOf(u8, raw, "delivery.consumed") == null and
        std.mem.indexOf(u8, raw, "content.completed") == null and
        std.mem.indexOf(u8, raw, "message.received") == null and
        std.mem.indexOf(u8, raw, "message.completed") == null) return false;
    const message = try chatEventMessage(allocator, raw) orelse return false;
    allocator.free(message.text);
    return true;
}

pub const ChatEventText = struct {
    role: ChatEventRole,
    /// The text with surrounding white space trimmed. Never empty.
    text: []const u8,
    /// The text as eve stored it.
    raw: []const u8,
};

/// The role and text of a User or Sage message event, or null for any other
/// event. The text points into `value`.
///
/// Chats saved since eve 1.0 hold stream version 27 events: what you sent is
/// the first text part of `delivery.consumed`, and each piece of Sage's text
/// is a `content.completed` with `kind` "text", for both the reply and the
/// narration before a tool call. Chats saved with an earlier eve hold
/// `message.received` and `message.completed` until Chat converts them, and
/// both kinds read the same way.
pub fn readChatEventText(value: std.json.Value) ?ChatEventText {
    if (value != .object) return null;
    const obj = value.object;
    const type_val = obj.get("type") orelse return null;
    if (type_val != .string) return null;
    const data_val = obj.get("data") orelse return null;
    if (data_val != .object) return null;
    const data = data_val.object;
    const role: ChatEventRole, const text_val: ?std.json.Value = if (std.mem.eql(u8, type_val.string, "delivery.consumed"))
        .{ .user, firstTextPart(data.get("parts")) }
    else if (std.mem.eql(u8, type_val.string, "content.completed")) blk: {
        const kind = data.get("kind") orelse return null;
        if (kind != .string or !std.mem.eql(u8, kind.string, "text")) return null;
        break :blk .{ .assistant, data.get("value") };
    } else if (std.mem.eql(u8, type_val.string, "message.received"))
        .{ .user, data.get("message") }
    else if (std.mem.eql(u8, type_val.string, "message.completed"))
        .{ .assistant, data.get("message") }
    else
        return null;
    const message_val = text_val orelse return null;
    if (message_val != .string) return null;
    const trimmed = std.mem.trim(u8, message_val.string, " \t\r\n");
    if (trimmed.len == 0) return null;
    return .{ .role = role, .text = trimmed, .raw = message_val.string };
}

/// The time eve recorded for a converted event, `meta.at`, when it reads as
/// one of Sage's timestamps. eve's converter writes the Unix epoch for an
/// event that had no time, so a year before 2000 counts as none.
fn convertedEventStamp(allocator: std.mem.Allocator, raw: []const u8) !?[]const u8 {
    var parsed = std.json.parseFromSlice(std.json.Value, allocator, raw, .{ .allocate = .alloc_always }) catch return null;
    defer parsed.deinit();
    if (parsed.value != .object) return null;
    const meta = parsed.value.object.get("meta") orelse return null;
    if (meta != .object) return null;
    const at = meta.object.get("at") orelse return null;
    if (at != .string or !isSavedAtTimestamp(at.string)) return null;
    if (std.mem.order(u8, at.string[0..4], "2000") == .lt) return null;
    return try allocator.dupe(u8, at.string);
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ`, the shape `saved_at` uses.
fn isSavedAtTimestamp(text: []const u8) bool {
    const shape = "dddd-dd-ddTdd:dd:dd.dddZ";
    if (text.len != shape.len) return false;
    for (text, shape) |char, want| {
        if (want == 'd') {
            if (!std.ascii.isDigit(char)) return false;
        } else if (char != want) return false;
    }
    return true;
}

/// The first text part with text in a `delivery.consumed` part list. Chat
/// sends one text part per message.
fn firstTextPart(parts_val: ?std.json.Value) ?std.json.Value {
    const parts = parts_val orelse return null;
    if (parts != .array) return null;
    for (parts.array.items) |part| {
        if (part != .object) continue;
        const kind = part.object.get("kind") orelse continue;
        if (kind != .string or !std.mem.eql(u8, kind.string, "text")) continue;
        const text = part.object.get("text") orelse continue;
        if (text != .string) continue;
        if (std.mem.trim(u8, text.string, " \t\r\n").len == 0) continue;
        return text;
    }
    return null;
}

fn profileTextSeen(existing: []const []const u8, incoming: []const NewFact, candidate: []const u8) bool {
    for (existing) |item| {
        if (profileTextEqual(item, candidate)) return true;
    }
    for (incoming) |item| {
        if (!std.mem.eql(u8, item.kind, "profile")) continue;
        if (profileTextEqual(item.fact, candidate)) return true;
    }
    return false;
}

fn profileTextEqual(left: []const u8, right: []const u8) bool {
    return std.ascii.eqlIgnoreCase(
        std.mem.trim(u8, left, " \t\r\n"),
        std.mem.trim(u8, right, " \t\r\n"),
    );
}

fn memoryTextSeen(existing: []const []const u8, candidate: []const u8) bool {
    for (existing) |item| {
        if (profileTextEqual(item, candidate)) return true;
    }
    return false;
}

fn writeChatThinking(writer: *std.Io.Writer, thinking: ?i64) !void {
    if (thinking) |value| {
        try writer.writeAll(if (value == 0) "false" else "true");
    } else {
        try writer.writeAll("null");
    }
}

fn writeChatContextLength(writer: *std.Io.Writer, context_length: ?i64) !void {
    if (context_length) |value| {
        try writer.print("{d}", .{value});
    } else {
        try writer.writeAll("null");
    }
}

fn chatThinkingValue(thinking: ?bool) native_sdk.relational_store.Value {
    return if (thinking) |value|
        .{ .integer = if (value) 1 else 0 }
    else
        .null_value;
}

fn chatContextLengthValue(context_length: ?i64) native_sdk.relational_store.Value {
    return if (context_length) |value|
        .{ .integer = value }
    else
        .null_value;
}

fn readChatThinking(payload: []const u8) !?bool {
    const raw = jsonRaw(payload, "thinking") orelse return null;
    if (std.mem.eql(u8, raw, "null")) return null;
    if (std.mem.eql(u8, raw, "true")) return true;
    if (std.mem.eql(u8, raw, "false")) return false;
    return error.InvalidRequest;
}

fn writeChatMeta(writer: *std.Io.Writer, id: i64, title: []const u8, updated_at: []const u8) !void {
    try writer.writeAll("{\"id\":");
    try writer.print("{d}", .{id});
    try writer.writeAll(",\"title\":");
    try writeJsonString(writer, title);
    try writer.writeAll(",\"updatedAt\":");
    try writeJsonString(writer, updated_at);
    try writer.writeByte('}');
}

fn writeChatSearchHit(writer: *std.Io.Writer, match: ChatSearchMatch) !void {
    try writer.writeAll("{\"conversationId\":");
    try writer.print("{d}", .{match.conversation_id});
    try writer.writeAll(",\"title\":");
    try writeJsonString(writer, match.title);
    try writer.writeAll(",\"updatedAt\":");
    try writeJsonString(writer, match.updated_at);
    try writer.writeAll(",\"excerpt\":");
    try writeJsonString(writer, match.excerpt);
    try writer.writeAll(",\"role\":");
    if (match.role) |role| {
        try writeJsonString(writer, role.json());
    } else {
        try writer.writeAll("null");
    }
    try writer.writeAll(",\"seq\":");
    if (match.seq) |seq| {
        try writer.print("{d}", .{seq});
    } else {
        try writer.writeAll("null");
    }
    try writer.writeByte('}');
}

pub fn cosineSimilarity(left: []const f32, right: []const f32) f32 {
    const n = @min(left.len, right.len);
    var dot: f32 = 0;
    var left_norm: f32 = 0;
    var right_norm: f32 = 0;
    var i: usize = 0;
    while (i < n) : (i += 1) {
        dot += left[i] * right[i];
        left_norm += left[i] * left[i];
        right_norm += right[i] * right[i];
    }
    const denom = @sqrt(left_norm) * @sqrt(right_norm);
    if (denom == 0) return 0;
    return dot / denom;
}

/// `cosineSimilarity` of `query` and a stored vector, read straight from its
/// bytes, so a scan of thousands of vectors allocates nothing for them. Null
/// when the bytes are not a vector as long as the query.
///
/// It adds eight numbers at a time, so its sums can differ from
/// `cosineSimilarity` in the last bits. A test holds the two together.
fn cosineSimilarityStored(query: []const f32, blob: []const u8) ?f32 {
    if (blob.len < 4 or blob.len != query.len * @sizeOf(f32)) return null;
    const sums = storedDotSums(query, blob);
    const denom = @sqrt(sums.left_norm) * @sqrt(sums.right_norm);
    if (denom == 0) return 0;
    return sums.dot / denom;
}

const DotSums = struct { dot: f32, left_norm: f32, right_norm: f32 };

/// The dot product of `query` and the little-endian vector in `blob`, and the
/// squared length of each. The caller checks that `blob` holds exactly
/// `query.len` numbers. The loops run once per number of every vector a
/// search reads, so they take eight numbers at a time. The build's own bounds
/// checks stay on: turning them off here measured no faster.
fn storedDotSums(query: []const f32, blob: []const u8) DotSums {
    std.debug.assert(blob.len == query.len * @sizeOf(f32));
    const lanes = 8;
    const Lanes = @Vector(lanes, f32);
    var dot: Lanes = @splat(0);
    var left_norm: Lanes = @splat(0);
    var right_norm: Lanes = @splat(0);
    var index: usize = 0;
    // The stored bytes are little-endian. A big-endian machine reads them
    // one number at a time below.
    if (comptime @import("builtin").cpu.arch.endian() == .little) {
        while (index + lanes <= query.len) : (index += lanes) {
            const left: Lanes = query[index..][0..lanes].*;
            const right: Lanes = @bitCast(blob[index * @sizeOf(f32) ..][0 .. lanes * @sizeOf(f32)].*);
            dot += left * right;
            left_norm += left * left;
            right_norm += right * right;
        }
    }
    var sums: DotSums = .{
        .dot = @reduce(.Add, dot),
        .left_norm = @reduce(.Add, left_norm),
        .right_norm = @reduce(.Add, right_norm),
    };
    while (index < query.len) : (index += 1) {
        const left = query[index];
        const right: f32 = @bitCast(std.mem.readInt(u32, blob[index * @sizeOf(f32) ..][0..4], .little));
        sums.dot += left * right;
        sums.left_norm += left * left;
        sums.right_norm += right * right;
    }
    return sums;
}

fn decodeVectorAlloc(allocator: std.mem.Allocator, blob: []const u8) ![]f32 {
    if (blob.len < 4 or blob.len % 4 != 0) return error.InvalidEmbedding;
    const count = blob.len / 4;
    const vec = try allocator.alloc(f32, count);
    var i: usize = 0;
    while (i < count) : (i += 1) {
        const bits = std.mem.readInt(u32, blob[i * 4 ..][0..4], .little);
        vec[i] = @bitCast(bits);
    }
    return vec;
}

/// Collects (rowid, chunk_text) rows for the encryption rewrite pass.
const ChunkTextRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        rowid: i64 = 0,
        text: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) ChunkTextRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *ChunkTextRows) void {
        for (self.rows.items) |row| {
            if (row.text.len > 0) self.allocator.free(row.text);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *ChunkTextRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *ChunkTextRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [8][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer if (row.text.len > 0) self.allocator.free(row.text);
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                if (std.mem.eql(u8, names[index], "rowid")) {
                    row.rowid = cellInteger(cell);
                } else if (std.mem.eql(u8, names[index], "chunk_text")) {
                    row.text = switch (cell) {
                        .text, .blob => |cell_bytes| try self.allocator.dupe(u8, cell_bytes),
                        else => try self.allocator.dupe(u8, ""),
                    };
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

const ChatEmbedRewriteRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        chunk_index: i64 = 0,
        conversation_id: i64 = 0,
        rowid: i64 = 0,
        text: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) ChatEmbedRewriteRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *ChatEmbedRewriteRows) void {
        for (self.rows.items) |row| {
            if (row.text.len > 0) self.allocator.free(row.text);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *ChatEmbedRewriteRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *ChatEmbedRewriteRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [8][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer if (row.text.len > 0) self.allocator.free(row.text);
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "rowid")) {
                    row.rowid = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "conversation_id")) {
                    row.conversation_id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "chunk_index")) {
                    row.chunk_index = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "chunk_text")) {
                    row.text = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

/// The condition for a source the names step has not read, or read before the
/// current `topics.names_version`. A source with no `dream_state` row is
/// pending for extraction already, so the NULL this gives it does not matter.
const names_pending_sql = std.fmt.comptimePrint("dream_state.scan_version < {d}", .{topics_mod.names_version});

/// The same for the About you step and `dream_state.about_version`.
const about_pending_sql = std.fmt.comptimePrint("dream_state.about_version < {d}", .{topics_mod.about_version});

/// What Dream would work through. `?1` is 1 in a memory build, where a source
/// whose `scan_version` is below `topics.names_version` is pending too. The
/// list and the count read the same rows, so the sidebar dot matches a run.
///
/// `needs_names` is 1 for a source with a names step to run: one pending for
/// extraction, whose text an edit changed, and one the step has not read. It is
/// 0 whenever `?1` is 0. A source that is pending only for `scan_version` has
/// `needs_memory_extraction` 0, so the step runs alone and the source's
/// memories stay as they are.
const dream_pending_select = std.fmt.comptimePrint(dream_pending_template, .{ names_pending_sql, about_pending_sql });

const dream_pending_template =
    \\SELECT 'entry' AS source_type, journal_entry.id AS source_id,
    \\  CASE WHEN dream_state.dreamed_at IS NULL OR dream_state.dreamed_at < journal_entry.updated_at
    \\    THEN 1 ELSE 0 END AS needs_memory_extraction,
    \\  CASE WHEN ?1 = 1 AND (dream_state.dreamed_at IS NULL
    \\    OR dream_state.dreamed_at < journal_entry.updated_at
    \\    OR {0s})
    \\    THEN 1 ELSE 0 END AS needs_names,
    \\  CASE WHEN ?1 = 1 AND (dream_state.dreamed_at IS NULL
    \\    OR dream_state.dreamed_at < journal_entry.updated_at
    \\    OR {1s})
    \\    THEN 1 ELSE 0 END AS needs_about
    \\FROM journal_entry
    \\LEFT JOIN dream_state
    \\  ON dream_state.source_type = 'entry'
    \\ AND dream_state.source_id = journal_entry.id
    \\LEFT JOIN entry_summary
    \\  ON entry_summary.entry_id = journal_entry.id
    \\LEFT JOIN (
    \\  SELECT entry_id, MAX(embedded_at) AS embedded_at
    \\  FROM entry_embedding
    \\  GROUP BY entry_id
    \\) emb ON emb.entry_id = journal_entry.id
    \\WHERE dream_state.dreamed_at IS NULL
    \\   OR dream_state.dreamed_at < journal_entry.updated_at
    \\   OR (?1 = 1 AND ({0s} OR {1s}))
    \\   OR (journal_entry.word_count > 0 AND (
    \\     entry_summary.summarized_at IS NULL
    \\     OR entry_summary.summarized_at < journal_entry.updated_at
    \\     OR emb.embedded_at IS NULL
    \\     OR emb.embedded_at < journal_entry.updated_at
    \\   ))
    \\UNION ALL
    \\SELECT 'conversation' AS source_type, chat_conversation.id AS source_id,
    \\  CASE WHEN dream_state.dreamed_at IS NULL OR dream_state.dreamed_at < chat_conversation.updated_at
    \\    THEN 1 ELSE 0 END AS needs_memory_extraction,
    \\  CASE WHEN ?1 = 1 AND (dream_state.dreamed_at IS NULL
    \\    OR dream_state.dreamed_at < chat_conversation.updated_at
    \\    OR {0s})
    \\    THEN 1 ELSE 0 END AS needs_names,
    \\  CASE WHEN ?1 = 1 AND (dream_state.dreamed_at IS NULL
    \\    OR dream_state.dreamed_at < chat_conversation.updated_at
    \\    OR {1s})
    \\    THEN 1 ELSE 0 END AS needs_about
    \\FROM chat_conversation
    \\LEFT JOIN dream_state
    \\  ON dream_state.source_type = 'conversation'
    \\ AND dream_state.source_id = chat_conversation.id
    \\LEFT JOIN chat_summary
    \\  ON chat_summary.conversation_id = chat_conversation.id
    \\LEFT JOIN chat_index_state
    \\  ON chat_index_state.conversation_id = chat_conversation.id
    \\WHERE dream_state.dreamed_at IS NULL
    \\   OR dream_state.dreamed_at < chat_conversation.updated_at
    \\   OR (?1 = 1 AND ({0s} OR {1s}))
    \\   OR (EXISTS (
    \\     SELECT 1 FROM chat_event
    \\     WHERE chat_event.conversation_id = chat_conversation.id
    \\   ) AND NOT EXISTS (
    \\     SELECT 1 FROM chat_index_skip
    \\     WHERE chat_index_skip.conversation_id = chat_conversation.id
    \\   ) AND (
    \\     chat_summary.summarized_at IS NULL
    \\     OR chat_summary.summarized_at < chat_conversation.updated_at
    \\     OR chat_index_state.indexed_at IS NULL
    \\     OR chat_index_state.indexed_at < chat_conversation.updated_at
    \\   ))
;

/// Entries come before chats, so a long chat history cannot hold back the
/// journal.
fn dreamSourceRank(source: DreamSource) i64 {
    return switch (source) {
        .entry => 0,
        .conversation => 1,
    };
}

const dream_source_rank_sql = "CASE source_type WHEN 'entry' THEN 0 ELSE 1 END";

/// One batch of `dream_pending_select` after a source. Parameters: ?1 is 1 in
/// a memory build, ?2 the rank of the last source read (-1 for none), and ?3
/// its id.
const dream_pending_batch_sql = std.fmt.comptimePrint(
    "SELECT source_type, source_id, needs_memory_extraction, needs_names, needs_about FROM (\n{s}\n)\n" ++
        "WHERE ({s}, source_id) > (?2, ?3)\nORDER BY {s}, source_id LIMIT {d};",
    .{ dream_pending_select, dream_source_rank_sql, dream_source_rank_sql, dream_pending_limit },
);

/// Whether `Store.replaceMentions` wrote or dropped the names.
pub const MentionWrite = enum { written, stale };

/// Where `Store.replaceLines` writes: a topic's page, or About you.
pub const LineScope = union(enum) {
    about,
    /// `version` is the topic's `version` from when the job started. A write is
    /// dropped when it has moved.
    topic: struct { id: i64, version: i64 },
};

/// A sentence that passed `topics.parseQuotes`, with its vector. The sentence is
/// the user's own, word for word, and it is both the line and the quote kept with
/// its source.
pub const LineCandidate = struct {
    text: []const u8,
    /// The local day the source said it, set by code.
    said_on: []const u8,
    vector: []const f32,
};

/// What `Store.replaceLines` did. `inserted` counts new lines, and `supported`
/// counts lines that gained this source as support.
pub const LineWrite = struct {
    outcome: enum { written, stale },
    inserted: usize = 0,
    supported: usize = 0,
};

/// A mention whose lines are due: one topic and one source.
pub const LineItem = struct {
    topic_id: i64,
    source: DreamSource,
    id: i64,
};

/// What a lines job knows about its topic and mention. Lives in the arena it
/// was read into.
pub const LineHead = struct {
    version: i64,
    name: []const u8,
    others: []const []const u8,
    /// The day the mention is dated, `YYYY-MM-DD`.
    mentioned_on: []const u8,
};

/// A line must score at least this against a query to count as a match for
/// `POST /memory/topics/search`. Lines are stored with the document prefix and
/// queries are embedded with the query prefix, as for entries. It starts at the
/// entry chunk cutoff, because a line is a short passage of the same kind. It
/// has not been measured on lines yet.
pub const min_topic_line_score: f32 = 0.52;

/// What one `memory.topicSave` may hold, so its write stays inside the store's
/// 64 statements.
const max_other_names_per_save: usize = 12;
const max_note_bytes: usize = 16 * 1024;
const max_edited_line_bytes: usize = 600;
/// A merge moves at most this many plain Dream lines into lines of the other
/// topic, with at most `max_merged_support` sources among them, and deletes at
/// most this many other names it already has. Each moved source is one row of a
/// multi-row insert, 12 rows of 5 values to a statement, so the merge stays
/// inside the store's 64 statements.
const max_merged_lines: usize = 12;
const max_merged_support: usize = 240;
const support_rows_per_statement: usize = 12;
const max_merged_aliases: usize = 10;

const now_sql = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/// The support one source gives to every line is deleted with the source.
const delete_source_support_sql = "DELETE FROM topic_line_source WHERE source_type = ?1 AND source_id = ?2;";
/// The same for the lines of topics' pages alone, and not About you.
const delete_source_topic_support_sql =
    "DELETE FROM topic_line_source WHERE source_type = ?1 AND source_id = ?2 AND line_id IN " ++
    "(SELECT id FROM topic_line WHERE topic_id IS NOT NULL);";
/// A Dream line that no source supports is deleted, unless a person pinned it or
/// hid it. A line a person wrote stays too.
const delete_unsupported_lines_sql =
    "DELETE FROM topic_line WHERE origin = 'dream' AND pinned = 0 AND hidden = 0 " ++
    "AND NOT EXISTS (SELECT 1 FROM topic_line_source WHERE topic_line_source.line_id = topic_line.id);";
/// A note has no foreign key, so it goes when its topic does. Id 0 is About you.
const delete_orphan_notes_sql =
    "DELETE FROM topic_note WHERE topic_id <> 0 AND topic_id NOT IN (SELECT id FROM topic);";

/// The mentions whose lines are due. `?1` is 1 in a memory build. A mention is
/// due when its topic has a page, its source has been read by the names step and
/// not saved since, and it has not been turned into lines since the source was
/// saved. The list and the count read the same rows, so the sidebar dot matches a
/// run.
const line_pending_select = std.fmt.comptimePrint(
    \\SELECT topic_mention.topic_id AS topic_id, topic_mention.source_type AS source_type,
    \\  topic_mention.source_id AS source_id
    \\FROM topic_mention
    \\JOIN dream_state
    \\  ON dream_state.source_type = topic_mention.source_type
    \\ AND dream_state.source_id = topic_mention.source_id
    \\LEFT JOIN journal_entry
    \\  ON topic_mention.source_type = 'entry' AND journal_entry.id = topic_mention.source_id
    \\LEFT JOIN chat_conversation
    \\  ON topic_mention.source_type = 'conversation' AND chat_conversation.id = topic_mention.source_id
    \\WHERE ?1 = 1
    \\  AND dream_state.scan_version >= {d}
    \\  AND dream_state.dreamed_at >= COALESCE(journal_entry.updated_at, chat_conversation.updated_at)
    \\  AND (topic_mention.lines_at IS NULL
    \\    OR topic_mention.lines_at < COALESCE(journal_entry.updated_at, chat_conversation.updated_at))
    \\  AND topic_mention.topic_id IN (
    \\    SELECT topic.id FROM topic
    \\    WHERE topic.hidden = 0 AND (topic.pinned = 1
    \\      OR (SELECT count(*) FROM topic_mention counted WHERE counted.topic_id = topic.id) >= {d}))
, .{ topics_mod.names_version, topics_mod.page_min_sources });

/// One batch of `line_pending_select` after a mention. Parameters: ?1 is 1 in a
/// memory build, ?2 the topic of the last mention read (0 for none), ?3 the rank
/// of its source (-1 for none), and ?4 its id.
const line_pending_batch_sql = std.fmt.comptimePrint(
    "SELECT topic_id, source_type, source_id FROM (\n{s}\n)\n" ++
        "WHERE (topic_id, {s}, source_id) > (?2, ?3, ?4)\nORDER BY topic_id, {s}, source_id LIMIT {d};",
    .{ line_pending_select, dream_source_rank_sql, dream_source_rank_sql, dream_pending_limit },
);

/// Every topic with what the Memories screen lists, newest mention first. The
/// first line is the newest one that is not hidden, by the day a source said it.
const topics_list_sql =
    "SELECT topic.id AS id, topic.kind AS kind, topic.name AS name, topic.origin AS origin, " ++
    "topic.pinned AS pinned, topic.hidden AS hidden, " ++
    "(SELECT count(*) FROM topic_mention WHERE topic_mention.topic_id = topic.id) AS source_count, " ++
    "(SELECT max(mentioned_on) FROM topic_mention WHERE topic_mention.topic_id = topic.id) AS last_mentioned_on, " ++
    "first_line.id AS first_line_id, first_line.text AS first_line " ++
    "FROM topic LEFT JOIN topic_line first_line ON first_line.id = (" ++
    "SELECT l.id FROM topic_line l WHERE l.topic_id = topic.id AND l.hidden = 0 " ++
    "ORDER BY COALESCE((SELECT max(s.said_on) FROM topic_line_source s WHERE s.line_id = l.id), substr(l.updated_at, 1, 10)) DESC, l.id DESC LIMIT 1) " ++
    "ORDER BY last_mentioned_on IS NULL, last_mentioned_on DESC, topic.id DESC LIMIT 4000;";

fn topicParam(id: ?i64) native_sdk.relational_store.Value {
    return if (id) |value| .{ .integer = value } else .null_value;
}

/// Text with white space collapsed to single spaces and trimmed, for a line a
/// person wrote or edited.
fn collapseLineText(a: std.mem.Allocator, raw: []const u8) ![]u8 {
    var out = std.ArrayList(u8).empty;
    var in_space = false;
    for (raw) |byte| {
        if (byte == ' ' or byte == '\t' or byte == '\r' or byte == '\n') {
            in_space = true;
            continue;
        }
        if (in_space and out.items.len > 0) try out.append(a, ' ');
        in_space = false;
        try out.append(a, byte);
    }
    return out.toOwnedSlice(a);
}

/// A result of any shape, read a page at a time into owned cells, for queries
/// that do not have a row type of their own. Look a cell up by column name. A
/// null reads as 0 or empty text.
const Grid = struct {
    allocator: std.mem.Allocator,
    names: std.ArrayList([]u8) = .empty,
    rows: std.ArrayList([]Held) = .empty,
    failed: bool = false,

    const Held = union(enum) {
        null_value,
        integer: i64,
        bytes: []u8,
    };

    fn init(allocator: std.mem.Allocator) Grid {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *Grid) void {
        for (self.names.items) |name| self.allocator.free(name);
        self.names.deinit(self.allocator);
        for (self.rows.items) |row| {
            for (row) |cell| switch (cell) {
                .bytes => |bytes| self.allocator.free(bytes),
                else => {},
            };
            self.allocator.free(row);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *Grid = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *Grid, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        const first_page = self.names.items.len == 0;
        for (0..column_count) |_| {
            const name = try readBytes(bytes, &at);
            if (first_page) {
                const owned = try self.allocator.dupe(u8, name);
                errdefer self.allocator.free(owned);
                try self.names.append(self.allocator, owned);
            }
        }
        for (0..row_count) |_| {
            const cells = try self.allocator.alloc(Held, column_count);
            var filled: usize = 0;
            errdefer {
                for (cells[0..filled]) |cell| switch (cell) {
                    .bytes => |owned| self.allocator.free(owned),
                    else => {},
                };
                self.allocator.free(cells);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                cells[index] = switch (cell) {
                    .null => .null_value,
                    .integer => |value| .{ .integer = value },
                    .real => |value| .{ .integer = @intFromFloat(value) },
                    .text, .blob => |cell_bytes| .{ .bytes = try self.allocator.dupe(u8, cell_bytes) },
                };
                filled += 1;
            }
            try self.rows.append(self.allocator, cells);
        }
    }

    fn len(self: *const Grid) usize {
        return self.rows.items.len;
    }

    fn column(self: *const Grid, name: []const u8) usize {
        for (self.names.items, 0..) |candidate, index| {
            if (std.mem.eql(u8, candidate, name)) return index;
        }
        std.debug.panic("a query has no column named {s}", .{name});
    }

    fn int(self: *const Grid, row: usize, name: []const u8) i64 {
        return switch (self.rows.items[row][self.column(name)]) {
            .integer => |value| value,
            .bytes => |bytes| std.fmt.parseInt(i64, bytes, 10) catch 0,
            .null_value => 0,
        };
    }

    fn text(self: *const Grid, row: usize, name: []const u8) []const u8 {
        return switch (self.rows.items[row][self.column(name)]) {
            .bytes => |bytes| bytes,
            else => "",
        };
    }

    fn isNull(self: *const Grid, row: usize, name: []const u8) bool {
        return self.rows.items[row][self.column(name)] == .null_value;
    }
};

/// The most new topics, or other names, one statement inserts. Each takes three
/// values, and a statement binds at most 64.
const topic_rows_per_statement: usize = 21;
/// The most mentions one statement inserts. Three values are shared.
const mention_rows_per_statement: usize = 60;
const topic_name_page_rows: i64 = 256;

const delete_source_mentions_sql = "DELETE FROM topic_mention WHERE source_type = ?1 AND source_id = ?2;";
/// A Dream topic that no source mentions any more is deleted, with its other
/// names, lines, and support. A topic that is pinned or hidden, or that a person
/// made, stays, and so does one with a note or a line a person pinned, wrote, or
/// hid. Run `delete_orphan_notes_sql` after it.
const delete_empty_topics_sql =
    "DELETE FROM topic WHERE origin = 'dream' AND pinned = 0 AND hidden = 0 " ++
    "AND NOT EXISTS (SELECT 1 FROM topic_mention WHERE topic_mention.topic_id = topic.id) " ++
    "AND NOT EXISTS (SELECT 1 FROM topic_line WHERE topic_line.topic_id = topic.id " ++
    "AND (topic_line.pinned = 1 OR topic_line.hidden = 1 OR topic_line.origin = 'user')) " ++
    "AND NOT EXISTS (SELECT 1 FROM topic_note WHERE topic_note.topic_id = topic.id);";

/// `prefix`, then `rows` rows of `columns` numbered parameters starting at
/// `first`, then the closing parenthesis and semicolon. `prefix` ends with
/// `VALUES ` and opens the sub-select that `)` closes.
fn valuesInsertSql(a: std.mem.Allocator, prefix: []const u8, rows: usize, columns: usize, first: usize) ![]u8 {
    var sql = std.ArrayList(u8).empty;
    try sql.appendSlice(a, prefix);
    var next = first;
    for (0..rows) |row| {
        if (row > 0) try sql.append(a, ',');
        try sql.append(a, '(');
        for (0..columns) |column| {
            if (column > 0) try sql.append(a, ',');
            var number: [16]u8 = undefined;
            try sql.appendSlice(a, try std.fmt.bufPrint(&number, "?{d}", .{next}));
            next += 1;
        }
        try sql.append(a, ')');
    }
    try sql.appendSlice(a, ");");
    return sql.toOwnedSlice(a);
}

/// Topic names and other names, one row each: `id` of the row, `topic_id` of
/// its topic, `text` as stored, and whether the topic is `hidden`.
const TopicNameRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        id: i64 = 0,
        topic_id: i64 = 0,
        hidden: i64 = 0,
        text: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) TopicNameRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *TopicNameRows) void {
        for (self.rows.items) |row| {
            if (row.text.len > 0) self.allocator.free(row.text);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *TopicNameRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *TopicNameRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [8][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer if (row.text.len > 0) self.allocator.free(row.text);
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "id")) {
                    row.id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "topic_id")) {
                    row.topic_id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "hidden")) {
                    row.hidden = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "text")) {
                    row.text = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

const DreamPendingRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(DreamItem) = .empty,
    failed: bool = false,

    fn init(allocator: std.mem.Allocator) DreamPendingRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *DreamPendingRows) void {
        self.rows.deinit(self.allocator);
    }

    fn toOwnedSlice(self: *DreamPendingRows) ![]DreamItem {
        const slice = try self.rows.toOwnedSlice(self.allocator);
        self.rows = .empty;
        return slice;
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *DreamPendingRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *DreamPendingRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [8][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var source: ?DreamSource = null;
            var id: i64 = 0;
            var needs_memory_extraction = false;
            var needs_names = false;
            var needs_about = false;
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "source_type")) {
                    const text = switch (cell) {
                        .text, .blob => |cell_bytes| cell_bytes,
                        else => "",
                    };
                    source = DreamSource.parse(text);
                } else if (std.mem.eql(u8, name, "source_id")) {
                    id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "needs_memory_extraction")) {
                    needs_memory_extraction = cellInteger(cell) != 0;
                } else if (std.mem.eql(u8, name, "needs_names")) {
                    needs_names = cellInteger(cell) != 0;
                } else if (std.mem.eql(u8, name, "needs_about")) {
                    needs_about = cellInteger(cell) != 0;
                }
            }
            if (source) |kind| {
                try self.rows.append(self.allocator, .{
                    .source = kind,
                    .id = id,
                    .needs_memory_extraction = needs_memory_extraction,
                    .needs_names = needs_names,
                    .needs_about = needs_about,
                });
            }
        }
    }
};

const MemoryRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        embedding: []u8 = &.{},
        fact: []u8 = &.{},
        hidden: i64 = 0,
        id: i64 = 0,
        kind: []u8 = &.{},
        occurred_at: []u8 = &.{},
        origin_text: []u8 = &.{},
        pinned: i64 = 0,
        source_id: i64 = 0,
        source_title: []u8 = &.{},
        source_type: []u8 = &.{},
        subject: []u8 = &.{},
        updated_at: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) MemoryRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *MemoryRows) void {
        for (self.rows.items) |row| {
            if (row.embedding.len > 0) self.allocator.free(row.embedding);
            if (row.fact.len > 0) self.allocator.free(row.fact);
            if (row.kind.len > 0) self.allocator.free(row.kind);
            if (row.occurred_at.len > 0) self.allocator.free(row.occurred_at);
            if (row.origin_text.len > 0) self.allocator.free(row.origin_text);
            if (row.source_title.len > 0) self.allocator.free(row.source_title);
            if (row.source_type.len > 0) self.allocator.free(row.source_type);
            if (row.subject.len > 0) self.allocator.free(row.subject);
            if (row.updated_at.len > 0) self.allocator.free(row.updated_at);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *MemoryRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *MemoryRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer {
                if (row.embedding.len > 0) self.allocator.free(row.embedding);
                if (row.fact.len > 0) self.allocator.free(row.fact);
                if (row.kind.len > 0) self.allocator.free(row.kind);
                if (row.occurred_at.len > 0) self.allocator.free(row.occurred_at);
                if (row.origin_text.len > 0) self.allocator.free(row.origin_text);
                if (row.source_title.len > 0) self.allocator.free(row.source_title);
                if (row.source_type.len > 0) self.allocator.free(row.source_type);
                if (row.subject.len > 0) self.allocator.free(row.subject);
                if (row.updated_at.len > 0) self.allocator.free(row.updated_at);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "id")) {
                    row.id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "subject")) {
                    row.subject = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "fact")) {
                    row.fact = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "kind")) {
                    row.kind = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "occurred_at")) {
                    row.occurred_at = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "origin_text")) {
                    row.origin_text = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "updated_at")) {
                    row.updated_at = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "embedding")) {
                    row.embedding = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "source_type")) {
                    row.source_type = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "source_id")) {
                    row.source_id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "source_title")) {
                    row.source_title = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "pinned")) {
                    row.pinned = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "hidden")) {
                    row.hidden = cellInteger(cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

const EmbeddingRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        entry_id: i64 = 0,
        chunk_index: i64 = 0,
        date: []u8 = &.{},
        title: []u8 = &.{},
        chunk_text: []u8 = &.{},
        embedding: []u8 = &.{},
        summarized_at: []u8 = &.{},
        embed_version: i64 = 0,
    };

    fn init(allocator: std.mem.Allocator) EmbeddingRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *EmbeddingRows) void {
        for (self.rows.items) |row| {
            if (row.date.len > 0) self.allocator.free(row.date);
            if (row.title.len > 0) self.allocator.free(row.title);
            if (row.chunk_text.len > 0) self.allocator.free(row.chunk_text);
            if (row.embedding.len > 0) self.allocator.free(row.embedding);
            if (row.summarized_at.len > 0) self.allocator.free(row.summarized_at);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *EmbeddingRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *EmbeddingRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer {
                if (row.date.len > 0) self.allocator.free(row.date);
                if (row.title.len > 0) self.allocator.free(row.title);
                if (row.chunk_text.len > 0) self.allocator.free(row.chunk_text);
                if (row.embedding.len > 0) self.allocator.free(row.embedding);
                if (row.summarized_at.len > 0) self.allocator.free(row.summarized_at);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "id")) {
                    row.entry_id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "embed_version")) {
                    row.embed_version = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "summarized_at")) {
                    row.summarized_at = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "chunk_index")) {
                    row.chunk_index = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "entry_date")) {
                    row.date = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "title")) {
                    row.title = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "chunk_text")) {
                    row.chunk_text = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "embedding")) {
                    row.embedding = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

const ChatRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        id: i64 = 0,
        stream_index: i64 = 0,
        title: []u8 = &.{},
        events: []u8 = &.{},
        eve_session_id: []u8 = &.{},
        model: []u8 = &.{},
        thinking: ?i64 = null,
        context_length: ?i64 = null,
        title_locked: i64 = 0,
        event_format: i64 = 27,
        created_at: []u8 = &.{},
        updated_at: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) ChatRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *ChatRows) void {
        for (self.rows.items) |row| {
            if (row.title.len > 0) self.allocator.free(row.title);
            if (row.events.len > 0) self.allocator.free(row.events);
            if (row.eve_session_id.len > 0) self.allocator.free(row.eve_session_id);
            if (row.model.len > 0) self.allocator.free(row.model);
            if (row.created_at.len > 0) self.allocator.free(row.created_at);
            if (row.updated_at.len > 0) self.allocator.free(row.updated_at);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *ChatRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *ChatRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer {
                if (row.title.len > 0) self.allocator.free(row.title);
                if (row.events.len > 0) self.allocator.free(row.events);
                if (row.eve_session_id.len > 0) self.allocator.free(row.eve_session_id);
                if (row.model.len > 0) self.allocator.free(row.model);
                if (row.created_at.len > 0) self.allocator.free(row.created_at);
                if (row.updated_at.len > 0) self.allocator.free(row.updated_at);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "id")) {
                    row.id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "stream_index")) {
                    row.stream_index = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "event_format")) {
                    row.event_format = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "title")) {
                    row.title = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "events")) {
                    row.events = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "eve_session_id")) {
                    row.eve_session_id = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "model")) {
                    row.model = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "thinking")) {
                    row.thinking = cellOptionalInteger(cell);
                } else if (std.mem.eql(u8, name, "context_length")) {
                    row.context_length = cellOptionalInteger(cell);
                } else if (std.mem.eql(u8, name, "title_locked")) {
                    row.title_locked = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "created_at")) {
                    row.created_at = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "updated_at")) {
                    row.updated_at = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

fn freeChatExportMetaItem(allocator: std.mem.Allocator, item: ChatExportMeta) void {
    if (item.created_at.len > 0) allocator.free(item.created_at);
    if (item.eve_session_id) |session_id| allocator.free(session_id);
    if (item.model.len > 0) allocator.free(item.model);
    if (item.title.len > 0) allocator.free(item.title);
    if (item.updated_at.len > 0) allocator.free(item.updated_at);
}

const ChatEventWrite = struct {
    /// The fourth value is used only by a staged insert.
    params: [4]native_sdk.relational_store.Value,
    stored: []u8,
};

/// Where `insertChatEventRange` writes a chat's events.
const ChatEventTarget = union(enum) {
    /// Into `chat_event`, each row stamped with the time of this save.
    saved,
    /// Into `chat_event_convert`, for a conversion, with the `saved_at` of
    /// each element.
    staged: []const ?[]const u8,
};

const ChatEventRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        conversation_id: i64 = 0,
        seq: i64 = 0,
        event: []u8 = &.{},
        /// Only a query that selects `saved_at` fills this. It is empty for an
        /// event saved before `saved_at` existed.
        saved_at: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) ChatEventRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *ChatEventRows) void {
        for (self.rows.items) |row| {
            if (row.event.len > 0) self.allocator.free(row.event);
            if (row.saved_at.len > 0) self.allocator.free(row.saved_at);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *ChatEventRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *ChatEventRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer {
                if (row.event.len > 0) self.allocator.free(row.event);
                if (row.saved_at.len > 0) self.allocator.free(row.saved_at);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "conversation_id")) {
                    row.conversation_id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "seq")) {
                    row.seq = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "event")) {
                    row.event = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "saved_at")) {
                    row.saved_at = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

/// Collects rows for chat search, chat listing, and reading a chat. Each
/// query selects the columns it needs; the rest stay empty. Optional times
/// stay null when the cell is NULL.
const ChatIndexRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        conversation_id: i64 = 0,
        seq: i64 = 0,
        embedding: []u8 = &.{},
        chunk_text: []u8 = &.{},
        event: []u8 = &.{},
        saved_at: ?[]u8 = null,
        first_at: ?[]u8 = null,
        last_at: ?[]u8 = null,
        legacy_first: ?[]u8 = null,
        legacy_last: ?[]u8 = null,
        created_at: []u8 = &.{},
        updated_at: []u8 = &.{},

        fn free(row: Row, allocator: std.mem.Allocator) void {
            allocator.free(row.embedding);
            allocator.free(row.chunk_text);
            allocator.free(row.event);
            if (row.saved_at) |value| allocator.free(value);
            if (row.first_at) |value| allocator.free(value);
            if (row.last_at) |value| allocator.free(value);
            if (row.legacy_first) |value| allocator.free(value);
            if (row.legacy_last) |value| allocator.free(value);
            allocator.free(row.created_at);
            allocator.free(row.updated_at);
        }
    };

    fn init(allocator: std.mem.Allocator) ChatIndexRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *ChatIndexRows) void {
        for (self.rows.items) |row| row.free(self.allocator);
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *ChatIndexRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn optionalText(allocator: std.mem.Allocator, cell: Cell) !?[]u8 {
        return switch (cell) {
            .text, .blob => |cell_bytes| try allocator.dupe(u8, cell_bytes),
            else => null,
        };
    }

    fn appendPage(self: *ChatIndexRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer row.free(self.allocator);
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "conversation_id")) {
                    row.conversation_id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "seq")) {
                    row.seq = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "embedding")) {
                    row.embedding = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "chunk_text")) {
                    row.chunk_text = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "event")) {
                    row.event = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "saved_at")) {
                    row.saved_at = try optionalText(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "first_at")) {
                    row.first_at = try optionalText(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "last_at")) {
                    row.last_at = try optionalText(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "legacy_first")) {
                    row.legacy_first = try optionalText(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "legacy_last")) {
                    row.legacy_last = try optionalText(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "created_at")) {
                    row.created_at = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "updated_at")) {
                    row.updated_at = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

const CountRows = struct {
    value: i64 = 0,
    /// Set only by a query that also selects an `unsummarized` column.
    unsummarized: i64 = 0,
    found: bool = false,
    failed: bool = false,

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *CountRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *CountRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row_value: i64 = 0;
            var row_unsummarized: i64 = 0;
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                if (std.mem.eql(u8, names[index], "n")) {
                    row_value = cellInteger(cell);
                } else if (std.mem.eql(u8, names[index], "unsummarized")) {
                    row_unsummarized = cellInteger(cell);
                }
            }
            self.value = row_value;
            self.unsummarized = row_unsummarized;
            self.found = true;
        }
    }
};

const DataCountRows = struct {
    entries: i64 = 0,
    conversations: i64 = 0,
    embeddings: i64 = 0,
    memories: i64 = 0,
    found: bool = false,
    failed: bool = false,

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *DataCountRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *DataCountRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var seen: u8 = 0;
            for (0..column_count) |index| {
                const value = cellInteger(try readCell(bytes, &at));
                const name = names[index];
                if (std.mem.eql(u8, name, "entries")) {
                    self.entries = value;
                    seen |= 1 << 0;
                } else if (std.mem.eql(u8, name, "conversations")) {
                    self.conversations = value;
                    seen |= 1 << 1;
                } else if (std.mem.eql(u8, name, "embeddings")) {
                    self.embeddings = value;
                    seen |= 1 << 2;
                } else if (std.mem.eql(u8, name, "memories")) {
                    self.memories = value;
                    seen |= 1 << 3;
                }
            }
            if (seen != 0b1111) return error.MissingCountColumn;
            self.found = true;
        }
    }
};

const BlobSliceRows = struct {
    allocator: std.mem.Allocator,
    bytes: []u8 = &.{},
    failed: bool = false,

    fn init(allocator: std.mem.Allocator) BlobSliceRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *BlobSliceRows) void {
        if (self.bytes.len > 0) self.allocator.free(self.bytes);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *BlobSliceRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *BlobSliceRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var chunk: []u8 = &.{};
            errdefer if (chunk.len > 0) self.allocator.free(chunk);
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                if (std.mem.eql(u8, names[index], "chunk")) {
                    if (chunk.len > 0) self.allocator.free(chunk);
                    chunk = try dupeCell(self.allocator, cell);
                }
            }
            if (self.bytes.len > 0) self.allocator.free(self.bytes);
            self.bytes = chunk;
        }
    }
};

fn dupeCell(allocator: std.mem.Allocator, cell: Cell) ![]u8 {
    return switch (cell) {
        .text, .blob => |bytes| try allocator.dupe(u8, bytes),
        else => try allocator.dupe(u8, ""),
    };
}

fn writeEntryMeta(writer: *std.Io.Writer, row: QueryRows.Row, excerpt: ?[]const u8) !void {
    try writer.writeAll("{\"id\":");
    try writer.print("{d}", .{row.id});
    try writer.writeAll(",\"date\":");
    try writeJsonString(writer, row.date);
    try writer.writeAll(",\"title\":");
    try writeJsonString(writer, row.title);
    try writer.writeAll(",\"wordCount\":");
    try writer.print("{d}", .{row.word_count});
    try writer.writeAll(",\"format\":");
    try writeJsonString(writer, row.format);
    try writer.writeAll(",\"updatedAt\":");
    try writeJsonString(writer, row.updated_at);
    if (excerpt) |text| {
        try writer.writeAll(",\"excerpt\":");
        try writeJsonString(writer, text);
    }
    try writer.writeByte('}');
}

pub fn writeJsonString(writer: *std.Io.Writer, value: []const u8) !void {
    var scratch: [32768]u8 = undefined;
    const quoted = native_sdk.bridge.writeJsonStringValue(&scratch, value);
    if (quoted.len == 0) return error.TooLarge;
    try writer.writeAll(quoted);
}

fn writeMemorySource(writer: *std.Io.Writer, source_type: []const u8, source_id: i64) !void {
    try writer.writeAll(",\"sourceType\":");
    try writeJsonStringStreaming(writer, source_type);
    try writer.writeAll(",\"sourceId\":");
    try writer.print("{d}", .{source_id});
}

pub fn writeJsonStringStreaming(writer: *std.Io.Writer, value: []const u8) !void {
    try writer.writeByte('"');
    for (value) |byte| {
        switch (byte) {
            '"' => try writer.writeAll("\\\""),
            '\\' => try writer.writeAll("\\\\"),
            '\n' => try writer.writeAll("\\n"),
            '\r' => try writer.writeAll("\\r"),
            '\t' => try writer.writeAll("\\t"),
            else => {
                if (byte < 0x20) {
                    try writer.print("\\u{x:0>4}", .{byte});
                } else {
                    try writer.writeByte(byte);
                }
            },
        }
    }
    try writer.writeByte('"');
}

pub fn utf8Chunk(bytes: []const u8, offset: usize, max_len: usize) []const u8 {
    if (offset >= bytes.len) return &.{};
    const start = offset;
    var end = @min(bytes.len, start + max_len);
    if (end < bytes.len) {
        while (end > start and (bytes[end] & 0xC0) == 0x80) end -= 1;
    }
    return bytes[start..end];
}

const excerpt_window: usize = 120;
const excerpt_ellipsis = "…";

fn likeContainsPattern(query: []const u8, buf: []u8) ![]const u8 {
    if (buf.len < 2) return error.TooLarge;
    var at: usize = 0;
    buf[at] = '%';
    at += 1;
    for (query) |ch| {
        const escaped = ch == '\\' or ch == '%' or ch == '_';
        if (at + @as(usize, if (escaped) 2 else 1) >= buf.len) return error.TooLarge;
        if (escaped) {
            buf[at] = '\\';
            at += 1;
        }
        buf[at] = ch;
        at += 1;
    }
    buf[at] = '%';
    at += 1;
    return buf[0..at];
}

fn utf8AlignStart(bytes: []const u8, offset: usize) usize {
    if (offset == 0 or offset >= bytes.len) return @min(offset, bytes.len);
    var at = offset;
    while (at > 0 and (bytes[at] & 0xC0) == 0x80) at -= 1;
    return at;
}

fn utf8AlignEnd(bytes: []const u8, start: usize, offset: usize) usize {
    if (offset >= bytes.len) return bytes.len;
    var at = offset;
    while (at > start and (bytes[at] & 0xC0) == 0x80) at -= 1;
    return at;
}

fn writeExcerptWindow(text: []const u8, start: usize, end: usize, buf: []u8) []const u8 {
    const prefix = start > 0;
    const suffix = end < text.len;
    var at: usize = 0;
    if (prefix and excerpt_ellipsis.len <= buf.len) {
        @memcpy(buf[0..excerpt_ellipsis.len], excerpt_ellipsis);
        at = excerpt_ellipsis.len;
    }
    const take = @min(text[start..end].len, buf.len - at);
    @memcpy(buf[at .. at + take], text[start .. start + take]);
    at += take;
    if (suffix and at + excerpt_ellipsis.len <= buf.len) {
        @memcpy(buf[at .. at + excerpt_ellipsis.len], excerpt_ellipsis);
        at += excerpt_ellipsis.len;
    }
    return buf[0..at];
}

fn excerptAroundMatch(text: []const u8, query: []const u8, buf: []u8) ?[]const u8 {
    if (buf.len == 0) return "";
    const at = std.ascii.indexOfIgnoreCase(text, query) orelse return null;
    const extra = excerpt_window -| query.len;
    const before = extra / 2;
    var start = utf8AlignStart(text, at -| before);
    var end = @min(text.len, start + excerpt_window);
    if (end - start < excerpt_window) {
        start = utf8AlignStart(text, end -| excerpt_window);
    }
    end = utf8AlignEnd(text, start, end);
    return writeExcerptWindow(text, start, end, buf);
}

fn excerptLead(text: []const u8, buf: []u8) []const u8 {
    return excerptLeadN(text, buf, excerpt_window);
}

fn excerptLeadN(text: []const u8, buf: []u8, window: usize) []const u8 {
    if (text.len == 0 or buf.len == 0) return "";
    const end = utf8AlignEnd(text, 0, @min(text.len, window));
    return writeExcerptWindow(text, 0, end, buf);
}

/// The start of `text` with each run of whitespace collapsed to one space,
/// cut at `list_snippet_window` bytes on a character boundary.
fn listSnippet(allocator: std.mem.Allocator, text: []const u8) ![]const u8 {
    return listSnippetN(allocator, text, list_snippet_window);
}

/// `listSnippet` with the cut given. `window` is at most `list_snippet_window`.
fn listSnippetN(allocator: std.mem.Allocator, text: []const u8, window: usize) ![]const u8 {
    std.debug.assert(window <= list_snippet_window);
    var collapsed = std.ArrayList(u8).empty;
    defer collapsed.deinit(allocator);
    var pending_space = false;
    for (text) |byte| {
        if (std.ascii.isWhitespace(byte)) {
            pending_space = collapsed.items.len > 0;
            continue;
        }
        if (pending_space) {
            try collapsed.append(allocator, ' ');
            pending_space = false;
        }
        try collapsed.append(allocator, byte);
        // A few bytes past the window is enough to know the text goes on.
        if (collapsed.items.len >= window + excerpt_ellipsis.len) break;
    }
    var buf: [list_snippet_window + excerpt_ellipsis.len]u8 = undefined;
    return allocator.dupe(u8, excerptLeadN(collapsed.items, &buf, window));
}

/// About `window` bytes of `text` around the first word it holds that is a
/// term of `query`, with each run of whitespace collapsed. The window starts a
/// quarter of its length before the word, so the words that lead up to it
/// show. When no term occurs, as when only the title held one, it is the start
/// of the text.
fn wordSnippet(allocator: std.mem.Allocator, text: []const u8, query: *const search_mod.Query, window: usize) ![]const u8 {
    const found = search_mod.firstMatch(query, text) orelse return listSnippetN(allocator, text, window);
    const start = utf8AlignStart(text, found -| window / 4);
    const tail = try listSnippetN(allocator, text[start..], window);
    if (start == 0) return tail;
    defer allocator.free(tail);
    return std.fmt.allocPrint(allocator, "{s}{s}", .{ excerpt_ellipsis, tail });
}

fn excerptFor(title: []const u8, body: []const u8, query: []const u8, buf: []u8) []const u8 {
    if (excerptAroundMatch(title, query, buf)) |text| return text;
    if (excerptAroundMatch(body, query, buf)) |text| return text;
    if (body.len > 0) return excerptLead(body, buf);
    return excerptLead(title, buf);
}

/// Collects (key, value) text rows from an `app_setting` query page. Shared
/// by lock.zig and vault.zig, which both keep their state in that table.
pub const KvRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    pub const Row = struct {
        key: []u8 = &.{},
        value: []u8 = &.{},
    };

    pub fn init(allocator: std.mem.Allocator) KvRows {
        return .{ .allocator = allocator };
    }

    pub fn deinit(self: *KvRows) void {
        for (self.rows.items) |row| {
            if (row.key.len > 0) self.allocator.free(row.key);
            if (row.value.len > 0) self.allocator.free(row.value);
        }
        self.rows.deinit(self.allocator);
    }

    pub fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *KvRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *KvRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [8][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer {
                if (row.key.len > 0) self.allocator.free(row.key);
                if (row.value.len > 0) self.allocator.free(row.value);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const text = switch (cell) {
                    .text, .blob => |cell_bytes| try self.allocator.dupe(u8, cell_bytes),
                    else => try self.allocator.dupe(u8, ""),
                };
                if (std.mem.eql(u8, names[index], "key")) {
                    row.key = text;
                } else if (std.mem.eql(u8, names[index], "value")) {
                    row.value = text;
                } else {
                    self.allocator.free(text);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

/// Collects an entry's id, title, and, when it fits a query row, its body, for
/// a search by words. `body_bytes` is the stored size of the body, which is
/// read only when it is under the limit the query gave.
const EntryTextRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        id: i64 = 0,
        title: []u8 = &.{},
        body: []u8 = &.{},
        body_bytes: usize = 0,

        fn free(row: Row, allocator: std.mem.Allocator) void {
            allocator.free(row.title);
            allocator.free(row.body);
        }
    };

    fn init(allocator: std.mem.Allocator) EntryTextRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *EntryTextRows) void {
        for (self.rows.items) |row| row.free(self.allocator);
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *EntryTextRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *EntryTextRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [8][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer row.free(self.allocator);
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "id")) {
                    row.id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "body_bytes")) {
                    row.body_bytes = @intCast(@max(0, cellInteger(cell)));
                } else if (std.mem.eql(u8, name, "title")) {
                    row.title = try dupeCell(self.allocator, cell);
                } else if (std.mem.eql(u8, name, "body")) {
                    row.body = try dupeCell(self.allocator, cell);
                }
            }
            try self.rows.append(self.allocator, row);
        }
    }
};

const QueryRows = struct {
    allocator: std.mem.Allocator,
    rows: std.ArrayList(Row) = .empty,
    failed: bool = false,

    const Row = struct {
        id: i64 = 0,
        date: []u8 = &.{},
        title: []u8 = &.{},
        body: []u8 = &.{},
        word_count: i64 = 0,
        format: []u8 = &.{},
        updated_at: []u8 = &.{},
    };

    fn init(allocator: std.mem.Allocator) QueryRows {
        return .{ .allocator = allocator };
    }

    fn deinit(self: *QueryRows) void {
        for (self.rows.items) |row| {
            if (row.date.len > 0) self.allocator.free(row.date);
            if (row.title.len > 0) self.allocator.free(row.title);
            if (row.body.len > 0) self.allocator.free(row.body);
            if (row.format.len > 0) self.allocator.free(row.format);
            if (row.updated_at.len > 0) self.allocator.free(row.updated_at);
        }
        self.rows.deinit(self.allocator);
    }

    fn collect(context: *anyopaque, bytes: []const u8) void {
        const self: *QueryRows = @ptrCast(@alignCast(context));
        self.appendPage(bytes) catch {
            self.failed = true;
        };
    }

    fn appendPage(self: *QueryRows, bytes: []const u8) !void {
        var at: usize = 0;
        const column_count = try readU32(bytes, &at);
        const row_count = try readU32(bytes, &at);
        var names: [16][]const u8 = undefined;
        if (column_count > names.len) return error.TooManyColumns;
        for (0..column_count) |index| {
            names[index] = try readBytes(bytes, &at);
        }
        for (0..row_count) |_| {
            var row: Row = .{};
            errdefer {
                if (row.date.len > 0) self.allocator.free(row.date);
                if (row.title.len > 0) self.allocator.free(row.title);
                if (row.body.len > 0) self.allocator.free(row.body);
                if (row.format.len > 0) self.allocator.free(row.format);
                if (row.updated_at.len > 0) self.allocator.free(row.updated_at);
            }
            for (0..column_count) |index| {
                const cell = try readCell(bytes, &at);
                const name = names[index];
                if (std.mem.eql(u8, name, "id")) {
                    row.id = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "entry_date")) {
                    row.date = try self.dupeText(cell);
                } else if (std.mem.eql(u8, name, "title")) {
                    row.title = try self.dupeText(cell);
                } else if (std.mem.eql(u8, name, "body")) {
                    row.body = try self.dupeText(cell);
                } else if (std.mem.eql(u8, name, "word_count")) {
                    row.word_count = cellInteger(cell);
                } else if (std.mem.eql(u8, name, "body_format")) {
                    row.format = try self.dupeText(cell);
                } else if (std.mem.eql(u8, name, "updated_at")) {
                    row.updated_at = try self.dupeText(cell);
                }
            }
            if (row.format.len == 0) row.format = try self.allocator.dupe(u8, "plain");
            try self.rows.append(self.allocator, row);
        }
    }

    fn dupeText(self: *QueryRows, cell: Cell) ![]u8 {
        return switch (cell) {
            .text, .blob => |bytes| try self.allocator.dupe(u8, bytes),
            else => try self.allocator.dupe(u8, ""),
        };
    }
};

pub const Cell = union(enum) {
    null,
    integer: i64,
    real: f64,
    text: []const u8,
    blob: []const u8,
};

fn cellInteger(cell: Cell) i64 {
    return switch (cell) {
        .integer => |value| value,
        .real => |value| @intFromFloat(value),
        .text => |bytes| std.fmt.parseInt(i64, bytes, 10) catch 0,
        else => 0,
    };
}

fn cellOptionalInteger(cell: Cell) ?i64 {
    return switch (cell) {
        .integer => |value| value,
        .real => |value| @intFromFloat(value),
        .text => |bytes| std.fmt.parseInt(i64, bytes, 10) catch null,
        else => null,
    };
}

pub fn readU32(bytes: []const u8, at: *usize) !u32 {
    if (at.* + 4 > bytes.len) return error.CorruptPage;
    const value = std.mem.readInt(u32, bytes[at.*..][0..4], .little);
    at.* += 4;
    return value;
}

pub fn readBytes(bytes: []const u8, at: *usize) ![]const u8 {
    const len = try readU32(bytes, at);
    if (at.* + len > bytes.len) return error.CorruptPage;
    const slice = bytes[at.* .. at.* + len];
    at.* += len;
    return slice;
}

pub fn readCell(bytes: []const u8, at: *usize) !Cell {
    if (at.* >= bytes.len) return error.CorruptPage;
    const tag = bytes[at.*];
    at.* += 1;
    return switch (tag) {
        0 => .null,
        1 => blk: {
            if (at.* + 8 > bytes.len) return error.CorruptPage;
            const value = std.mem.readInt(i64, bytes[at.*..][0..8], .little);
            at.* += 8;
            break :blk .{ .integer = value };
        },
        2 => blk: {
            if (at.* + 8 > bytes.len) return error.CorruptPage;
            const value: f64 = @bitCast(std.mem.readInt(u64, bytes[at.*..][0..8], .little));
            at.* += 8;
            break :blk .{ .real = value };
        },
        3 => .{ .text = try readBytes(bytes, at) },
        4 => .{ .blob = try readBytes(bytes, at) },
        else => error.CorruptPage,
    };
}

fn jsonRaw(payload: []const u8, field: []const u8) ?[]const u8 {
    var index: usize = 0;
    skipWs(payload, &index);
    if (index >= payload.len or payload[index] != '{') return null;
    index += 1;
    while (index < payload.len) {
        skipWs(payload, &index);
        if (index < payload.len and payload[index] == '}') return null;
        const key = parseJsonStringSpan(payload, &index) orelse return null;
        skipWs(payload, &index);
        if (index >= payload.len or payload[index] != ':') return null;
        index += 1;
        skipWs(payload, &index);
        const start = index;
        skipJsonValue(payload, &index) orelse return null;
        const value = payload[start..index];
        if (std.mem.eql(u8, key, field)) return value;
        skipWs(payload, &index);
        if (index < payload.len and payload[index] == ',') {
            index += 1;
            continue;
        }
        return null;
    }
    return null;
}

fn jsonIsNull(payload: []const u8, field: []const u8) bool {
    const raw = jsonRaw(payload, field) orelse return false;
    return std.mem.eql(u8, raw, "null");
}

pub fn jsonBool(payload: []const u8, field: []const u8) ?bool {
    const raw = jsonRaw(payload, field) orelse return null;
    if (std.mem.eql(u8, raw, "true")) return true;
    if (std.mem.eql(u8, raw, "false")) return false;
    return null;
}

/// Extract an integer field from a flat JSON object payload. Shared with
/// main.zig's bridge handlers.
pub fn jsonI64(payload: []const u8, field: []const u8) ?i64 {
    const raw = jsonRaw(payload, field) orelse return null;
    return std.fmt.parseInt(i64, raw, 10) catch null;
}

pub fn jsonString(payload: []const u8, field: []const u8, buf: []u8, used: *usize) ?[]const u8 {
    const raw = jsonRaw(payload, field) orelse return null;
    const rest = buf[used.*..];
    const decoded = unescapeJsonString(raw, rest) orelse return null;
    used.* += decoded.len;
    return decoded;
}

/// Extract a JSON array of finite floats. Missing field: `null`. Present but
/// not a float array: `error.InvalidRequest`. Caller owns a non-null slice.
pub fn jsonF32Array(payload: []const u8, field: []const u8, allocator: std.mem.Allocator) !?[]f32 {
    const raw = jsonRaw(payload, field) orelse return null;
    const trimmed = std.mem.trim(u8, raw, " \t\n\r");
    if (trimmed.len < 2 or trimmed[0] != '[' or trimmed[trimmed.len - 1] != ']')
        return error.InvalidRequest;

    var values: std.ArrayList(f32) = .empty;
    errdefer values.deinit(allocator);

    var index: usize = 1;
    skipWs(trimmed, &index);
    if (index < trimmed.len and trimmed[index] == ']') {
        return try values.toOwnedSlice(allocator);
    }

    while (index < trimmed.len) {
        skipWs(trimmed, &index);
        if (index >= trimmed.len) return error.InvalidRequest;
        const start = index;
        while (index < trimmed.len) : (index += 1) {
            switch (trimmed[index]) {
                ',', ']', ' ', '\n', '\r', '\t' => break,
                else => {},
            }
        }
        if (start == index) return error.InvalidRequest;
        const value = std.fmt.parseFloat(f32, trimmed[start..index]) catch return error.InvalidRequest;
        if (!std.math.isFinite(value)) return error.InvalidRequest;
        try values.append(allocator, value);
        skipWs(trimmed, &index);
        if (index >= trimmed.len) return error.InvalidRequest;
        if (trimmed[index] == ']') break;
        if (trimmed[index] != ',') return error.InvalidRequest;
        index += 1;
    }

    return try values.toOwnedSlice(allocator);
}

fn unescapeJsonString(raw: []const u8, out: []u8) ?[]const u8 {
    if (raw.len < 2 or raw[0] != '"' or raw[raw.len - 1] != '"') return null;
    var index: usize = 1;
    var at: usize = 0;
    while (index < raw.len - 1) {
        const ch = raw[index];
        if (ch == '\\') {
            index += 1;
            if (index >= raw.len - 1) return null;
            const esc = raw[index];
            index += 1;
            if (esc == 'u') {
                const first = parseHex4(raw, &index) orelse return null;
                const codepoint = decodeJsonCodepoint(raw, &index, first) orelse return null;
                at = appendUtf8(out, at, codepoint) orelse return null;
                continue;
            }
            if (at >= out.len) return null;
            out[at] = switch (esc) {
                '"' => '"',
                '\\' => '\\',
                '/' => '/',
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                'b' => 0x08,
                'f' => 0x0c,
                else => return null,
            };
            at += 1;
            continue;
        }
        if (ch == '"' or ch <= 0x1f) return null;
        if (at >= out.len) return null;
        out[at] = ch;
        at += 1;
        index += 1;
    }
    return out[0..at];
}

fn parseHex4(raw: []const u8, index: *usize) ?u16 {
    if (index.* + 4 >= raw.len) return null;
    const value = std.fmt.parseInt(u16, raw[index.* .. index.* + 4], 16) catch return null;
    index.* += 4;
    return value;
}

fn decodeJsonCodepoint(raw: []const u8, index: *usize, first: u16) ?u21 {
    if (first >= 0xD800 and first <= 0xDBFF) {
        if (index.* + 6 >= raw.len) return null;
        if (raw[index.*] != '\\' or raw[index.* + 1] != 'u') return null;
        index.* += 2;
        const low = parseHex4(raw, index) orelse return null;
        if (low < 0xDC00 or low > 0xDFFF) return null;
        const high: u21 = first;
        const low_cp: u21 = low;
        return 0x10000 + ((high - 0xD800) << 10) + (low_cp - 0xDC00);
    }
    if (first >= 0xDC00 and first <= 0xDFFF) return null;
    return first;
}

fn appendUtf8(out: []u8, at: usize, codepoint: u21) ?usize {
    var utf8: [4]u8 = undefined;
    const n = std.unicode.utf8Encode(codepoint, &utf8) catch return null;
    if (at + n > out.len) return null;
    @memcpy(out[at .. at + n], utf8[0..n]);
    return at + n;
}

fn parseJsonStringSpan(payload: []const u8, index: *usize) ?[]const u8 {
    if (index.* >= payload.len or payload[index.*] != '"') return null;
    index.* += 1;
    const start = index.*;
    while (index.* < payload.len) {
        const ch = payload[index.*];
        if (ch == '"') {
            const value = payload[start..index.*];
            index.* += 1;
            return value;
        }
        if (ch == '\\') {
            index.* += 2;
            continue;
        }
        if (ch <= 0x1f) return null;
        index.* += 1;
    }
    return null;
}

fn skipJsonValue(payload: []const u8, index: *usize) ?void {
    if (index.* >= payload.len) return null;
    switch (payload[index.*]) {
        '"' => {
            _ = parseJsonStringSpan(payload, index) orelse return null;
        },
        '{' => skipBalanced(payload, index, '{', '}') orelse return null,
        '[' => skipBalanced(payload, index, '[', ']') orelse return null,
        else => {
            while (index.* < payload.len) : (index.* += 1) {
                switch (payload[index.*]) {
                    ',', '}', ']', ' ', '\n', '\r', '\t' => break,
                    else => {},
                }
            }
        },
    }
    return {};
}

fn skipBalanced(payload: []const u8, index: *usize, open_ch: u8, close_ch: u8) ?void {
    if (index.* >= payload.len or payload[index.*] != open_ch) return null;
    var depth: usize = 0;
    while (index.* < payload.len) {
        const ch = payload[index.*];
        if (ch == '"') {
            _ = parseJsonStringSpan(payload, index) orelse return null;
            continue;
        }
        if (ch == open_ch) depth += 1;
        if (ch == close_ch) {
            depth -= 1;
            index.* += 1;
            if (depth == 0) return {};
            continue;
        }
        index.* += 1;
    }
    return null;
}

fn skipWs(payload: []const u8, index: *usize) void {
    while (index.* < payload.len) : (index.* += 1) {
        switch (payload[index.*]) {
            ' ', '\n', '\r', '\t' => {},
            else => return,
        }
    }
}

fn chatEventAad(buf: []u8, conversation_id: i64, seq: i64) []u8 {
    return std.fmt.bufPrint(buf, "chat_event:{d}:{d}", .{ conversation_id, seq }) catch unreachable;
}

fn splitJsonArrayElements(allocator: std.mem.Allocator, json: []const u8) ![][]const u8 {
    var index: usize = 0;
    skipWs(json, &index);
    if (index >= json.len or json[index] != '[') return error.InvalidRequest;
    index += 1;
    var items: std.ArrayList([]const u8) = .empty;
    errdefer items.deinit(allocator);
    skipWs(json, &index);
    if (index < json.len and json[index] == ']') return items.toOwnedSlice(allocator);

    while (index < json.len) {
        skipWs(json, &index);
        const start = index;
        skipJsonValue(json, &index) orelse return error.InvalidRequest;
        if (start == index) return error.InvalidRequest;
        try items.append(allocator, json[start..index]);
        skipWs(json, &index);
        if (index < json.len and json[index] == ',') {
            index += 1;
            continue;
        }
        if (index < json.len and json[index] == ']') return items.toOwnedSlice(allocator);
        return error.InvalidRequest;
    }
    return error.InvalidRequest;
}

/// Test support. Migration 1 used to put these three entries in every new
/// journal, and many tests were written against them. Migration 17 removed them
/// from real journals, so a test that wants them inserts them here. They have
/// the same ids, text, and epoch `updated_at` that a new journal once had. A rig
/// that reopens its file to simulate a relaunch can call this again, so a row
/// that is already there is left alone.
pub fn insertFixtureEntries(db: *native_sdk.RelationalStore) !void {
    const outcome = db.exec(&.{.{
        .sql = "INSERT OR IGNORE INTO journal_entry (id, entry_date, title, body, word_count) VALUES " ++
            "(1, '2026-08-28', 'Morning walk', ?1, 36), " ++
            "(2, '2026-08-29', 'On building Sage', ?2, 40), " ++
            "(3, '2026-08-31', 'Quiet evening', ?3, 26);",
        .params = &.{
            .{ .text = "The fog sat low over the trail this morning. I walked without headphones and counted the crows instead. By the time I reached the creek the sun had burned through, and the water looked like glass." },
            .{ .text = "Sage should keep every page on this machine. I want a journal I can open without sending a sentence to a server. The first version is a table of dates and titles, and a quiet place to read them back." },
            .{ .text = "The apartment was still after dinner. I sat with the window open and wrote until the streetlights came on. Nothing urgent. Just the day, set down." },
        },
    }});
    if (outcome != .ok) return error.SqliteWriteFailed;
}

/// A store with the three fixture entries in it.
fn testStore() !Store {
    var store = try testEmptyStore();
    errdefer store.deinit();
    try insertFixtureEntries(&store.db);
    return store;
}

/// A store as a new install finds it: migrated and empty.
fn testEmptyStore() !Store {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &migrations);
    const db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    return Store.init(std.testing.allocator, db);
}

fn countSourceRows(store: *Store, sql: []const u8, source: []const u8, id: i64) !i64 {
    var counts = CountRows{};
    const outcome = store.db.query(
        sql,
        &.{ .{ .text = source }, .{ .integer = id } },
        &counts,
        CountRows.collect,
    );
    if (outcome != .ok or counts.failed) return error.SqliteQueryFailed;
    return counts.value;
}

fn countSourceFacts(store: *Store, source: []const u8, id: i64) !i64 {
    return countSourceRows(
        store,
        "SELECT count(*) AS n FROM semantic_fact WHERE source_type = ?1 AND source_id = ?2;",
        source,
        id,
    );
}

fn countSourceEvents(store: *Store, source: []const u8, id: i64) !i64 {
    return countSourceRows(
        store,
        "SELECT count(*) AS n FROM episodic_event WHERE source_type = ?1 AND source_id = ?2;",
        source,
        id,
    );
}

fn countSourceDreamState(store: *Store, source: []const u8, id: i64) !i64 {
    return countSourceRows(
        store,
        "SELECT count(*) AS n FROM dream_state WHERE source_type = ?1 AND source_id = ?2;",
        source,
        id,
    );
}

fn insertDataWipeFixture(store: *Store) !void {
    const outcome = store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (title, eve_session_id, stream_index, events) VALUES ('Wipe test chat', 'wrun_wipe-test', 0, '[]');", .params = &.{} },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, 'transcript event');", .params = &.{} },
        .{ .sql = "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (1, 0, 'entry chunk', x'01', 'test-model');", .params = &.{} },
        .{ .sql = "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) VALUES (1, 'entry summary', x'02', 'test-model', 'test-embed');", .params = &.{} },
        .{ .sql = "INSERT INTO chat_embedding (conversation_id, chunk_index, chunk_text, embedding, model) VALUES (1, 0, 'chat chunk', x'03', 'test-model');", .params = &.{} },
        .{ .sql = "INSERT INTO chat_summary (conversation_id, summary, embedding, model, embed_model) VALUES (1, 'chat summary', x'04', 'test-model', 'test-embed');", .params = &.{} },
        .{ .sql = "INSERT INTO semantic_fact (kind, subject, fact, embedding, source_type, source_id, model, pinned, hidden, origin_text) VALUES ('fact', 'Entry', 'Dream entry fact', x'05', 'entry', 1, 'test-model', 1, 0, '');", .params = &.{} },
        .{ .sql = "INSERT INTO semantic_fact (kind, subject, fact, embedding, source_type, source_id, model, hidden) VALUES ('fact', 'Hidden entry', 'Hidden entry fact', x'06', 'entry', 1, 'test-model', 1);", .params = &.{} },
        .{ .sql = "INSERT INTO semantic_fact (kind, subject, fact, embedding, source_type, source_id, model) VALUES ('fact', 'Chat', 'Dream chat fact', x'07', 'conversation', 1, 'test-model');", .params = &.{} },
        .{ .sql = "INSERT INTO semantic_fact (kind, subject, fact, embedding, source_type, source_id, model) VALUES ('profile', 'You', 'User profile fact', x'08', 'user', 0, 'test-model');", .params = &.{} },
        .{ .sql = "INSERT INTO episodic_event (event, occurred_at, embedding, source_type, source_id, model) VALUES ('Dream entry event', '2026-09-01', x'09', 'entry', 1, 'test-model');", .params = &.{} },
        .{ .sql = "INSERT INTO episodic_event (event, occurred_at, embedding, source_type, source_id, model, hidden) VALUES ('Hidden chat event', '2026-09-02', x'0a', 'conversation', 1, 'test-model', 1);", .params = &.{} },
        .{ .sql = "INSERT INTO episodic_event (event, occurred_at, embedding, source_type, source_id, model) VALUES ('User event', '2026-09-03', x'0b', 'user', 0, 'test-model');", .params = &.{} },
    });
    if (outcome != .ok) return error.SqliteWriteFailed;
    try store.markDreamed(.entry, 1);
    try store.markDreamed(.conversation, 1);
}

test "dataCounts counts indexes and visible memories" {
    var store = try testStore();
    defer store.deinit();
    try insertDataWipeFixture(&store);

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings(
        "{\"entries\":3,\"conversations\":1,\"embeddings\":4,\"memories\":5}",
        try store.dataCounts(&output),
    );
}

test "entry wipe invalidates an active chunked save" {
    var store = try testStore();
    defer store.deinit();

    var output: [256]u8 = undefined;
    _ = try store.save(
        "{\"id\":null,\"title\":\"Pending entry\",\"date\":\"2026-09-01\",\"wordCount\":2,\"format\":\"markdown\",\"offset\":0,\"chunk\":\"partial\",\"done\":false}",
        &output,
    );
    _ = try store.deleteEntries(&output);
    try std.testing.expectError(
        error.InvalidSaveChunk,
        store.save(
            "{\"id\":null,\"title\":\"Pending entry\",\"date\":\"2026-09-01\",\"wordCount\":2,\"format\":\"markdown\",\"offset\":7,\"chunk\":\" body\",\"done\":true}",
            &output,
        ),
    );
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM journal_entry;"));
}

test "conversation wipe invalidates an active chunked save" {
    var store = try testStore();
    defer store.deinit();

    var output: [256]u8 = undefined;
    _ = try store.chatSave(
        "{\"id\":null,\"title\":\"Pending chat\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":true,\"contextLength\":8192,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[\",\"done\":false}",
        &output,
    );
    _ = try store.deleteConversations(&output);
    try std.testing.expectError(
        error.InvalidSaveChunk,
        store.chatSave(
            "{\"id\":null,\"title\":\"Pending chat\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":true,\"contextLength\":8192,\"baseSeq\":0,\"offset\":1,\"chunk\":\"]\",\"done\":true}",
            &output,
        ),
    );
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation;"));
}

test "embedding wipe leaves an active chat save intact" {
    var store = try testStore();
    defer store.deinit();

    var output: [256]u8 = undefined;
    _ = try store.chatSave(
        "{\"id\":null,\"title\":\"Pending chat\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":true,\"contextLength\":8192,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[\",\"done\":false}",
        &output,
    );
    _ = try store.deleteEmbeddings(&output);
    const saved = try store.chatSave(
        "{\"id\":null,\"title\":\"Pending chat\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":true,\"contextLength\":8192,\"baseSeq\":0,\"offset\":1,\"chunk\":\"]\",\"done\":true}",
        &output,
    );
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"id\":1") != null);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation;"));
}

test "deleteEntries removes entry data and dreamed memories only" {
    var store = try testStore();
    defer store.deinit();
    try insertDataWipeFixture(&store);

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ok\":true}", try store.deleteEntries(&output));
    try std.testing.expectEqual(@as(u64, 1), store.data_generation);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM journal_entry;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_summary;"));
    try std.testing.expectEqual(@as(i64, 0), try countSourceFacts(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceEvents(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceFacts(&store, "user", 0));
    try std.testing.expectEqual(@as(i64, 1), try countSourceEvents(&store, "user", 0));
    try std.testing.expectEqual(@as(i64, 0), try countSourceDreamState(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceDreamState(&store, "conversation", 1));
    try std.testing.expectEqualStrings(
        "{\"entries\":0,\"conversations\":1,\"embeddings\":2,\"memories\":3}",
        try store.dataCounts(&output),
    );
}

test "deleteConversations removes chat data and dreamed memories only" {
    var store = try testStore();
    defer store.deinit();
    try insertDataWipeFixture(&store);

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ok\":true}", try store.deleteConversations(&output));
    try std.testing.expectEqual(@as(u64, 1), store.data_generation);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_event;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_summary;"));
    try std.testing.expectEqual(@as(i64, 0), try countSourceFacts(&store, "conversation", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceEvents(&store, "conversation", 1));
    try std.testing.expectEqual(@as(i64, 2), try countSourceFacts(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceFacts(&store, "user", 0));
    try std.testing.expectEqual(@as(i64, 1), try countSourceDreamState(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceDreamState(&store, "conversation", 1));
    try std.testing.expectEqualStrings(
        "{\"entries\":3,\"conversations\":0,\"embeddings\":2,\"memories\":4}",
        try store.dataCounts(&output),
    );
}

test "deleteEmbeddings removes only the four journal and chat indexes" {
    var store = try testStore();
    defer store.deinit();
    try insertDataWipeFixture(&store);

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ok\":true}", try store.deleteEmbeddings(&output));
    try std.testing.expectEqual(@as(u64, 1), store.data_generation);
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM journal_entry;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_event;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM semantic_fact WHERE source_type = 'user' AND embedding = x'08';"));
    try std.testing.expectEqual(@as(i64, 1), try countSourceDreamState(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceDreamState(&store, "conversation", 1));
    try std.testing.expectEqualStrings(
        "{\"entries\":3,\"conversations\":1,\"embeddings\":0,\"memories\":5}",
        try store.dataCounts(&output),
    );

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    var found_index_only_entry = false;
    for (pending) |item| {
        if (item.source == .entry and item.id == 1) {
            found_index_only_entry = true;
            try std.testing.expect(!item.needs_memory_extraction);
        }
    }
    try std.testing.expect(found_index_only_entry);
    try std.testing.expectEqual(@as(i64, 2), try countSourceFacts(&store, "entry", 1));
}

test "deleteMemories removes user and hidden rows and clears Dream timestamps" {
    var store = try testStore();
    defer store.deinit();
    try insertDataWipeFixture(&store);

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ok\":true}", try store.deleteMemories(&output));
    try std.testing.expectEqual(@as(u64, 1), store.data_generation);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM semantic_fact;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM episodic_event;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM dream_state;"));
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM journal_entry;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_summary;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_summary;"));
    try std.testing.expectEqualStrings(
        "{\"entries\":3,\"conversations\":1,\"embeddings\":4,\"memories\":0}",
        try store.dataCounts(&output),
    );
}

test "a new journal starts with no entries and nothing to find" {
    var store = try testEmptyStore();
    defer store.deinit();
    try std.testing.expect(!(try store.hasEntriesOrChats()));
    var output: [8192]u8 = undefined;
    const listed = try store.list(&output);
    try std.testing.expectEqualStrings("{\"entries\":[]}", listed);
}

test "a saved or imported entry counts as content" {
    var store = try testEmptyStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    _ = try store.save(
        "{\"id\":null,\"title\":\"Mine\",\"date\":\"2026-09-13\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"Mine.\",\"done\":true}",
        &output,
    );
    try std.testing.expect(try store.hasEntriesOrChats());
}

test "a chat counts as content" {
    var store = try testEmptyStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    _ = try store.chatSave(
        "{\"id\":null,\"title\":\"A chat\",\"eveSessionId\":\"sess-1\",\"streamIndex\":1,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":16384,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[{\\\"type\\\":\\\"x\\\"}]\",\"done\":true}",
        &output,
    );
    try std.testing.expect(try store.hasEntriesOrChats());
}

// Data migrations such as 17 and 18 act on rows a new journal never has. Their
// tests open a store at the version before, add those rows, and apply the
// migration by hand, one statement at a time.
fn applyMigration(db: *native_sdk.RelationalStore, migration: native_sdk.relational_store.Migration) !void {
    var statements = std.mem.splitScalar(u8, migration.sql, ';');
    while (statements.next()) |statement| {
        // A chunk with only comments or space has nothing to run.
        var has_sql = false;
        var lines = std.mem.splitScalar(u8, statement, '\n');
        while (lines.next()) |line| {
            const trimmed = std.mem.trim(u8, line, " \t\r");
            if (trimmed.len > 0 and !std.mem.startsWith(u8, trimmed, "--")) has_sql = true;
        }
        if (!has_sql) continue;
        if (db.exec(&.{.{ .sql = statement }}) != .ok) return error.SqliteWriteFailed;
    }
}

fn countRows(db: *native_sdk.RelationalStore, sql: []const u8) !i64 {
    var counts = CountRows{};
    const outcome = db.query(sql, &.{}, &counts, CountRows.collect);
    if (outcome != .ok or counts.failed or !counts.found) return error.SqliteQueryFailed;
    return counts.value;
}

test "migration 17 removes untouched samples and what hangs off them" {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, migrations[0..16]);
    var db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    defer db.deinit();
    // At version 16 a new journal still has the three samples.
    try std.testing.expectEqual(@as(i64, 3), try countRows(&db, "SELECT count(*) AS n FROM journal_entry;"));

    // Rows that hang off sample 1, and off sample 2 (which the person edits).
    const setup = [_][]const u8{
        "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) VALUES (1, 'a walk', x'00', 'm', 'e');",
        "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) VALUES (2, 'on sage', x'00', 'm', 'e');",
        "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (1, 0, 'a walk', x'00', 'e');",
        "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (2, 0, 'on sage', x'00', 'e');",
        "INSERT INTO semantic_fact (kind, subject, fact, source_type, source_id, model) VALUES ('profile', 'user', 'Likes walks', 'entry', 1, 'm');",
        "INSERT INTO semantic_fact (kind, subject, fact, source_type, source_id, model) VALUES ('profile', 'user', 'Builds Sage', 'entry', 2, 'm');",
        "INSERT INTO dream_state (source_type, source_id, dreamed_at) VALUES ('entry', 1, '2026-09-01T00:00:00.000Z');",
        "INSERT INTO dream_state (source_type, source_id, dreamed_at) VALUES ('entry', 2, '2026-09-01T00:00:00.000Z');",
        // The person edits sample 2, which stamps a real time.
        "UPDATE journal_entry SET body = 'My own words.', updated_at = '2026-09-02T10:00:00.000Z' WHERE id = 2;",
        // And writes an entry of their own.
        "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) VALUES (4, '2026-09-03', 'Mine', 'Mine.', 1, '2026-09-03T10:00:00.000Z');",
    };
    for (setup) |sql| {
        try std.testing.expectEqual(native_sdk.relational_store.Outcome.ok, db.exec(&.{.{ .sql = sql }}));
    }

    try applyMigration(&db, migrations[16]);

    // Samples 1 and 3 are gone, and so is everything that hung off sample 1.
    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM journal_entry WHERE id IN (1, 3);"));
    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM entry_summary WHERE entry_id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM entry_embedding WHERE entry_id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM semantic_fact WHERE source_id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM dream_state WHERE source_id = 1;"));
    // The edited sample, its rows, and the person's own entry stay.
    try std.testing.expectEqual(@as(i64, 2), try countRows(&db, "SELECT count(*) AS n FROM journal_entry;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM journal_entry WHERE id = 2 AND body = 'My own words.';"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM entry_summary WHERE entry_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM entry_embedding WHERE entry_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM semantic_fact WHERE source_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM dream_state WHERE source_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM journal_entry WHERE id = 4;"));
}

test "migration 17 finds an untouched sample even after the encryption rewrite" {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, migrations[0..16]);
    var db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    defer db.deinit();
    // The encryption rewrite changes the text and leaves updated_at alone, so a
    // pristine encrypted sample is still found by its epoch timestamp.
    try std.testing.expectEqual(
        native_sdk.relational_store.Outcome.ok,
        db.exec(&.{.{ .sql = "UPDATE journal_entry SET title = 'sage:v1:AAAA', body = 'sage:v1:BBBB' WHERE id = 1;" }}),
    );
    try applyMigration(&db, migrations[16]);
    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM journal_entry;"));
}

test "migration 18 forgets saved eve sessions and keeps the chats" {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, migrations[0..17]);
    var db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    defer db.deinit();
    const setup = [_][]const u8{
        "INSERT INTO chat_conversation (id, title, eve_session_id, stream_index, events, updated_at) VALUES (1, 'Old chat', 'wrun_old', 1372, '', '2026-10-14T05:06:57.383Z');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{}');",
        "INSERT INTO chat_conversation (id, title, eve_session_id, stream_index, events, updated_at) VALUES (2, 'Never sent', NULL, 0, '', '2026-10-15T08:00:00.000Z');",
    };
    for (setup) |sql| {
        try std.testing.expectEqual(native_sdk.relational_store.Outcome.ok, db.exec(&.{.{ .sql = sql }}));
    }

    try applyMigration(&db, migrations[17]);

    try std.testing.expectEqual(@as(i64, 0), try countRows(&db, "SELECT count(*) AS n FROM chat_conversation WHERE eve_session_id IS NOT NULL OR stream_index != 0;"));
    // The transcript stays, and so does the list order.
    try std.testing.expectEqual(@as(i64, 2), try countRows(&db, "SELECT count(*) AS n FROM chat_conversation;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM chat_event WHERE conversation_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM chat_conversation WHERE id = 1 AND updated_at = '2026-10-14T05:06:57.383Z';"));
    try std.testing.expectEqual(@as(i64, 1), try countRows(&db, "SELECT count(*) AS n FROM chat_conversation WHERE id = 2 AND updated_at = '2026-10-15T08:00:00.000Z';"));
}

test "list returns seeded journal entries" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const json = try store.list(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Morning walk") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"format\":\"plain\"") != null);
}

test "save and get round-trip a new entry" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const saved = try store.save(
        "{\"id\":null,\"title\":\"New page\",\"date\":\"2026-09-02\",\"wordCount\":3,\"format\":\"tiptap\",\"offset\":0,\"chunk\":\"{\\\"type\\\":\\\"doc\\\"}\",\"done\":true}",
        &output,
    );
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"id\":4") != null);
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"updatedAt\":\"") != null);

    var get_out: [8192]u8 = undefined;
    const loaded = try store.get("{\"id\":4,\"offset\":0}", &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "New page") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "tiptap") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"updatedAt\":\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"done\":true") != null);
}

test "save overwrites its retained body after completion" {
    var store = try testStore();
    defer store.deinit();

    var output: [8192]u8 = undefined;
    _ = try store.save(
        "{\"id\":null,\"title\":\"New page\",\"date\":\"2026-09-02\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"secret\",\"done\":false}",
        &output,
    );
    const body_ptr = store.save_body.items.ptr;
    const body_len = store.save_body.items.len;
    try std.testing.expectEqualStrings("secret", store.save_body.items);

    _ = try store.save(
        "{\"id\":null,\"title\":\"New page\",\"date\":\"2026-09-02\",\"wordCount\":1,\"format\":\"plain\",\"offset\":6,\"chunk\":\"\",\"done\":true}",
        &output,
    );

    try std.testing.expect(!store.save_active);
    try std.testing.expectEqual(@as(usize, 0), store.save_body.items.len);
    const zeroes = [_]u8{0} ** 6;
    try std.testing.expectEqualSlices(u8, &zeroes, body_ptr[0..body_len]);
}

test "save rejects a negative chunk offset" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    try std.testing.expectError(error.InvalidSaveChunk, store.save(
        "{\"id\":null,\"title\":\"New page\",\"date\":\"2026-09-02\",\"wordCount\":3,\"format\":\"tiptap\",\"offset\":-1,\"chunk\":\"x\",\"done\":false}",
        &output,
    ));
}

test "save caps journal bodies at 1 MiB" {
    var store = try testStore();
    defer store.deinit();

    const max_body = try largeJournalBody(std.testing.allocator, max_save_body_bytes);
    defer std.testing.allocator.free(max_body);
    const id = try saveJournalBody(&store, "Maximum", max_body);
    try std.testing.expect(id > 0);

    const oversized = try largeJournalBody(std.testing.allocator, max_save_body_bytes + 1);
    defer std.testing.allocator.free(oversized);
    try std.testing.expectError(error.TooLarge, saveJournalBody(&store, "Too big", oversized));

    var output: [8192]u8 = undefined;
    const listed = try store.list(&output);
    try std.testing.expect(std.mem.indexOf(u8, listed, "Too big") == null);
}

test "delete removes an entry" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    _ = try store.delete("{\"id\":2}", &output);
    var list_out: [8192]u8 = undefined;
    const json = try store.list(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":2") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1") != null);
}

test "a new entry never takes the id of a deleted one" {
    var store = try testEmptyStore();
    defer store.deinit();
    try std.testing.expectEqual(@as(i64, 1), try saveJournalBody(&store, "First", "One."));
    const second = try saveJournalBody(&store, "Second", "Two.");
    try std.testing.expectEqual(@as(i64, 2), second);

    // Delete the newest entry. SQLite hands out MAX(id) + 1, which is its id.
    var out: [256]u8 = undefined;
    _ = try store.delete("{\"id\":2}", &out);
    try std.testing.expectEqual(@as(i64, 3), try saveJournalBody(&store, "Third", "Three."));

    // The old id opens nothing, not the entry that came after it.
    var get_out: [8192]u8 = undefined;
    try std.testing.expectError(error.NotFound, store.get("{\"id\":2,\"offset\":0}", &get_out));

    // Deleting every entry, or all data, does not start the ids over either.
    _ = try store.deleteEntries(&out);
    try std.testing.expectEqual(@as(i64, 4), try saveJournalBody(&store, "Fourth", "Four."));
    _ = try store.deleteAllData(&out);
    try std.testing.expectEqual(@as(i64, 5), try saveJournalBody(&store, "Fifth", "Five."));
}

test "an insert that names an entry id moves the counter up and never down" {
    // The fixture entries name their ids 1 to 3, the way a test rig does.
    var store = try testStore();
    defer store.deinit();
    try std.testing.expectEqual(@as(i64, 4), try saveJournalBody(&store, "After fixtures", "Four."));
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (40, '2026-09-10', 'Named', 'Named.', 1);" },
    }) == .ok);
    try std.testing.expectEqual(@as(i64, 41), try saveJournalBody(&store, "After named", "Forty-one."));

    // A lower id does not pull the counter back.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (7, '2026-09-11', 'Lower', 'Lower.', 1);" },
    }) == .ok);
    var out: [256]u8 = undefined;
    _ = try store.delete("{\"id\":41}", &out);
    _ = try store.delete("{\"id\":40}", &out);
    try std.testing.expectEqual(@as(i64, 42), try saveJournalBody(&store, "Next", "Next."));

    // A rig that reopens its file inserts the fixtures again. Rows it skips
    // leave the counter alone.
    try insertFixtureEntries(&store.db);
    try std.testing.expectEqual(@as(i64, 43), try saveJournalBody(&store, "After reopen", "Again."));
}

test "deleteAllData wipes entries and chats and leaves settings" {
    var store = try testStore();
    defer store.deinit();
    const insert_chat = store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (title, eve_session_id, stream_index, events) VALUES (?1, NULL, 0, ?2);",
        .params = &.{ .{ .text = "To wipe" }, .{ .text = "[]" } },
    }});
    try std.testing.expect(insert_chat == .ok);
    const insert_setting = store.db.exec(&.{.{
        .sql = "INSERT INTO app_setting (key, value) VALUES (?1, ?2);",
        .params = &.{ .{ .text = "lock.password_hash" }, .{ .text = "keep-me" } },
    }});
    try std.testing.expect(insert_setting == .ok);

    try std.testing.expectEqual(@as(u64, 0), store.data_generation);
    var output: [256]u8 = undefined;
    const wiped = try store.deleteAllData(&output);
    try std.testing.expectEqualStrings("{\"ok\":true}", wiped);
    try std.testing.expectEqual(@as(u64, 1), store.data_generation);

    var list_out: [8192]u8 = undefined;
    try std.testing.expectEqualStrings("{\"entries\":[]}", try store.list(&list_out));
    try std.testing.expectEqualStrings("{\"conversations\":[],\"unconverted\":[]}", try store.chatList(&list_out));

    var rows = KvRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = store.db.query(
        "SELECT key, value FROM app_setting WHERE key = 'lock.password_hash';",
        &.{},
        &rows,
        KvRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    try std.testing.expectEqualStrings("keep-me", rows.rows.items[0].value);
}

test "builtin agent instructions match the eve prompt file" {
    const contents = try std.Io.Dir.cwd().readFileAlloc(
        std.testing.io,
        "agent/agent/instructions.md",
        std.testing.allocator,
        .limited(64 * 1024),
    );
    defer std.testing.allocator.free(contents);
    try std.testing.expectEqualStrings(contents, builtin_agent_instructions);
}

test "agent instructions get returns the shipped prompt and empty user text" {
    var store = try testStore();
    defer store.deinit();
    var output: [16384]u8 = undefined;
    const json = try store.agentInstructionsGet(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "You are Sage") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"user\":\"\"") != null);
}

test "agent instructions json for Chat omits the shipped prompt" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.writeAgentUserInstructionsJson(&writer);
    try std.testing.expectEqualStrings("{\"user\":\"\"}", writer.buffered());

    var save_out: [256]u8 = undefined;
    _ = try store.agentInstructionsSave("{\"user\":\"Be direct.\"}", &save_out);
    var filled: [256]u8 = undefined;
    writer = std.Io.Writer.fixed(&filled);
    try store.writeAgentUserInstructionsJson(&writer);
    try std.testing.expectEqualStrings("{\"user\":\"Be direct.\"}", writer.buffered());
}

test "agent instructions save round-trips user text" {
    var store = try testStore();
    defer store.deinit();
    var output: [16384]u8 = undefined;
    const saved = try store.agentInstructionsSave("{\"user\":\"Be direct. Keep replies short.\"}", &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", saved);
    const json = try store.agentInstructionsGet(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Be direct. Keep replies short.") != null);

    _ = try store.agentInstructionsSave("{\"user\":\"\"}", &output);
    const cleared = try store.agentInstructionsGet(&output);
    try std.testing.expect(std.mem.indexOf(u8, cleared, "\"user\":\"\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, cleared, "Be direct.") == null);
}

test "agent instructions save rejects text over 8 KiB" {
    var store = try testStore();
    defer store.deinit();
    var user: [agent_user_instruction_max_bytes + 1]u8 = undefined;
    @memset(&user, 'a');
    var payload: [agent_user_instruction_max_bytes + 64]u8 = undefined;
    const json = std.fmt.bufPrint(&payload, "{{\"user\":\"{s}\"}}", .{user}) catch unreachable;
    var output: [256]u8 = undefined;
    try std.testing.expectError(error.TooLarge, store.agentInstructionsSave(json, &output));
}

test "deleteAllData keeps agent instructions" {
    var store = try testStore();
    defer store.deinit();
    var output: [16384]u8 = undefined;
    _ = try store.agentInstructionsSave("{\"user\":\"Stay after wipe.\"}", &output);
    _ = try store.deleteAllData(&output);
    const json = try store.agentInstructionsGet(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Stay after wipe.") != null);
}

test "search matches a body phrase and returns an excerpt" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const json = try store.search("{\"query\":\"fog\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Morning walk") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "fog") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":2") == null);
}

test "search matches a title and body phrase" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const json = try store.search("{\"query\":\"Sage\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":2") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "On building Sage") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"excerpt\":\"On building Sage\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1") == null);
}

test "search excerpt uses the title when the query is only in the title" {
    var store = try testStore();
    defer store.deinit();
    var save_out: [8192]u8 = undefined;
    _ = try store.save(
        "{\"id\":null,\"title\":\"Zebra title\",\"date\":\"2026-09-05\",\"wordCount\":4,\"format\":\"plain\",\"offset\":0,\"chunk\":\"No overlap in the body.\",\"done\":true}",
        &save_out,
    );
    var output: [8192]u8 = undefined;
    const json = try store.search("{\"query\":\"Zebra\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Zebra title") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"excerpt\":\"Zebra title\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "No overlap") == null);
}

test "search escapes LIKE wildcards" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const json = try store.search("{\"query\":\"%\"}", &output);
    try std.testing.expectEqualStrings("{\"entries\":[]}", json);
}

test "search returns no rows for a miss" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const json = try store.search("{\"query\":\"zzz\"}", &output);
    try std.testing.expectEqualStrings("{\"entries\":[]}", json);
}

test "search returns no rows for an empty query" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    const json = try store.search("{\"query\":\"\"}", &output);
    try std.testing.expectEqualStrings("{\"entries\":[]}", json);
}

test "jsonF32Array reads a missing field as null" {
    try std.testing.expect(try jsonF32Array("{\"query\":\"fog\"}", "embedding", std.testing.allocator) == null);
}

test "jsonF32Array reads an empty array" {
    const vec = (try jsonF32Array("{\"embedding\":[]}", "embedding", std.testing.allocator)) orelse
        return error.TestUnexpectedResult;
    defer std.testing.allocator.free(vec);
    try std.testing.expectEqual(@as(usize, 0), vec.len);
}

test "jsonF32Array reads finite floats" {
    const vec = (try jsonF32Array("{\"embedding\":[0.25,-1.5,2]}", "embedding", std.testing.allocator)) orelse
        return error.TestUnexpectedResult;
    defer std.testing.allocator.free(vec);
    try std.testing.expectEqual(@as(usize, 3), vec.len);
    try std.testing.expectEqual(@as(f32, 0.25), vec[0]);
    try std.testing.expectEqual(@as(f32, -1.5), vec[1]);
    try std.testing.expectEqual(@as(f32, 2), vec[2]);
}

test "jsonF32Array rejects a non-array field" {
    try std.testing.expectError(
        error.InvalidRequest,
        jsonF32Array("{\"embedding\":\"nope\"}", "embedding", std.testing.allocator),
    );
}

test "jsonF32Array rejects non-finite values" {
    try std.testing.expectError(
        error.InvalidRequest,
        jsonF32Array("{\"embedding\":[nan]}", "embedding", std.testing.allocator),
    );
    try std.testing.expectError(
        error.InvalidRequest,
        jsonF32Array("{\"embedding\":[inf]}", "embedding", std.testing.allocator),
    );
    try std.testing.expectError(
        error.InvalidRequest,
        jsonF32Array("{\"embedding\":[-inf]}", "embedding", std.testing.allocator),
    );
    try std.testing.expectError(
        error.InvalidRequest,
        jsonF32Array("{\"embedding\":[1e999]}", "embedding", std.testing.allocator),
    );
}

test "unescapeJsonString decodes unicode escapes and surrogate pairs" {
    var buf: [32]u8 = undefined;
    const vertical_tab = unescapeJsonString("\"A\\u000bB\"", &buf) orelse return error.TestUnexpectedResult;
    try std.testing.expectEqualStrings("A\x0bB", vertical_tab);
    const memo = unescapeJsonString("\"\\uD83D\\uDCDD\"", &buf) orelse return error.TestUnexpectedResult;
    try std.testing.expectEqualStrings("📝", memo);
}

test "save accepts a unicode escape in the title" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const saved = try store.save(
        "{\"id\":null,\"title\":\"A\\u000bB\",\"date\":\"2026-09-02\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"hi\",\"done\":true}",
        &output,
    );
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"id\":4") != null);
}

test "loadBody returns body and format for an entry" {
    var store = try testStore();
    defer store.deinit();
    const loaded = try store.loadBody(1);
    defer {
        store.allocator.free(loaded.body);
        store.allocator.free(loaded.format);
    }
    try std.testing.expect(loaded.body.len > 0);
    try std.testing.expectEqualStrings("plain", loaded.format);
}

test "loadBody fails for a missing entry" {
    var store = try testStore();
    defer store.deinit();
    try std.testing.expectError(error.NotFound, store.loadBody(999));
}

test "listExportMeta returns decrypted id date and title" {
    var store = try testStore();
    defer store.deinit();
    const meta = try store.listExportMeta();
    defer store.freeExportMeta(meta);
    try std.testing.expectEqual(@as(usize, 3), meta.len);
    try std.testing.expectEqual(@as(i64, 1), meta[0].id);
    try std.testing.expectEqualStrings("2026-08-28", meta[0].date);
    try std.testing.expectEqualStrings("Morning walk", meta[0].title);
}

test "replaceEmbeddings stores and replaces vectors" {
    var store = try testStore();
    defer store.deinit();

    const chunks = [_][]const u8{ "chunk one", "chunk two" };
    const vec1 = [_]f32{ 0.1, 0.2, 0.3 };
    const vec2 = [_]f32{ 0.4, 0.5, 0.6 };
    const vectors = [_][]const f32{ &vec1, &vec2 };
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");

    // Replace with different chunks — old ones should be gone.
    const chunks2 = [_][]const u8{"new chunk"};
    const vec3 = [_]f32{ 0.7, 0.8, 0.9 };
    const vectors2 = [_][]const f32{&vec3};
    try store.replaceEmbeddings(1, &chunks2, &vectors2, "nomic-embed-text:v1.5");

    // Verify via loadBody that the entry still exists (embeddings are stored separately).
    const loaded = try store.loadBody(1);
    defer {
        store.allocator.free(loaded.body);
        store.allocator.free(loaded.format);
    }
}

test "delete removes embeddings with the entry" {
    var store = try testStore();
    defer store.deinit();

    const chunks = [_][]const u8{"chunk one"};
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    const vectors = [_][]const f32{&vec};
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");

    var output: [256]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);

    // The entry should be gone.
    try std.testing.expectError(error.NotFound, store.loadBody(1));
}

test "delete removes dreamed memories including pinned and hidden" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{
        .{ .kind = "profile", .subject = "user", .fact = "Keeps a journal", .embedding = null },
        .{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &vec },
    };
    const events = [_]NewEvent{.{ .event = "Walked the creek", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");

    _ = try store.saveMemory(.{
        .kind = .fact,
        .id = 2,
        .subject = "Maya",
        .fact = "Lives across town",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    try store.deleteMemory(.event, 1);
    _ = try store.saveMemory(.{
        .kind = .fact,
        .subject = "Sam",
        .fact = "Brought soup",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    try std.testing.expectEqual(@as(i64, 2), try countSourceFacts(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceEvents(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceDreamState(&store, "entry", 1));

    var output: [256]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);

    try std.testing.expectEqual(@as(i64, 0), try countSourceFacts(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceEvents(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceDreamState(&store, "entry", 1));

    var list_out: [4096]u8 = undefined;
    const json = try store.listMemories(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, json, "Brought soup") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Keeps a journal") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives nearby") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives across town") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Walked the creek") == null);
    try std.testing.expectEqual(@as(i64, 1), try countSourceFacts(&store, user_memory_source, 0));
}

test "delete leaves memories from another entry" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const first = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &vec }};
    const second = [_]NewFact{.{ .kind = "fact", .subject = "Sam", .fact = "Brought soup", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &first, &.{}, "nomic-embed-text:v1.5");
    _ = try store.commitDreamMemory(.entry, 2, &second, &.{}, "nomic-embed-text:v1.5");

    var output: [256]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);

    try std.testing.expectEqual(@as(i64, 0), try countSourceFacts(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try countSourceFacts(&store, "entry", 2));
    var list_out: [4096]u8 = undefined;
    const json = try store.listMemories(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, json, "Brought soup") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives nearby") == null);
}

test "commitDreamMemory on a missing source inserts nothing" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);

    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Should not land", .embedding = &vec }};
    const events = [_]NewEvent{.{ .event = "Should not land either", .occurred_at = "2026-08-28", .embedding = &vec }};
    const written = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 0), written.facts);
    try std.testing.expectEqual(@as(usize, 0), written.events);
    try std.testing.expectEqual(@as(i64, 0), try countSourceFacts(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceEvents(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try countSourceDreamState(&store, "entry", 1));
}

test "pending embeddings include entries that were never embedded" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    const json = try store.listPendingEmbeddings("{}", &output);
    try std.testing.expectEqualStrings("{\"ids\":[1,2,3],\"chatIds\":[],\"summaryIds\":[],\"moreEntries\":false,\"moreSummaries\":false}", json);
}

test "pending embeddings skip an entry whose embedding is current" {
    var store = try testStore();
    defer store.deinit();
    const chunks = [_][]const u8{"chunk one"};
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    const vectors = [_][]const f32{&vec};
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");

    var output: [256]u8 = undefined;
    const json = try store.listPendingEmbeddings("{}", &output);
    try std.testing.expectEqualStrings("{\"ids\":[2,3],\"chatIds\":[],\"summaryIds\":[],\"moreEntries\":false,\"moreSummaries\":false}", json);
}

test "pending embeddings include an entry edited after it was embedded" {
    var store = try testStore();
    defer store.deinit();
    const chunks = [_][]const u8{"chunk one"};
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    const vectors = [_][]const f32{&vec};
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");
    // strftime fractional seconds are milliseconds; wait so the save is later.
    std.Io.sleep(std.testing.io, .fromMilliseconds(20), .awake) catch {};

    var save_out: [256]u8 = undefined;
    _ = try store.save(
        "{\"id\":1,\"title\":\"Morning walk\",\"date\":\"2026-08-28\",\"wordCount\":2,\"format\":\"plain\",\"offset\":0,\"chunk\":\"Edited later.\",\"done\":true}",
        &save_out,
    );

    var output: [256]u8 = undefined;
    const json = try store.listPendingEmbeddings("{}", &output);
    try std.testing.expectEqualStrings("{\"ids\":[1,2,3],\"chatIds\":[],\"summaryIds\":[],\"moreEntries\":false,\"moreSummaries\":false}", json);
}

// --- encrypted store ---

const EncRig = struct {
    vault: vault_mod.Vault,
    store: Store,

    /// Initializes in place: the vault borrows the store's database and the
    /// store points back at the vault, so the rig must not move afterwards.
    fn init(self: *EncRig, password: []const u8) !void {
        const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &migrations);
        var db = switch (open_result.outcome) {
            .ok => open_result.database.?,
            else => return error.SqliteMigrationFailed,
        };
        try insertFixtureEntries(&db);
        self.store = Store.init(std.testing.allocator, db);
        self.vault = try vault_mod.Vault.init(std.testing.allocator, std.testing.io, &self.store.db);
        self.store.vault = &self.vault;
        try self.vault.enable(password);
    }

    fn deinit(self: *EncRig) void {
        self.vault.deinit();
        self.store.deinit();
    }

    /// The raw stored title, straight from the database with no decryption.
    fn rawTitle(self: *EncRig, id: i64) ![]u8 {
        var rows = QueryRows.init(std.testing.allocator);
        defer rows.deinit();
        const outcome = self.store.db.query(
            "SELECT id, title FROM journal_entry WHERE id = ?1;",
            &.{.{ .integer = id }},
            &rows,
            QueryRows.collect,
        );
        if (outcome != .ok or rows.failed or rows.rows.items.len == 0) return error.SqliteQueryFailed;
        const row = rows.rows.items[0];
        const title = try std.testing.allocator.dupe(u8, row.title);
        return title;
    }

    /// The raw stored summary, straight from the database with no decryption.
    fn rawSummary(self: *EncRig, entry_id: i64) ![]u8 {
        var rows = ChunkTextRows.init(std.testing.allocator);
        defer rows.deinit();
        const outcome = self.store.db.query(
            "SELECT rowid, summary AS chunk_text FROM entry_summary WHERE entry_id = ?1;",
            &.{.{ .integer = entry_id }},
            &rows,
            ChunkTextRows.collect,
        );
        if (outcome != .ok or rows.failed or rows.rows.items.len == 0) return error.SqliteQueryFailed;
        return try std.testing.allocator.dupe(u8, rows.rows.items[0].text);
    }
};

test "encrypted save and get round-trip through ciphertext" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    var save_out: [8192]u8 = undefined;
    const saved = try rig.store.save(
        "{\"id\":null,\"title\":\"Secret page\",\"date\":\"2026-09-06\",\"wordCount\":2,\"format\":\"plain\",\"offset\":0,\"chunk\":\"Words nobody should read.\",\"done\":true}",
        &save_out,
    );
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"id\":4") != null);

    // On disk, title and body are prefixed ciphertext.
    const raw = try rig.rawTitle(4);
    defer std.testing.allocator.free(raw);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(raw));
    try std.testing.expect(std.mem.indexOf(u8, raw, "Secret page") == null);

    // Through the store, they read back as plain text.
    var get_out: [8192]u8 = undefined;
    const loaded = try rig.store.get("{\"id\":4,\"offset\":0}", &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Secret page") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Words nobody should read.") != null);
}

test "encrypted list decrypts titles" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    const json = try rig.store.list(&output);
    // Seed rows are still plaintext until a rewrite; they read fine either way.
    try std.testing.expect(std.mem.indexOf(u8, json, "Morning walk") != null);
}

test "encrypted search matches plaintext seed rows and new ciphertext rows" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    var save_out: [8192]u8 = undefined;
    _ = try rig.store.save(
        "{\"id\":null,\"title\":\"Hidden note\",\"date\":\"2026-09-06\",\"wordCount\":3,\"format\":\"plain\",\"offset\":0,\"chunk\":\"A fog of my own.\",\"done\":true}",
        &save_out,
    );

    var output: [8192]u8 = undefined;
    const json = try rig.store.search("{\"query\":\"fog\"}", &output);
    // The plaintext seed row and the freshly encrypted row both match.
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":4") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Hidden note") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":2") == null);
}

test "encrypted search keeps newest-first order" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    var save_out: [8192]u8 = undefined;
    _ = try rig.store.save(
        "{\"id\":null,\"title\":\"Newer fog\",\"date\":\"2026-09-06\",\"wordCount\":2,\"format\":\"plain\",\"offset\":0,\"chunk\":\"fog again\",\"done\":true}",
        &save_out,
    );

    var output: [8192]u8 = undefined;
    const json = try rig.store.search("{\"query\":\"fog\"}", &output);
    const newer = std.mem.indexOf(u8, json, "\"id\":4").?;
    const seed = std.mem.indexOf(u8, json, "\"id\":1").?;
    try std.testing.expect(newer < seed);
}

test "replaceEmbeddings stores chunk text encrypted" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const chunks = [_][]const u8{"a chunk of writing"};
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    const vectors = [_][]const f32{&vec};
    try rig.store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");

    var rows = ChunkTextRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.store.db.query(
        "SELECT rowid, chunk_text FROM entry_embedding WHERE entry_id = 1;",
        &.{},
        &rows,
        ChunkTextRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    const stored = rows.rows.items[0].text;
    try std.testing.expect(vault_mod.Vault.isEncryptedField(stored));
    try std.testing.expect(std.mem.indexOf(u8, stored, "a chunk of writing") == null);
}

test "store reads and writes refuse when the key is missing" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"Hello fog","turnId":"turn_0"}}]
    ;
    _ = try saveChatEvents(&rig.store, "Hidden chat", events);
    var save_out: [256]u8 = undefined;
    _ = try rig.store.agentInstructionsSave("{\"user\":\"Hidden prompt.\"}", &save_out);

    // Encrypt the seed rows too, so every stored field needs the key.
    try rig.store.setRowsEncrypted(true);

    // Simulate a fresh launch: encryption is on, but nobody has unlocked.
    rig.vault.deinit();
    rig.vault = try vault_mod.Vault.init(std.testing.allocator, std.testing.io, &rig.store.db);
    rig.store.vault = &rig.vault;

    var output: [8192]u8 = undefined;
    try std.testing.expectError(error.Locked, rig.store.list(&output));
    try std.testing.expectError(error.Locked, rig.store.get("{\"id\":1,\"offset\":0}", &output));
    try std.testing.expectError(error.Locked, rig.store.search("{\"query\":\"fog\"}", &output));
    try std.testing.expectError(error.Locked, rig.store.chatSearch("{\"query\":\"fog\"}", &output));
    try std.testing.expectError(error.Locked, rig.store.save(
        "{\"id\":null,\"title\":\"Nope\",\"date\":\"2026-09-06\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"no\",\"done\":true}",
        &output,
    ));
    try std.testing.expectError(error.Locked, rig.store.loadBody(1));
    try std.testing.expectError(error.Locked, rig.store.agentInstructionsGet(&output));
    try std.testing.expectError(error.Locked, rig.store.agentInstructionsSave("{\"user\":\"Nope\"}", &output));
}

test "setRowsEncrypted rewrites rows in both directions" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    // Seed rows start as plaintext.
    const before = try rig.rawTitle(1);
    defer std.testing.allocator.free(before);
    try std.testing.expectEqualStrings("Morning walk", before);

    try rig.store.setRowsEncrypted(true);
    const encrypted = try rig.rawTitle(1);
    defer std.testing.allocator.free(encrypted);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(encrypted));

    var output: [8192]u8 = undefined;
    const json = try rig.store.search("{\"query\":\"fog\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1") != null);

    try rig.store.setRowsEncrypted(false);
    const after = try rig.rawTitle(1);
    defer std.testing.allocator.free(after);
    try std.testing.expectEqualStrings("Morning walk", after);
}

test "setRowsEncrypted rewrites agent instructions" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const insert = rig.store.db.exec(&.{.{
        .sql = "INSERT INTO agent_instruction (key, value) VALUES (?1, ?2);",
        .params = &.{ .{ .text = "user" }, .{ .text = "Be direct." } },
    }});
    try std.testing.expect(insert == .ok);

    try rig.store.setRowsEncrypted(true);
    var rows = KvRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.store.db.query(
        "SELECT key, value FROM agent_instruction WHERE key = 'user';",
        &.{},
        &rows,
        KvRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(rows.rows.items[0].value));
    try std.testing.expect(std.mem.indexOf(u8, rows.rows.items[0].value, "Be direct.") == null);

    var output: [16384]u8 = undefined;
    const json = try rig.store.agentInstructionsGet(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Be direct.") != null);

    try rig.store.setRowsEncrypted(false);
    var after = KvRows.init(std.testing.allocator);
    defer after.deinit();
    const after_outcome = rig.store.db.query(
        "SELECT key, value FROM agent_instruction WHERE key = 'user';",
        &.{},
        &after,
        KvRows.collect,
    );
    try std.testing.expect(after_outcome == .ok);
    try std.testing.expectEqualStrings("Be direct.", after.rows.items[0].value);
}

test "setRowsEncrypted rewrites entry summaries" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    // A summary written before encryption sits in plaintext until the rewrite.
    const insert = rig.store.db.exec(&.{.{
        .sql = "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) VALUES (?1, ?2, ?3, ?4, ?5);",
        .params = &.{
            .{ .integer = 1 },
            .{ .text = "A walk in the fog." },
            .{ .blob = "vec" },
            .{ .text = "qwen3:8b" },
            .{ .text = "nomic-embed-text:v1.5" },
        },
    }});
    try std.testing.expect(insert == .ok);

    try rig.store.setRowsEncrypted(true);
    const encrypted = try rig.rawSummary(1);
    defer std.testing.allocator.free(encrypted);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(encrypted));
    try std.testing.expect(std.mem.indexOf(u8, encrypted, "A walk in the fog.") == null);

    try rig.store.setRowsEncrypted(false);
    const decrypted = try rig.rawSummary(1);
    defer std.testing.allocator.free(decrypted);
    try std.testing.expectEqualStrings("A walk in the fog.", decrypted);
}

test "setSecureDelete turns on for the write connection" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    try rig.store.setSecureDelete(true);
    var statement = try rig.store.db.write_db.prepareOne("PRAGMA secure_delete;");
    defer statement.finalize();
    try std.testing.expectEqual(.row, try statement.step());
    try std.testing.expectEqual(@as(i64, 1), statement.columnInt(0));
}

test "scrubStorage keeps encrypted rows readable" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    try rig.store.setRowsEncrypted(true);
    try rig.store.scrubStorage();

    var output: [8192]u8 = undefined;
    const loaded = try rig.store.get("{\"id\":1,\"offset\":0}", &output);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Morning walk") != null);
    const found = try rig.store.search("{\"query\":\"fog\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, found, "\"id\":1") != null);
}

const FileRig = struct {
    vault: vault_mod.Vault,
    store: Store,

    fn init(self: *FileRig, data_dir: []const u8) !void {
        const open_result = try native_sdk.RelationalStore.openMigrated(std.testing.allocator, data_dir, &migrations);
        var db = switch (open_result.outcome) {
            .ok => open_result.database.?,
            else => return error.SqliteMigrationFailed,
        };
        try insertFixtureEntries(&db);
        self.store = Store.init(std.testing.allocator, db);
        self.vault = try vault_mod.Vault.init(std.testing.allocator, std.testing.io, &self.store.db);
        self.store.vault = &self.vault;
    }

    fn deinit(self: *FileRig) void {
        self.vault.deinit();
        self.store.deinit();
    }
};

fn readDirFile(dir: std.Io.Dir, name: [:0]const u8) ![]u8 {
    const io = std.testing.io;
    var file = dir.openFile(io, name, .{}) catch |err| switch (err) {
        error.FileNotFound => return std.testing.allocator.dupe(u8, ""),
        else => return err,
    };
    defer file.close(io);
    var read_buffer: [4096]u8 = undefined;
    var reader = file.reader(io, &read_buffer);
    return reader.interface.allocRemaining(std.testing.allocator, .limited(16 * 1024 * 1024));
}

/// Whether `app.db` or its write-ahead log still holds `needle`. Used by the
/// tests that prove a rebuild removed old bytes from the file.
pub fn dbFilesContain(dir: std.Io.Dir, needle: []const u8) !bool {
    const db = try readDirFile(dir, "app.db");
    defer std.testing.allocator.free(db);
    if (std.mem.indexOf(u8, db, needle) != null) return true;
    const wal = try readDirFile(dir, "app.db-wal");
    defer std.testing.allocator.free(wal);
    return std.mem.indexOf(u8, wal, needle) != null;
}

test "scrubStorage restores the SQL sandbox after a rebuild" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    try rig.store.setRowsEncrypted(true);
    try rig.store.scrubStorage();
    try std.testing.expectError(error.Misuse, rig.store.db.write_db.exec("ATTACH DATABASE ':memory:' AS escaped;"));
}

test "scrubStorage fails while another connection is writing" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &path_buf);
    const data_dir = std.fs.path.dirname(path_buf[0..keep_len]) orelse return error.NoDir;

    var rig: FileRig = undefined;
    try rig.init(data_dir);
    defer rig.deinit();
    try rig.vault.enable("correct horse");
    try rig.store.setRowsEncrypted(true);

    var extra = try @TypeOf(rig.store.db.write_db).open(rig.store.db.path);
    defer extra.close();
    try extra.exec("BEGIN IMMEDIATE;");
    try extra.exec("UPDATE journal_entry SET title = title WHERE id = 1;");
    try std.testing.expectError(error.Busy, rig.store.scrubStorage());
    try extra.exec("ROLLBACK;");
    try rig.store.scrubStorage();
}

test "a mid-rewrite crash leaves plaintext until the rewrite resumes" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &path_buf);
    const data_dir = std.fs.path.dirname(path_buf[0..keep_len]) orelse return error.NoDir;

    const canary = "SAGE_REWRITE_CRASH_CANARY_c4e8a1b0d2f6";
    {
        var rig: FileRig = undefined;
        try rig.init(data_dir);
        defer rig.deinit();
        var output: [8192]u8 = undefined;
        _ = try rig.store.save(
            "{\"id\":null,\"title\":\"Rewrite canary\",\"date\":\"2026-09-08\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"SAGE_REWRITE_CRASH_CANARY_c4e8a1b0d2f6\",\"done\":true}",
            &output,
        );
        try rig.vault.enable("correct horse");
        try std.testing.expect(rig.vault.rewrite_pending);
    }
    try std.testing.expect(try dbFilesContain(tmp.dir, canary));

    {
        var rig: FileRig = undefined;
        try rig.init(data_dir);
        defer rig.deinit();
        try std.testing.expect(rig.vault.enabled);
        try std.testing.expect(rig.vault.rewrite_pending);
        try rig.vault.unlockWithPassword("correct horse");
        try rig.store.setRowsEncrypted(true);
        try rig.vault.setRewritePending(false);
        try rig.store.scrubStorage();
        try rig.vault.setScrubPending(false);
        var output: [8192]u8 = undefined;
        const loaded = try rig.store.get("{\"id\":4,\"offset\":0}", &output);
        try std.testing.expect(std.mem.indexOf(u8, loaded, canary) != null);
    }
    try std.testing.expect(!try dbFilesContain(tmp.dir, canary));
}

test "scrubStorage removes plaintext bytes from the database file" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &path_buf);
    const data_dir = std.fs.path.dirname(path_buf[0..keep_len]) orelse return error.NoDir;

    const canary = "SAGE_PLAINTEXT_SCRUB_CANARY_7b3e9f2a4c1d";
    {
        var rig: FileRig = undefined;
        try rig.init(data_dir);
        defer rig.deinit();
        var output: [8192]u8 = undefined;
        _ = try rig.store.save(
            "{\"id\":null,\"title\":\"Scrub canary\",\"date\":\"2026-09-08\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"SAGE_PLAINTEXT_SCRUB_CANARY_7b3e9f2a4c1d\",\"done\":true}",
            &output,
        );
    }
    try std.testing.expect(try dbFilesContain(tmp.dir, canary));

    {
        var rig: FileRig = undefined;
        try rig.init(data_dir);
        defer rig.deinit();
        try rig.vault.enable("correct horse");
        try rig.store.setRowsEncrypted(true);
        try rig.store.scrubStorage();
        var output: [8192]u8 = undefined;
        const loaded = try rig.store.get("{\"id\":4,\"offset\":0}", &output);
        try std.testing.expect(std.mem.indexOf(u8, loaded, canary) != null);
    }
    try std.testing.expect(!try dbFilesContain(tmp.dir, canary));
    try std.testing.expect(!try dbFilesContain(tmp.dir, "counted the crows"));
}

test "deleteAllData removes wiped plaintext from the database file" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &path_buf);
    const data_dir = std.fs.path.dirname(path_buf[0..keep_len]) orelse return error.NoDir;

    const canary = "SAGE_DELETE_ALL_CANARY_9d2c8e4f1a7b";
    {
        var rig: FileRig = undefined;
        try rig.init(data_dir);
        defer rig.deinit();
        var output: [8192]u8 = undefined;
        _ = try rig.store.save(
            "{\"id\":null,\"title\":\"Wipe canary\",\"date\":\"2026-09-13\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"SAGE_DELETE_ALL_CANARY_9d2c8e4f1a7b\",\"done\":true}",
            &output,
        );
        try std.testing.expect(try dbFilesContain(tmp.dir, canary));
        _ = try rig.store.deleteAllData(&output);
        try std.testing.expectEqualStrings("{\"entries\":[]}", try rig.store.list(&output));
    }
    try std.testing.expect(!try dbFilesContain(tmp.dir, canary));
    try std.testing.expect(!try dbFilesContain(tmp.dir, "counted the crows"));
}

test "cosineSimilarity ranks a matching vector higher" {
    const query = [_]f32{ 1.0, 0.0, 0.0 };
    const close = [_]f32{ 0.9, 0.1, 0.0 };
    const far = [_]f32{ 0.0, 1.0, 0.0 };
    try std.testing.expect(cosineSimilarity(&query, &close) > cosineSimilarity(&query, &far));
}

test "cosineSimilarityStored agrees with cosineSimilarity on random vectors of any length" {
    const a = std.testing.allocator;
    var prng = std.Random.DefaultPrng.init(0x5eed);
    const random = prng.random();
    // Lengths below, at, and past the eight numbers added at a time, odd
    // ones, and the lengths embedding models use.
    const lengths = [_]usize{ 1, 2, 3, 7, 8, 9, 15, 16, 17, 31, 33, 383, 768, 1024, 4096 };
    for (lengths) |len| {
        for (0..20) |_| {
            const query = try a.alloc(f32, len);
            defer a.free(query);
            const stored = try a.alloc(f32, len);
            defer a.free(stored);
            for (query, stored) |*left, *right| {
                left.* = random.floatNorm(f32);
                right.* = random.floatNorm(f32);
            }
            const blob = try encodeVector(a, stored);
            defer a.free(blob);
            const fast = cosineSimilarityStored(query, blob) orelse return error.TestUnexpectedResult;
            try std.testing.expectApproxEqAbs(cosineSimilarity(query, stored), fast, 1e-5);
            // The same vector scores 1, and its opposite scores -1.
            const same = try encodeVector(a, query);
            defer a.free(same);
            try std.testing.expectApproxEqAbs(@as(f32, 1), cosineSimilarityStored(query, same).?, 1e-5);
            for (query) |*value| value.* = -value.*;
            try std.testing.expectApproxEqAbs(@as(f32, -1), cosineSimilarityStored(query, same).?, 1e-5);
        }
    }

    // A zero vector scores 0, and bytes that are not a vector as long as the
    // query are not compared.
    const zero = [_]f32{0} ** 9;
    const ones = [_]f32{1} ** 9;
    const zero_blob = try encodeVector(a, &zero);
    defer a.free(zero_blob);
    try std.testing.expectEqual(@as(?f32, 0), cosineSimilarityStored(&ones, zero_blob));
    try std.testing.expectEqual(@as(?f32, null), cosineSimilarityStored(ones[0..8], zero_blob));
    try std.testing.expectEqual(@as(?f32, null), cosineSimilarityStored(&ones, zero_blob[0..35]));
    try std.testing.expectEqual(@as(?f32, null), cosineSimilarityStored(&.{}, &.{}));
}

test "semanticSearch returns the closest entry" {
    var store = try testStore();
    defer store.deinit();

    const chunks_a = [_][]const u8{"walked without headphones"};
    const vec_a = [_]f32{ 1.0, 0.0, 0.0 };
    const vectors_a = [_][]const f32{&vec_a};
    try store.replaceEmbeddings(1, &chunks_a, &vectors_a, "nomic-embed-text:v1.5");

    const chunks_b = [_][]const u8{"building Sage on this machine"};
    const vec_b = [_]f32{ 0.0, 1.0, 0.0 };
    const vectors_b = [_][]const f32{&vec_b};
    try store.replaceEmbeddings(2, &chunks_b, &vectors_b, "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const query = [_]f32{ 1.0, 0.0, 0.0 };
    try store.semanticSearch(&query, 5, &writer);
    const json = writer.buffered();
    const first = std.mem.indexOf(u8, json, "\"id\":1") orelse return error.TestUnexpectedResult;
    const second = std.mem.indexOf(u8, json, "\"id\":2") orelse return error.TestUnexpectedResult;
    try std.testing.expect(first < second);
    try std.testing.expect(std.mem.indexOf(u8, json, "walked without headphones") != null);
}

test "semanticSearch returns no rows when nothing is embedded" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const query = [_]f32{ 1.0, 0.0 };
    try store.semanticSearch(&query, 5, &writer);
    try std.testing.expectEqualStrings("{\"entries\":[]}", writer.buffered());
}

test "memory mode reset removes chats and memories but preserves journal indexes" {
    var store = try testStore();
    defer store.deinit();

    const vector = [_]f32{ 1, 0, 0 };
    const chunks = [_][]const u8{"journal words"};
    const vectors = [_][]const f32{&vector};
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");
    try store.replaceSummary(1, "A journal summary.", &vector, "qwen3:8b", "nomic-embed-text:v1.5");

    const chat_insert = store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (?1, ?2, ?3);",
        .params = &.{ .{ .integer = 44 }, .{ .text = "Old chat" }, .{ .text = "" } },
    }});
    try std.testing.expect(chat_insert == .ok);
    const facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Old memory", .embedding = &vector }};
    const events = [_]NewEvent{.{ .event = "Old event", .occurred_at = "2026-09-01", .embedding = &vector }};
    _ = try store.commitDreamMemory(.conversation, 44, &facts, &events, "nomic-embed-text:v1.5");
    try store.markDreamed(.entry, 1);

    try store.disableMemoriesAndChats();

    var memories_out: [4096]u8 = undefined;
    const memories = try store.listMemories(&memories_out);
    try std.testing.expect(std.mem.indexOf(u8, memories, "Old memory") == null);
    try std.testing.expect(std.mem.indexOf(u8, memories, "Old event") == null);
    var chats_out: [4096]u8 = undefined;
    const chats = try store.chatList(&chats_out);
    try std.testing.expect(std.mem.indexOf(u8, chats, "Old chat") == null);
    try std.testing.expect(!(try store.entryEmbeddingsStale(1)));
    try std.testing.expect(!(try store.entrySummaryStale(1)));

    const pending_before_enable = try store.listPendingDream(false);
    defer store.allocator.free(pending_before_enable);
    for (pending_before_enable) |item| {
        try std.testing.expect(!(item.source == .entry and item.id == 1));
        try std.testing.expect(item.source != .conversation);
    }

    try store.refreshMemoryExtractions();
    const pending_after_enable = try store.listPendingDream(true);
    defer store.allocator.free(pending_after_enable);
    try std.testing.expectEqual(@as(usize, 3), pending_after_enable.len);
    try std.testing.expect(!(try store.entryEmbeddingsStale(1)));
    try std.testing.expect(!(try store.entrySummaryStale(1)));
}

test "pending summaries include entries that were never summarized" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    const json = try store.listPendingSummaries(&output);
    try std.testing.expectEqualStrings("{\"ids\":[1,2,3]}", json);
}

test "pending summaries skip an entry whose summary is current" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    try store.replaceSummary(1, "A walk in the fog.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [256]u8 = undefined;
    const json = try store.listPendingSummaries(&output);
    try std.testing.expectEqualStrings("{\"ids\":[2,3]}", json);
}

test "pending summaries include an entry edited after it was summarized" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    try store.replaceSummary(1, "A walk in the fog.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");
    std.Io.sleep(std.testing.io, .fromMilliseconds(20), .awake) catch {};

    var save_out: [256]u8 = undefined;
    _ = try store.save(
        "{\"id\":1,\"title\":\"Morning walk\",\"date\":\"2026-08-28\",\"wordCount\":2,\"format\":\"plain\",\"offset\":0,\"chunk\":\"Edited later.\",\"done\":true}",
        &save_out,
    );

    var output: [256]u8 = undefined;
    const json = try store.listPendingSummaries(&output);
    try std.testing.expectEqualStrings("{\"ids\":[1,2,3]}", json);
}

test "searchEntries ranks the entries that pass the cutoff" {
    var store = try testStore();
    defer store.deinit();

    const vec_a = [_]f32{ 1.0, 0.0, 0.0 };
    try store.replaceSummary(1, "Walked without headphones.", &vec_a, "qwen3:8b", "nomic-embed-text:v1.5");
    // 0.8 against the query: lower than entry 1, well above the cutoff.
    const vec_b = [_]f32{ 0.8, 0.6, 0.0 };
    try store.replaceSummary(2, "Building Sage on this machine.", &vec_b, "qwen3:8b", "nomic-embed-text:v1.5");
    // Nothing in common with the query.
    const vec_c = [_]f32{ 0.0, 0.0, 1.0 };
    try store.replaceSummary(3, "A quiet evening in.", &vec_c, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const query = [_]f32{ 1.0, 0.0, 0.0 };
    try store.searchEntries(.{ .vector = &query, .limit = 5 }, &writer);
    const json = writer.buffered();
    const first = std.mem.indexOf(u8, json, "\"id\":1") orelse return error.TestUnexpectedResult;
    const second = std.mem.indexOf(u8, json, "\"id\":2") orelse return error.TestUnexpectedResult;
    try std.testing.expect(first < second);
    try std.testing.expect(std.mem.indexOf(u8, json, "Walked without headphones.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":3") == null);
    // Without a range the answer still counts what the cutoff dropped.
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":2,\"belowCutoff\":1,\"unreadable\":0}"));
    try std.testing.expect(std.mem.indexOf(u8, json, "\"total\"") == null);
}

test "searchEntries returns no rows when nothing is summarized" {
    var store = try testStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const query = [_]f32{ 1.0, 0.0 };
    try store.searchEntries(.{ .vector = &query, .limit = 5 }, &writer);
    try std.testing.expectEqualStrings("{\"entries\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0}", writer.buffered());
}

test "searchEntries keeps to entries dated inside the range" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1.0, 0.0, 0.0 };
    try store.replaceSummary(1, "Walked without headphones.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(2, "Building Sage on this machine.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(3, "A quiet evening in.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const range = DateRange.parse("2026-08-29", "2026-08-31").?;
    try store.searchEntries(.{ .vector = &vec, .range = range, .limit = 5 }, &writer);
    const json = writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1,") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":2,") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":3,") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "],\"matched\":2,\"belowCutoff\":0,\"unreadable\":0,\"total\":2,\"unsummarized\":0}") != null);
}

test "searchEntries counts what the cutoff dropped and what has no summary" {
    var store = try testStore();
    defer store.deinit();
    const near = [_]f32{ 1.0, 0.0, 0.0 };
    const far = [_]f32{ 0.0, 1.0, 0.0 };
    try store.replaceSummary(1, "Walked without headphones.", &near, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(2, "Building Sage on this machine.", &far, "qwen3:8b", "nomic-embed-text:v1.5");
    // Entry 3 has no summary.

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const range = DateRange.parse("2026-08-01", "2026-08-31").?;
    try store.searchEntries(.{ .vector = &near, .range = range, .limit = 5 }, &writer);
    const json = writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, json, "],\"matched\":1,\"belowCutoff\":1,\"unreadable\":0,\"total\":3,\"unsummarized\":1}") != null);
}

test "searchEntries names the nearest dates when the range holds no entries" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1.0, 0.0, 0.0 };

    var after_all: [512]u8 = undefined;
    var writer = std.Io.Writer.fixed(&after_all);
    try store.searchEntries(.{ .vector = &vec, .range = DateRange.parse("2026-09-01", "2026-09-30").?, .limit = 5 }, &writer);
    try std.testing.expectEqualStrings(
        "{\"entries\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"total\":0,\"unsummarized\":0,\"nearest\":{\"before\":\"2026-08-31\",\"after\":null}}",
        writer.buffered(),
    );

    var between: [512]u8 = undefined;
    writer = std.Io.Writer.fixed(&between);
    try store.searchEntries(.{ .vector = &vec, .range = DateRange.parse("2026-08-30", "2026-08-30").?, .limit = 5 }, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "\"nearest\":{\"before\":\"2026-08-29\",\"after\":\"2026-08-31\"}") != null);

    var before_all: [512]u8 = undefined;
    writer = std.Io.Writer.fixed(&before_all);
    try store.searchEntries(.{ .vector = &vec, .range = DateRange.parse("2026-01-01", "2026-01-31").?, .limit = 5 }, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "\"nearest\":{\"before\":null,\"after\":\"2026-08-28\"}") != null);
}

test "listEntriesInRange lists the entries in a range oldest first" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1.0, 0.0, 0.0 };
    try store.replaceSummary(2, "Building   Sage\non this machine.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.listEntriesInRange(DateRange.parse("2026-08-28", "2026-08-31").?, 25, &writer);
    const json = writer.buffered();
    const first = std.mem.indexOf(u8, json, "Morning walk") orelse return error.TestUnexpectedResult;
    const second = std.mem.indexOf(u8, json, "On building Sage") orelse return error.TestUnexpectedResult;
    const third = std.mem.indexOf(u8, json, "Quiet evening") orelse return error.TestUnexpectedResult;
    try std.testing.expect(first < second and second < third);
    // A summary shows with its whitespace collapsed.
    try std.testing.expect(std.mem.indexOf(u8, json, "Building Sage on this machine.") != null);
    // An entry with no summary shows the start of its body.
    try std.testing.expect(std.mem.indexOf(u8, json, "The fog sat low over the trail this morning.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\"") == null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"total\":3}"));
}

test "listEntriesInRange stays inside the range" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.listEntriesInRange(DateRange.parse("2026-08-29", "2026-08-30").?, 25, &writer);
    const json = writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, json, "On building Sage") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Morning walk") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Quiet evening") == null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"total\":1}"));
}

test "listEntriesInRange picks evenly from the entries in a long range" {
    var store = try testEmptyStore();
    defer store.deinit();
    for (1..11) |day| {
        var date_buf: [10]u8 = undefined;
        const date = try std.fmt.bufPrint(&date_buf, "2026-09-{d:0>2}", .{day});
        const outcome = store.db.exec(&.{.{
            .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (?1, ?2, 'A day', 'Body text.', 2);",
            .params = &.{ .{ .integer = @intCast(day) }, .{ .text = date } },
        }});
        try std.testing.expect(outcome == .ok);
    }

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.listEntriesInRange(DateRange.parse("2026-09-01", "2026-09-10").?, 3, &writer);
    const json = writer.buffered();
    // The middle of each third of ten entries.
    try std.testing.expect(std.mem.indexOf(u8, json, "2026-09-02") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "2026-09-06") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "2026-09-09") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "2026-09-01") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "2026-09-10") == null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"total\":10}"));
}

test "listEntriesInRange names the nearest dates when the range holds no entries" {
    var store = try testStore();
    defer store.deinit();
    var output: [512]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.listEntriesInRange(DateRange.parse("2026-10-01", "2026-10-31").?, 10, &writer);
    try std.testing.expectEqualStrings(
        "{\"entries\":[],\"total\":0,\"nearest\":{\"before\":\"2026-08-31\",\"after\":null}}",
        writer.buffered(),
    );
}

test "listEntriesInRange reads encrypted summaries" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    try rig.store.replaceSummary(1, "A walk in the fog.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try rig.store.listEntriesInRange(DateRange.parse("2026-08-28", "2026-08-28").?, 25, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "A walk in the fog.") != null);
}

test "a list snippet collapses whitespace and cuts on a character boundary" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    try std.testing.expectEqualStrings("a b c", try listSnippet(a, "  a \n\n b\t c  "));
    try std.testing.expectEqualStrings("", try listSnippet(a, " \n "));

    // Two-byte characters make the window land mid-character.
    const long = "é" ** 300;
    const cut = try listSnippet(a, long);
    try std.testing.expect(std.unicode.utf8ValidateSlice(cut));
    try std.testing.expect(std.mem.endsWith(u8, cut, excerpt_ellipsis));
    try std.testing.expect(cut.len <= list_snippet_window + excerpt_ellipsis.len);

    const short = try listSnippet(a, "Short text.");
    try std.testing.expectEqualStrings("Short text.", short);
}

test "jsonDateRange reads from and to" {
    try std.testing.expect(jsonDateRange("{\"query\":\"x\"}") == .absent);
    try std.testing.expect(jsonDateRange("{}") == .absent);

    const found = jsonDateRange("{\"query\":\"x\",\"from\":\"2026-03-01\",\"to\":\"2026-03-31\"}");
    try std.testing.expectEqualStrings("2026-03-01", &found.range.from);
    try std.testing.expectEqualStrings("2026-03-31", &found.range.to);

    try std.testing.expect(jsonDateRange("{\"from\":\"2026-03-01\"}") == .invalid);
    try std.testing.expect(jsonDateRange("{\"to\":\"2026-03-01\"}") == .invalid);
    try std.testing.expect(jsonDateRange("{\"from\":\"2026-03-31\",\"to\":\"2026-03-01\"}") == .invalid);
    try std.testing.expect(jsonDateRange("{\"from\":\"March\",\"to\":\"2026-03-01\"}") == .invalid);
    try std.testing.expect(jsonDateRange("{\"from\":3,\"to\":4}") == .invalid);
}

test "DateRange.parse accepts one day and rejects reversed or malformed dates" {
    try std.testing.expect(DateRange.parse("2026-03-01", "2026-03-01") != null);
    try std.testing.expect(DateRange.parse("2026-03-02", "2026-03-01") == null);
    try std.testing.expect(DateRange.parse("2026-3-1", "2026-03-01") == null);
    try std.testing.expect(DateRange.parse("2026-03-01", "") == null);
}

test "DateRange.parse rejects dates that are not on the calendar" {
    const good = "2026-03-01";
    for ([_][]const u8{ "2026-13-01", "2026-00-10", "2026-02-30", "2026-02-29", "2026-04-31", "2026-01-00", "2026-01-32", "2026-99-99" }) |bad| {
        try std.testing.expect(DateRange.parse(bad, "2026-12-31") == null);
        try std.testing.expect(DateRange.parse(good, bad) == null);
    }
    try std.testing.expect(DateRange.parse("2028-02-29", "2028-02-29") != null);
    try std.testing.expect(DateRange.parse("2026-01-31", "2026-12-31") != null);
}

test "searchEntries counts summaries it cannot compare" {
    var store = try testStore();
    defer store.deinit();
    const near = [_]f32{ 1.0, 0.0, 0.0 };
    // An earlier embedding model left this vector a different length.
    const short = [_]f32{ 1.0, 0.0 };
    try store.replaceSummary(1, "Walked without headphones.", &near, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(2, "Building Sage on this machine.", &short, "qwen3:8b", "old-embed");
    // A blob that is not a whole number of floats.
    const outcome = store.db.exec(&.{.{
        .sql = "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) VALUES (3, 'A quiet evening in.', x'00', 'm', 'e');",
    }});
    try std.testing.expect(outcome == .ok);

    var ranged: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&ranged);
    const range = DateRange.parse("2026-08-01", "2026-08-31").?;
    try store.searchEntries(.{ .vector = &near, .range = range, .limit = 5 }, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":2,\"total\":3,\"unsummarized\":0}") != null);

    var unranged: [8192]u8 = undefined;
    writer = std.Io.Writer.fixed(&unranged);
    try store.searchEntries(.{ .vector = &near, .limit = 5 }, &writer);
    try std.testing.expect(std.mem.endsWith(u8, writer.buffered(), "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":2}"));
}

test "searchEntries without a range says when the cutoff dropped everything" {
    var store = try testStore();
    defer store.deinit();
    const far = [_]f32{ 0.0, 1.0, 0.0 };
    try store.replaceSummary(1, "Walked without headphones.", &far, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    const query = [_]f32{ 1.0, 0.0, 0.0 };
    try store.searchEntries(.{ .vector = &query, .limit = 5 }, &writer);
    try std.testing.expectEqualStrings("{\"entries\":[],\"matched\":0,\"belowCutoff\":1,\"unreadable\":0}", writer.buffered());
}

test "encrypted replaceSummary stores ciphertext" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const vec = [_]f32{ 0.1, 0.2, 0.3 };
    try rig.store.replaceSummary(1, "A walk in the fog.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");

    var rows = ChunkTextRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.store.db.query(
        "SELECT rowid, summary AS chunk_text FROM entry_summary WHERE entry_id = 1;",
        &.{},
        &rows,
        ChunkTextRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(rows.rows.items[0].text));
    try std.testing.expect(std.mem.indexOf(u8, rows.rows.items[0].text, "A walk in the fog.") == null);

    var output: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try rig.store.searchEntries(.{ .vector = &vec, .limit = 5 }, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "A walk in the fog.") != null);
}

test "listPendingDream includes seed entries and skips after indexes and Dream are current" {
    var store = try testStore();
    defer store.deinit();
    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 3), pending.len);
    try std.testing.expect(try store.entryEmbeddingsStale(1));
    try std.testing.expect(try store.entrySummaryStale(1));
    for (pending) |item| {
        if (item.source == .entry and item.id == 1) {
            try std.testing.expect(item.needs_memory_extraction);
        }
    }

    const vector = [_]f32{ 0.1, 0.2, 0.3 };
    const chunks = [_][]const u8{"Morning walk"};
    const vectors = [_][]const f32{&vector};
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");
    try store.replaceSummary(1, "A morning walk.", &vector, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.markDreamed(.entry, 1);

    const after = try store.listPendingDream(false);
    defer store.allocator.free(after);
    try std.testing.expectEqual(@as(usize, 2), after.len);
    for (after) |item| {
        try std.testing.expect(!(item.source == .entry and item.id == 1));
    }
}

test "countPendingDream matches listPendingDream" {
    var store = try testStore();
    defer store.deinit();
    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(pending.len, try store.countPendingDream(false));
    try store.markDreamed(.entry, 1);
    const after = try store.listPendingDream(false);
    defer store.allocator.free(after);
    try std.testing.expectEqual(after.len, try store.countPendingDream(false));
}

test "listPendingDream still answers when more sources are pending than the store returns" {
    var store = try testStore();
    defer store.deinit();
    // 8,200 chats that Dream has already visited but that have no summary and
    // no index yet, the way a build without memory leaves them. The store
    // refuses a result of more than 8,192 rows.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8200) INSERT INTO chat_conversation (id, title, events) SELECT i, 'Chat', '' FROM n;" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) SELECT id, 0, '{\"type\":\"message.received\",\"data\":{\"message\":\"hello\"}}' FROM chat_conversation;" },
        .{ .sql = "INSERT INTO dream_state (source_type, source_id, dreamed_at) SELECT 'conversation', id, '2999-01-01T00:00:00.000Z' FROM chat_conversation;" },
    }) == .ok);

    // The count reads every pending source, so the Dream dot stays on.
    try std.testing.expectEqual(@as(usize, 8203), try store.countPendingDream(false));

    // A batch is capped, with entries first and then chats by id.
    const first = try store.listPendingDream(false);
    defer store.allocator.free(first);
    try std.testing.expectEqual(dream_pending_limit, first.len);
    for (first[0..3]) |item| try std.testing.expectEqual(DreamSource.entry, item.source);
    try std.testing.expectEqual(DreamSource.conversation, first[3].source);
    try std.testing.expectEqual(@as(i64, 1), first[3].id);
    try std.testing.expectEqual(@as(i64, 4093), first[first.len - 1].id);

    // Each next batch starts after the last source of the one before.
    const second = try store.listPendingDreamAfter(first[first.len - 1], false);
    defer store.allocator.free(second);
    try std.testing.expectEqual(dream_pending_limit, second.len);
    try std.testing.expectEqual(@as(i64, 4094), second[0].id);
    const third = try store.listPendingDreamAfter(second[second.len - 1], false);
    defer store.allocator.free(third);
    try std.testing.expectEqual(@as(usize, 8203 - 2 * dream_pending_limit), third.len);
    const last = try store.listPendingDreamAfter(third[third.len - 1], false);
    defer store.allocator.free(last);
    try std.testing.expectEqual(@as(usize, 0), last.len);
}

test "listPendingDreamAfter lists entries before chats whatever their ids" {
    var store = try testStore();
    defer store.deinit();
    _ = try saveChatEvents(&store, "Chat", two_turn_chat);
    const all = try store.listPendingDream(false);
    defer store.allocator.free(all);
    try std.testing.expectEqual(@as(usize, 4), all.len);
    try std.testing.expectEqual(DreamSource.entry, all[2].source);
    try std.testing.expectEqual(DreamSource.conversation, all[3].source);

    const after_entry = try store.listPendingDreamAfter(all[0], false);
    defer store.allocator.free(after_entry);
    try std.testing.expectEqual(@as(usize, 3), after_entry.len);
    const after_last_entry = try store.listPendingDreamAfter(all[2], false);
    defer store.allocator.free(after_last_entry);
    try std.testing.expectEqual(@as(usize, 1), after_last_entry.len);
    try std.testing.expectEqual(DreamSource.conversation, after_last_entry[0].source);
}

test "listPendingDream schedules stale chat indexes in every build" {
    var store = try testStore();
    defer store.deinit();
    const chat_id = try saveChatEvents(
        &store,
        "Index repair",
        "[{\"type\":\"message.received\",\"data\":{\"message\":\"hello\"}}]",
    );
    try store.markDreamed(.conversation, chat_id);
    var output: [256]u8 = undefined;
    _ = try store.deleteEmbeddings(&output);

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    var found_chat = false;
    for (pending) |item| {
        if (item.source == .conversation and item.id == chat_id) {
            found_chat = true;
            try std.testing.expect(!item.needs_memory_extraction);
        }
    }
    try std.testing.expect(found_chat);
}

test "listPendingDream skips index-only entries without text" {
    var store = try testStore();
    defer store.deinit();
    const insert = store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (entry_date, title, body, word_count, body_format, updated_at) VALUES ('2026-09-20', 'Empty page', '', 0, 'plain', '2026-09-20T00:00:00.000Z');",
        .params = &.{},
    }});
    try std.testing.expect(insert == .ok);
    try store.markDreamed(.entry, 4);
    var output: [256]u8 = undefined;
    _ = try store.deleteEmbeddings(&output);

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    for (pending) |item| {
        try std.testing.expect(!(item.source == .entry and item.id == 4));
    }
}

test "lastDreamedAt is empty until markDreamed" {
    var store = try testStore();
    defer store.deinit();
    try std.testing.expect((try store.lastDreamedAt()) == null);

    try store.markDreamed(.entry, 1);
    const first = (try store.lastDreamedAt()) orelse return error.TestExpectedEqual;
    defer store.allocator.free(first);
    try std.testing.expect(std.mem.indexOf(u8, first, "T") != null);
    try std.testing.expect(std.mem.endsWith(u8, first, "Z"));
}

test "commitDreamMemory ranks facts and lists profile rows" {
    var store = try testStore();
    defer store.deinit();
    const near = [_]f32{ 1, 0, 0 };
    const far = [_]f32{ 0, 1, 0 };
    const facts = [_]NewFact{
        .{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &near },
        .{ .kind = "fact", .subject = "user", .fact = "Builds software", .embedding = &far },
        .{ .kind = "profile", .subject = "user", .fact = "Prefers quiet walks", .embedding = null },
    };
    const written = try store.commitDreamMemory(.entry, 1, &facts, &.{}, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 3), written.facts);
    try std.testing.expectEqual(@as(usize, 0), written.events);

    var output: [2048]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.semanticSearchFacts(&near, 5, &writer);
    const ranked = writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, ranked, "Lives nearby") != null);
    // A fact scoring under the floor is left out and counted.
    try std.testing.expect(std.mem.indexOf(u8, ranked, "Builds software") == null);
    try std.testing.expect(std.mem.endsWith(u8, ranked, "],\"belowCutoff\":1}"));
    try std.testing.expect(std.mem.indexOf(u8, ranked, "Prefers quiet walks") == null);
    try std.testing.expect(std.mem.indexOf(u8, ranked, "\"sourceType\":\"entry\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, ranked, "\"sourceId\":1") != null);

    var profile_out: [2048]u8 = undefined;
    var profile_writer = std.Io.Writer.fixed(&profile_out);
    try store.listProfile(profile_recall_limit, &profile_writer);
    const profile_json = profile_writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, profile_json, "Prefers quiet walks") != null);
    try std.testing.expect(std.mem.indexOf(u8, profile_json, "\"sourceType\":\"entry\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, profile_json, "\"sourceId\":1") != null);
}

test "commitDreamMemory ranks events" {
    var store = try testStore();
    defer store.deinit();
    const near = [_]f32{ 1, 0, 0 };
    const far = [_]f32{ 0, 1, 0 };
    const events = [_]NewEvent{
        .{ .event = "Walked the creek trail", .occurred_at = "2026-08-28", .embedding = &near },
        .{ .event = "Sat down to write", .occurred_at = "2026-08-31", .embedding = &far },
    };
    const written = try store.commitDreamMemory(.entry, 1, &.{}, &events, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 0), written.facts);
    try std.testing.expectEqual(@as(usize, 2), written.events);

    var output: [2048]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.semanticSearchEvents(&near, 5, &writer);
    const ranked = writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, ranked, "Walked the creek trail") != null);
    try std.testing.expect(std.mem.indexOf(u8, ranked, "Sat down to write") == null);
    try std.testing.expect(std.mem.endsWith(u8, ranked, "],\"belowCutoff\":1}"));
    try std.testing.expect(std.mem.indexOf(u8, ranked, "2026-08-28") != null);
    try std.testing.expect(std.mem.indexOf(u8, ranked, "\"sourceType\":\"entry\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, ranked, "\"sourceId\":1") != null);
}

test "commitDreamMemory replaces the same source instead of appending" {
    var store = try testStore();
    defer store.deinit();
    const first_vec = [_]f32{ 1, 0, 0 };
    const second_vec = [_]f32{ 0, 1, 0 };
    const first_facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &first_vec }};
    const first_events = [_]NewEvent{.{ .event = "Walked", .occurred_at = "2026-08-28", .embedding = &first_vec }};
    _ = try store.commitDreamMemory(.entry, 1, &first_facts, &first_events, "nomic-embed-text:v1.5");

    const second_facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Moved away", .embedding = &second_vec }};
    const second_events = [_]NewEvent{.{ .event = "Sat down", .occurred_at = "2026-08-31", .embedding = &second_vec }};
    const written = try store.commitDreamMemory(.entry, 1, &second_facts, &second_events, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 1), written.facts);
    try std.testing.expectEqual(@as(usize, 1), written.events);

    var fact_out: [2048]u8 = undefined;
    var fact_writer = std.Io.Writer.fixed(&fact_out);
    try store.semanticSearchFacts(&second_vec, 5, &fact_writer);
    try std.testing.expect(std.mem.indexOf(u8, fact_writer.buffered(), "Moved away") != null);
    try std.testing.expect(std.mem.indexOf(u8, fact_writer.buffered(), "Lives nearby") == null);

    var event_out: [2048]u8 = undefined;
    var event_writer = std.Io.Writer.fixed(&event_out);
    try store.semanticSearchEvents(&second_vec, 5, &event_writer);
    try std.testing.expect(std.mem.indexOf(u8, event_writer.buffered(), "Sat down") != null);
    try std.testing.expect(std.mem.indexOf(u8, event_writer.buffered(), "Walked") == null);

    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    var found_index_only_entry = false;
    for (pending) |item| {
        if (item.source == .entry and item.id == 1) {
            found_index_only_entry = true;
            try std.testing.expect(!item.needs_memory_extraction);
        }
    }
    try std.testing.expect(found_index_only_entry);
}

test "commitDreamMemory skips a profile fact already stored by another source" {
    var store = try testStore();
    defer store.deinit();
    const first = [_]NewFact{.{ .kind = "profile", .subject = "user", .fact = "Keeps a journal", .embedding = null }};
    const first_written = try store.commitDreamMemory(.entry, 1, &first, &.{}, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 1), first_written.facts);

    const second = [_]NewFact{.{ .kind = "profile", .subject = "user", .fact = "keeps a journal", .embedding = null }};
    const second_written = try store.commitDreamMemory(.entry, 2, &second, &.{}, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 0), second_written.facts);

    var profile_out: [2048]u8 = undefined;
    var profile_writer = std.Io.Writer.fixed(&profile_out);
    try store.listProfile(profile_recall_limit, &profile_writer);
    const body = profile_writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, body, "Keeps a journal") != null);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, body, "\"id\":"));
}

test "listMemories omits hidden rows and profile save needs no embedding" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{
        .{ .kind = "profile", .subject = "user", .fact = "Keeps a journal", .embedding = null },
        .{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &vec },
    };
    const events = [_]NewEvent{.{ .event = "Walked the creek", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");

    const profile_id = try store.saveMemory(.{
        .kind = .profile,
        .fact = "Prefers quiet walks",
        .model_name = "user",
    });
    try std.testing.expect(profile_id > 0);

    try store.deleteMemory(.fact, 2);
    try store.deleteMemory(.event, 1);

    var output: [4096]u8 = undefined;
    const json = try store.listMemories(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Keeps a journal") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Prefers quiet walks") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives nearby") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Walked the creek") == null);

    var profile_out: [2048]u8 = undefined;
    var profile_writer = std.Io.Writer.fixed(&profile_out);
    try store.listProfile(profile_recall_limit, &profile_writer);
    try std.testing.expect(std.mem.indexOf(u8, profile_writer.buffered(), "Keeps a journal") != null);
}

test "saveMemory rejects a fact or event without an embedding" {
    var store = try testStore();
    defer store.deinit();
    try std.testing.expectError(error.InvalidEmbedding, store.saveMemory(.{
        .kind = .fact,
        .subject = "Maya",
        .fact = "Lives nearby",
        .model_name = "user",
    }));
    try std.testing.expectError(error.InvalidEmbedding, store.saveMemory(.{
        .kind = .event,
        .event = "Walked",
        .occurred_at = "2026-08-28",
        .model_name = "user",
    }));
}

test "pinned user edits survive a second Dream of the same source" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const first_facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &vec }};
    const first_events = [_]NewEvent{.{ .event = "Walked", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &first_facts, &first_events, "nomic-embed-text:v1.5");

    _ = try store.saveMemory(.{
        .kind = .fact,
        .id = 1,
        .subject = "Maya",
        .fact = "Lives across town",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    _ = try store.saveMemory(.{
        .kind = .event,
        .id = 1,
        .event = "Sat down to write",
        .occurred_at = "2026-08-31",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    const user_id = try store.saveMemory(.{
        .kind = .fact,
        .subject = "Sam",
        .fact = "Brought soup",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    const second_facts = [_]NewFact{
        .{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &vec },
        .{ .kind = "fact", .subject = "Maya", .fact = "Moved away", .embedding = &vec },
    };
    const second_events = [_]NewEvent{
        .{ .event = "Walked", .occurred_at = "2026-08-28", .embedding = &vec },
        .{ .event = "Took a train", .occurred_at = "2026-09-01", .embedding = &vec },
    };
    const written = try store.commitDreamMemory(.entry, 1, &second_facts, &second_events, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(usize, 1), written.facts);
    try std.testing.expectEqual(@as(usize, 1), written.events);

    var list_out: [4096]u8 = undefined;
    const json = try store.listMemories(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives across town") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Brought soup") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Moved away") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Sat down to write") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Took a train") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives nearby") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"Walked\"") == null);

    var fact_out: [2048]u8 = undefined;
    var fact_writer = std.Io.Writer.fixed(&fact_out);
    try store.semanticSearchFacts(&vec, 5, &fact_writer);
    try std.testing.expect(std.mem.indexOf(u8, fact_writer.buffered(), "Brought soup") != null);

    try store.deleteMemory(.fact, user_id);
    var after_out: [4096]u8 = undefined;
    const after = try store.listMemories(&after_out);
    try std.testing.expect(std.mem.indexOf(u8, after, "Brought soup") == null);
}

test "listMemories orders events by occurred_at newest first" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    _ = try store.saveMemory(.{
        .kind = .event,
        .event = "Earlier walk",
        .occurred_at = "2026-08-01",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    _ = try store.saveMemory(.{
        .kind = .event,
        .event = "Later trip",
        .occurred_at = "2026-09-01",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    _ = try store.saveMemory(.{
        .kind = .event,
        .event = "Unknown date",
        .occurred_at = "unknown",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    _ = try store.saveMemory(.{
        .kind = .event,
        .event = "Undated note",
        .occurred_at = "",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    var output: [4096]u8 = undefined;
    const json = try store.listMemories(&output);
    const later = std.mem.indexOf(u8, json, "Later trip") orelse return error.TestExpectedEqual;
    const earlier = std.mem.indexOf(u8, json, "Earlier walk") orelse return error.TestExpectedEqual;
    const unknown = std.mem.indexOf(u8, json, "Unknown date") orelse return error.TestExpectedEqual;
    const undated = std.mem.indexOf(u8, json, "Undated note") orelse return error.TestExpectedEqual;
    try std.testing.expect(later < earlier);
    try std.testing.expect(earlier < unknown);
    try std.testing.expect(earlier < undated);
}

test "listMemories includes the journal title for an event source" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{};
    const events = [_]NewEvent{.{ .event = "Walked the creek", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");

    var output: [4096]u8 = undefined;
    const json = try store.listMemories(&output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"sourceTitle\":\"Morning walk\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Walked the creek") != null);
}

test "memory search matches profile, facts, and events" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    _ = try store.saveMemory(.{
        .kind = .profile,
        .fact = "Keeps a journal",
        .model_name = "user",
    });
    _ = try store.saveMemory(.{
        .kind = .fact,
        .subject = "Maya",
        .fact = "Lives nearby",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    _ = try store.saveMemory(.{
        .kind = .event,
        .event = "Walked the creek",
        .occurred_at = "2026-08-28",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    var profile_out: [4096]u8 = undefined;
    const profile_json = try store.memorySearch("{\"query\":\"journal\"}", &profile_out);
    try std.testing.expect(std.mem.indexOf(u8, profile_json, "\"kind\":\"profile\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, profile_json, "Keeps a journal") != null);
    try std.testing.expect(std.mem.indexOf(u8, profile_json, "Lives nearby") == null);

    var fact_out: [4096]u8 = undefined;
    const fact_json = try store.memorySearch("{\"query\":\"nearby\"}", &fact_out);
    try std.testing.expect(std.mem.indexOf(u8, fact_json, "\"kind\":\"fact\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, fact_json, "\"subject\":\"Maya\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, fact_json, "Lives nearby") != null);

    var event_out: [4096]u8 = undefined;
    const event_json = try store.memorySearch("{\"query\":\"creek\"}", &event_out);
    try std.testing.expect(std.mem.indexOf(u8, event_json, "\"kind\":\"event\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, event_json, "Walked the creek") != null);
}

test "memory search matches a fact subject" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    _ = try store.saveMemory(.{
        .kind = .fact,
        .subject = "Maya",
        .fact = "Lives nearby",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    var output: [4096]u8 = undefined;
    const json = try store.memorySearch("{\"query\":\"Maya\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"kind\":\"fact\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"excerpt\":\"Lives nearby\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives nearby") != null);
}

test "memory search omits hidden rows" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Lives nearby", .embedding = &vec }};
    const events = [_]NewEvent{.{ .event = "Walked the creek", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");
    try store.deleteMemory(.fact, 1);
    try store.deleteMemory(.event, 1);

    var output: [4096]u8 = undefined;
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.memorySearch("{\"query\":\"nearby\"}", &output));
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.memorySearch("{\"query\":\"creek\"}", &output));
}

test "memory search does not match sourceTitle or the You label" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    _ = try store.saveMemory(.{
        .kind = .profile,
        .fact = "Keeps a journal",
        .model_name = "user",
    });
    const facts = [_]NewFact{};
    const events = [_]NewEvent{.{ .event = "Walked the creek", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");

    var output: [4096]u8 = undefined;
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.memorySearch("{\"query\":\"You\"}", &output));
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.memorySearch("{\"query\":\"Morning\"}", &output));
}

test "memory search returns no rows for a miss or empty query" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    _ = try store.saveMemory(.{
        .kind = .fact,
        .subject = "Maya",
        .fact = "Lives nearby",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.memorySearch("{\"query\":\"zzz\"}", &output));
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.memorySearch("{\"query\":\"\"}", &output));
}

test "memory search keeps newest-first order and caps at 25" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    var i: usize = 0;
    while (i < 26) : (i += 1) {
        var fact_buf: [32]u8 = undefined;
        const fact = try std.fmt.bufPrint(&fact_buf, "fog item {d:0>2}", .{i});
        _ = try store.saveMemory(.{
            .kind = .fact,
            .subject = "Cap",
            .fact = fact,
            .embedding = &vec,
            .model_name = "nomic-embed-text:v1.5",
        });
    }

    var output: [16 * 1024]u8 = undefined;
    const json = try store.memorySearch("{\"query\":\"fog\"}", &output);
    try std.testing.expectEqual(@as(usize, 25), std.mem.count(u8, json, "\"kind\":\"fact\""));
    try std.testing.expect(std.mem.indexOf(u8, json, "fog item 00") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "fog item 25") != null);
    const newer = std.mem.indexOf(u8, json, "fog item 25") orelse return error.TestExpectedEqual;
    const older = std.mem.indexOf(u8, json, "fog item 01") orelse return error.TestExpectedEqual;
    try std.testing.expect(newer < older);
}

test "encrypted memory search matches ciphertext rows" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    _ = try rig.store.saveMemory(.{
        .kind = .profile,
        .fact = "Keeps a journal",
        .model_name = "user",
    });
    _ = try rig.store.saveMemory(.{
        .kind = .fact,
        .subject = "Maya",
        .fact = "Lives nearby",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    _ = try rig.store.saveMemory(.{
        .kind = .event,
        .event = "Walked the creek",
        .occurred_at = "2026-08-28",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });

    var output: [4096]u8 = undefined;
    const json = try rig.store.memorySearch("{\"query\":\"nearby\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"kind\":\"fact\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lives nearby") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Keeps a journal") == null);

    var event_out: [4096]u8 = undefined;
    const event_json = try rig.store.memorySearch("{\"query\":\"creek\"}", &event_out);
    try std.testing.expect(std.mem.indexOf(u8, event_json, "Walked the creek") != null);
}

test "loadConversationText keeps user and assistant text" {
    var store = try testStore();
    defer store.deinit();
    const insert = store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (title, eve_session_id, stream_index, events) VALUES (?1, NULL, 0, '');",
        .params = &.{.{ .text = "A talk" }},
    }});
    try std.testing.expect(insert == .ok);
    const user_event = "{\"type\":\"message.received\",\"data\":{\"message\":\"Hello Sage\",\"parts\":[{\"type\":\"text\",\"text\":\"Hello Sage\"}],\"turnId\":\"turn_0\"}}";
    const empty_event = "{\"type\":\"message.completed\",\"data\":{\"finishReason\":\"stop\",\"message\":null}}";
    const tool_event = "{\"type\":\"action.result\",\"data\":{\"status\":\"completed\"}}";
    const assistant_event = "{\"type\":\"message.completed\",\"data\":{\"finishReason\":\"stop\",\"message\":\"The fog lifted.\"}}";
    const events_insert = store.db.exec(&.{
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, ?1);",
            .params = &.{.{ .text = user_event }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 1, ?1);",
            .params = &.{.{ .text = empty_event }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 2, ?1);",
            .params = &.{.{ .text = tool_event }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 3, ?1);",
            .params = &.{.{ .text = assistant_event }},
        },
    });
    try std.testing.expect(events_insert == .ok);

    const loaded = try store.loadConversationText(1);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "User: Hello Sage") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "Sage: The fog lifted.") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "action.result") == null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "completed") == null);
    try std.testing.expectEqualStrings(loaded.text, loaded.recent);
    try std.testing.expect(!loaded.title_locked);
    // Memory extraction reads what the user said and leaves out Sage's reply.
    try std.testing.expectEqualStrings("User: Hello Sage", loaded.user_text);
    try std.testing.expect(std.mem.indexOf(u8, loaded.user_text, "Sage:") == null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.user_text, "fog") == null);
}

test "loadConversationText keeps each User message and no Sage message in user_text" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Moving", two_turn_chat);
    const loaded = try store.loadConversationText(id);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    // The whole transcript names both speakers, and the user's part only one.
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "Sage: ") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.user_text, "Sage: ") == null);
    try std.testing.expect(std.mem.startsWith(u8, loaded.user_text, "User: "));
    try std.testing.expectEqual(
        std.mem.count(u8, loaded.text, "User: "),
        std.mem.count(u8, loaded.user_text, "User: "),
    );
    // What Sage said back is not in it.
    try std.testing.expect(std.mem.indexOf(u8, loaded.user_text, "Moving is a lot to carry.") == null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "Moving is a lot to carry.") != null);
}

test "loadConversationText gives no user_text for a chat of Sage lines alone" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Greeting",
        \\[{"type":"message.completed","data":{"finishReason":"stop","message":"Hello. What is on your mind?"}}]
    );
    const loaded = try store.loadConversationText(id);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "Sage: Hello.") != null);
    try std.testing.expectEqual(@as(usize, 0), loaded.user_text.len);
}

test "loadConversationText recent keeps the last four messages" {
    var store = try testStore();
    defer store.deinit();
    const insert = store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (title, eve_session_id, stream_index, events) VALUES (?1, NULL, 0, '');",
        .params = &.{.{ .text = "A talk" }},
    }});
    try std.testing.expect(insert == .ok);
    const oldest = "{\"type\":\"message.received\",\"data\":{\"message\":\"Oldest\",\"turnId\":\"turn_0\"}}";
    const second = "{\"type\":\"message.received\",\"data\":{\"message\":\"Second\",\"turnId\":\"turn_1\"}}";
    const tool_event = "{\"type\":\"action.result\",\"data\":{\"status\":\"completed\"}}";
    const third = "{\"type\":\"message.received\",\"data\":{\"message\":\"Third\",\"turnId\":\"turn_2\"}}";
    const assistant_event = "{\"type\":\"message.completed\",\"data\":{\"finishReason\":\"stop\",\"message\":\"A reply.\"}}";
    const newest = "{\"type\":\"message.received\",\"data\":{\"message\":\"Newest\",\"turnId\":\"turn_3\"}}";
    const events_insert = store.db.exec(&.{
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, ?1);",
            .params = &.{.{ .text = oldest }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 1, ?1);",
            .params = &.{.{ .text = second }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 2, ?1);",
            .params = &.{.{ .text = tool_event }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 3, ?1);",
            .params = &.{.{ .text = third }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 4, ?1);",
            .params = &.{.{ .text = assistant_event }},
        },
        .{
            .sql = "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 5, ?1);",
            .params = &.{.{ .text = newest }},
        },
    });
    try std.testing.expect(events_insert == .ok);

    const loaded = try store.loadConversationText(1);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "User: Oldest") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.recent, "User: Oldest") == null);
    try std.testing.expectEqualStrings(
        "User: Second\n\nUser: Third\n\nSage: A reply.\n\nUser: Newest",
        loaded.recent,
    );
    try std.testing.expect(std.mem.indexOf(u8, loaded.recent, "action.result") == null);
}

test "chat search matches user and assistant text" {
    var store = try testStore();
    defer store.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"Hello Sage","turnId":"turn_0"}},{"type":"message.completed","data":{"finishReason":"stop","message":null}},{"type":"action.result","data":{"status":"completed"}},{"type":"message.completed","data":{"finishReason":"stop","message":"The fog lifted."}}]
    ;
    _ = try saveChatEvents(&store, "A talk", events);

    var output: [8192]u8 = undefined;
    const user_json = try store.chatSearch("{\"query\":\"Hello Sage\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, user_json, "\"conversationId\":1") != null);
    try std.testing.expect(std.mem.indexOf(u8, user_json, "\"role\":\"user\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, user_json, "\"seq\":0") != null);
    try std.testing.expect(std.mem.indexOf(u8, user_json, "Hello Sage") != null);

    var assistant_out: [8192]u8 = undefined;
    const assistant_json = try store.chatSearch("{\"query\":\"fog\"}", &assistant_out);
    try std.testing.expect(std.mem.indexOf(u8, assistant_json, "\"role\":\"assistant\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, assistant_json, "\"seq\":3") != null);
    try std.testing.expect(std.mem.indexOf(u8, assistant_json, "The fog lifted.") != null);
    try std.testing.expect(std.mem.indexOf(u8, assistant_json, "action.result") == null);
}

test "chat search matches a title when no message hits" {
    var store = try testStore();
    defer store.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"No overlap","turnId":"turn_0"}}]
    ;
    _ = try saveChatEvents(&store, "Zebra chat", events);

    var output: [8192]u8 = undefined;
    const json = try store.chatSearch("{\"query\":\"Zebra\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Zebra chat") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"seq\":null") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"role\":null") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "No overlap") == null);
}

test "chat search returns no rows for a miss, empty query, or wildcard" {
    var store = try testStore();
    defer store.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"Hello Sage","turnId":"turn_0"}}]
    ;
    _ = try saveChatEvents(&store, "A talk", events);

    var output: [8192]u8 = undefined;
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.chatSearch("{\"query\":\"zzz\"}", &output));
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.chatSearch("{\"query\":\"\"}", &output));
    try std.testing.expectEqualStrings("{\"hits\":[]}", try store.chatSearch("{\"query\":\"%\"}", &output));
}

test "encrypted chat search matches ciphertext titles and events" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"A fog of my own.","turnId":"turn_0"}}]
    ;
    _ = try saveChatEvents(&rig.store, "Hidden chat", events);

    var output: [8192]u8 = undefined;
    const json = try rig.store.chatSearch("{\"query\":\"fog\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Hidden chat") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "A fog of my own.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"role\":\"user\"") != null);
}

test "chat search keeps the newest three message hits per conversation" {
    var store = try testStore();
    defer store.deinit();
    const busy =
        \\[{"type":"message.received","data":{"message":"fog 0","turnId":"t0"}},{"type":"message.received","data":{"message":"fog 1","turnId":"t1"}},{"type":"message.received","data":{"message":"fog 2","turnId":"t2"}},{"type":"message.received","data":{"message":"fog 3","turnId":"t3"}},{"type":"message.received","data":{"message":"fog 4","turnId":"t4"}}]
    ;
    _ = try saveChatEvents(&store, "Busy chat", busy);
    const other =
        \\[{"type":"message.received","data":{"message":"other fog","turnId":"t0"}}]
    ;
    _ = try saveChatEvents(&store, "Quiet chat", other);

    var output: [8192]u8 = undefined;
    const json = try store.chatSearch("{\"query\":\"fog\"}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Busy chat") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Quiet chat") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "fog 0") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "fog 1") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "fog 2") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "fog 4") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "other fog") != null);
}

const two_turn_chat =
    \\[{"type":"message.received","data":{"message":"I keep waking at 4am."}},
    \\{"type":"actions.requested","data":{"actions":[]}},
    \\{"type":"message.completed","data":{"message":"That sounds tiring. What is on your mind then?"}},
    \\{"type":"message.received","data":{"message":"Mostly the move to Lisbon."}},
    \\{"type":"message.completed","data":{"message":"Moving is a lot to carry."}}]
;

/// Index every message of chat `id` with `vector`, the way the bridge does.
fn indexChatWith(store: *Store, id: i64, vector: []const f32) !void {
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    const vectors = try std.testing.allocator.alloc([]const f32, batch.messages.len);
    defer std.testing.allocator.free(vectors);
    for (vectors) |*vec| vec.* = vector;
    try std.testing.expect(try store.addChatMessageEmbeddings(id, batch, vectors, "nomic-embed-text:v1.5"));
}

fn setChatVector(store: *Store, id: i64, seq: i64, vector: []const f32) !void {
    const blob = try encodeVector(std.testing.allocator, vector);
    defer std.testing.allocator.free(blob);
    const outcome = store.db.exec(&.{.{
        .sql = "UPDATE chat_embedding SET embedding = ?1 WHERE conversation_id = ?2 AND chunk_index = ?3;",
        .params = &.{ .{ .blob = blob }, .{ .integer = id }, .{ .integer = seq } },
    }});
    try std.testing.expect(outcome == .ok);
}

fn setSavedAt(store: *Store, id: i64, saved_at: ?[]const u8) !void {
    const outcome = store.db.exec(&.{.{
        .sql = "UPDATE chat_event SET saved_at = ?1 WHERE conversation_id = ?2;",
        .params = &.{ if (saved_at) |value| .{ .text = value } else .null_value, .{ .integer = id } },
    }});
    try std.testing.expect(outcome == .ok);
}

test "chat saves stamp each new event with saved_at" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT count(*) AS n FROM chat_event WHERE saved_at IS NOT NULL;"));
    try std.testing.expectEqual(@as(i64, 1), id);
}

test "a new chat never takes the id of a deleted one" {
    var store = try testEmptyStore();
    defer store.deinit();
    const first = try saveChatEvents(&store, "First", two_turn_chat);
    const second = try saveChatEvents(&store, "Second", two_turn_chat);
    try std.testing.expectEqual(@as(i64, 1), first);
    try std.testing.expectEqual(@as(i64, 2), second);

    // Delete the newest chat. SQLite hands out MAX(id) + 1, which is its id.
    var out: [256]u8 = undefined;
    var session_buf: [128]u8 = undefined;
    _ = try store.chatDelete("{\"id\":2}", &out, &session_buf, false);
    const third = try saveChatEvents(&store, "Third", two_turn_chat);
    try std.testing.expectEqual(@as(i64, 3), third);

    // The old id opens nothing, not the chat that came after it.
    var window_out: [256]u8 = undefined;
    var window = std.Io.Writer.fixed(&window_out);
    try std.testing.expectError(error.NotFound, store.chatWindow(second, null, &window));

    // Deleting every chat does not start the ids over either.
    _ = try store.deleteConversations(&out);
    try std.testing.expectEqual(@as(i64, 4), try saveChatEvents(&store, "Fourth", two_turn_chat));
}

test "an insert that names a chat id moves the counter up and never down" {
    var store = try testEmptyStore();
    defer store.deinit();
    // A row put in by name, the way a restore or a test would.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (40, 'Named', '');" },
    }) == .ok);
    try std.testing.expectEqual(@as(i64, 41), try saveChatEvents(&store, "After named", two_turn_chat));

    // A lower id does not pull the counter back.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (7, 'Lower', '');" },
    }) == .ok);
    var out: [256]u8 = undefined;
    var session_buf: [128]u8 = undefined;
    _ = try store.chatDelete("{\"id\":41}", &out, &session_buf, false);
    _ = try store.chatDelete("{\"id\":40}", &out, &session_buf, false);
    try std.testing.expectEqual(@as(i64, 42), try saveChatEvents(&store, "Next", two_turn_chat));
}

test "migration 21 starts the chat id counter at the highest id" {
    var store = try upgradedStoreFrom(20, &.{
        "INSERT INTO chat_conversation (id, title, events) VALUES (1, 'One', '');",
        "INSERT INTO chat_conversation (id, title, events) VALUES (2, 'Two', '');",
        "INSERT INTO chat_conversation (id, title, events) VALUES (5, 'Five', '');",
    });
    defer store.deinit();
    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT last_id AS n FROM chat_id_counter;"));
    try std.testing.expectEqual(@as(i64, 6), try saveChatEvents(&store, "Six", two_turn_chat));

    var empty = try upgradedStoreFrom(20, &.{});
    defer empty.deinit();
    try std.testing.expectEqual(@as(i64, 0), try empty.countDataRows("SELECT last_id AS n FROM chat_id_counter;"));
    try std.testing.expectEqual(@as(i64, 1), try saveChatEvents(&empty, "One", two_turn_chat));
}

test "migration 22 drops the sender column" {
    // Migration 27 clears the index rows, so only the table's shape is left to check.
    var store = try upgradedStoreFrom(21, &.{
        "INSERT INTO chat_conversation (id, title, events) VALUES (1, 'One', '');",
        "INSERT INTO chat_embedding (conversation_id, chunk_index, chunk_text, embedding, model, role) VALUES (1, 0, 'hello', x'03', 'test-model', 'user');",
    });
    defer store.deinit();
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM sqlite_master WHERE name = 'chat_embedding' AND sql LIKE '%role%';"));
}

test "migration 23 starts the entry id counter at the highest id" {
    var store = try upgradedStoreFrom(22, &.{
        "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (1, '2026-09-01', 'One', 'One.', 1);",
        "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (2, '2026-09-02', 'Two', 'Two.', 1);",
        "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (5, '2026-09-05', 'Five', 'Five.', 1);",
    });
    defer store.deinit();
    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT last_id AS n FROM entry_id_counter;"));
    try std.testing.expectEqual(@as(i64, 6), try saveJournalBody(&store, "Six", "Six."));

    var empty = try upgradedStoreFrom(22, &.{});
    defer empty.deinit();
    try std.testing.expectEqual(@as(i64, 0), try empty.countDataRows("SELECT last_id AS n FROM entry_id_counter;"));
    try std.testing.expectEqual(@as(i64, 1), try saveJournalBody(&empty, "One", "One."));
}

/// Searching for `match` finds message 0 (User) and message 2 (Sage) of a
/// chat made by `indexSenderChat`, and says who sent each.
fn expectSearchNamesSenders(store: *Store) !void {
    const match = [_]f32{ 1, 0, 0 };
    var out: [4096]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.searchChats(.{ .vector = &match, .limit = 5 }, &writer);
    const json = writer.buffered();
    try std.testing.expect(std.mem.indexOf(u8, json, "\"message\":0,\"role\":\"user\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"message\":2,\"role\":\"assistant\"") != null);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, json, "\"role\":"));
}

/// Saves and indexes `two_turn_chat` so that only its first User message and
/// first Sage message match `[1, 0, 0]`.
fn indexSenderChat(store: *Store) !void {
    const id = try saveChatEvents(store, "Sleep", two_turn_chat);
    const match = [_]f32{ 1, 0, 0 };
    const unrelated = [_]f32{ 0, 1, 0 };
    try indexChatWith(store, id, &match);
    try setChatVector(store, id, 3, &unrelated);
    try setChatVector(store, id, 4, &unrelated);
}

test "the chat index stores nothing that says who sent a message" {
    var store = try testStore();
    defer store.deinit();
    try indexSenderChat(&store);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM sqlite_master WHERE name = 'chat_embedding' AND sql LIKE '%role%';"));
    // Search still says who sent each hit, from the chat's own events.
    try expectSearchNamesSenders(&store);
}

test "search names the sender of each hit with encryption on, off, and on again" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    try indexSenderChat(&rig.store);
    try expectSearchNamesSenders(&rig.store);
    try rig.store.setRowsEncrypted(false);
    try expectSearchNamesSenders(&rig.store);
    try rig.store.setRowsEncrypted(true);
    try expectSearchNamesSenders(&rig.store);
}

test "chatMessagesToIndex returns new User and Sage messages until the index catches up" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ids\":[1,2,3],\"chatIds\":[1],\"summaryIds\":[],\"moreEntries\":false,\"moreSummaries\":false}", try store.listPendingEmbeddings("{}", &output));
    try std.testing.expect(try store.chatIndexDue(id));

    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 4), batch.messages.len);
    try std.testing.expect(batch.last);
    try std.testing.expectEqual(@as(i64, 0), batch.messages[0].seq);
    try std.testing.expectEqual(@as(i64, 2), batch.messages[1].seq);
    try std.testing.expectEqualStrings("Moving is a lot to carry.", batch.messages[3].text);

    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&store, id, &vec);
    try std.testing.expect(!(try store.chatIndexDue(id)));
    try std.testing.expectEqualStrings("{\"ids\":[1,2,3],\"chatIds\":[],\"summaryIds\":[],\"moreEntries\":false,\"moreSummaries\":false}", try store.listPendingEmbeddings("{}", &output));
    try std.testing.expectEqual(@as(i64, 4), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));

    // strftime fractional seconds are milliseconds; wait so the save is later.
    std.Io.sleep(std.testing.io, .fromMilliseconds(20), .awake) catch {};
    _ = try saveChatEventsAt(&store, id, "Sleep", 5,
        \\[{"type":"message.received","data":{"message":"I found a flat."}}]
    );
    try std.testing.expect(try store.chatIndexDue(id));
    var next = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer next.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 1), next.messages.len);
    try std.testing.expectEqual(@as(i64, 5), next.messages[0].seq);
}

test "chatMessagesToIndex stops at max and cuts long messages" {
    var store = try testStore();
    defer store.deinit();
    const long = "word " ** 2000;
    const id = try saveChatEvents(&store, "Long", "[{\"type\":\"message.received\",\"data\":{\"message\":\"" ++ long ++ "\"}}," ++
        "{\"type\":\"message.completed\",\"data\":{\"message\":\"Short reply.\"}}]");
    var first = try store.chatMessagesToIndex(id, 1);
    defer first.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 1), first.messages.len);
    try std.testing.expect(!first.last);
    try std.testing.expect(first.messages[0].text.len <= ollama.max_message_bytes);

    const vec = [_]f32{ 1, 0, 0 };
    const vectors = [_][]const f32{&vec};
    try std.testing.expect(try store.addChatMessageEmbeddings(id, first, &vectors, "nomic-embed-text:v1.5"));
    // The batch was not the last one, so the chat is still due.
    try std.testing.expect(try store.chatIndexDue(id));
    var rest = try store.chatMessagesToIndex(id, 1);
    defer rest.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 1), rest.messages.len);
    try std.testing.expectEqualStrings("Short reply.", rest.messages[0].text);
}

test "a batch read before a later save is dropped" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);

    std.Io.sleep(std.testing.io, .fromMilliseconds(20), .awake) catch {};
    _ = try saveChatEventsAt(&store, id, "Sleep", 4,
        \\[{"type":"message.completed","data":{"message":"A rewritten reply."}}]
    );
    const vec = [_]f32{ 1, 0, 0 };
    const vectors = [_][]const f32{ &vec, &vec, &vec, &vec };
    try std.testing.expect(!(try store.addChatMessageEmbeddings(id, batch, &vectors, "nomic-embed-text:v1.5")));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try std.testing.expect(try store.chatIndexDue(id));
}

test "a chat rewrite drops index rows from baseSeq" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&store, id, &vec);
    try std.testing.expectEqual(@as(i64, 4), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));

    _ = try saveChatEventsAt(&store, id, "Sleep", 3,
        \\[{"type":"message.received","data":{"message":"Mostly the new job."}}]
    );
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 1), batch.messages.len);
    try std.testing.expectEqualStrings("Mostly the new job.", batch.messages[0].text);
}

test "a chat with nothing new records that its index caught up" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Tools",
        \\[{"type":"actions.requested","data":{"actions":[]}}]
    );
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 0), batch.messages.len);
    try std.testing.expect(try store.addChatMessageEmbeddings(id, batch, &.{}, ""));
    try std.testing.expect(!(try store.chatIndexDue(id)));
}

/// The same kind of chat as `two_turn_chat`, in eve 1.0's event format.
/// Reasoning, a turn that took in no text, and a file part are not messages.
const v27_chat =
    \\[{"type":"session.started","data":{},"meta":{"at":"2026-10-22T21:36:06.909Z","position":{"index":0,"line":0}}},
    \\{"type":"delivery.consumed","data":{"deliveryId":"d0","turnId":"turn_0","parts":[{"kind":"text","text":"I keep waking at 4am."}]},"meta":{"at":"2026-10-22T21:36:06.912Z","position":{"index":0,"line":1}}},
    \\{"type":"content.completed","data":{"kind":"reasoning","partId":"p0","phase":"narration","value":"Thinking it over."},"meta":{"at":"1970-01-01T00:00:00.000Z","position":{"index":0,"line":2}}},
    \\{"type":"content.completed","data":{"kind":"text","partId":"p1","phase":"narration","value":"Let me look."},"meta":{"position":{"index":0,"line":3}}},
    \\{"type":"content.completed","data":{"kind":"text","partId":"p2","phase":"reply","value":"That sounds tiring."},"meta":{"at":"2026-10-22T21:36:07.100Z","position":{"index":0,"line":4}}},
    \\{"type":"delivery.consumed","data":{"deliveryId":"d1","turnId":"turn_0","parts":[]},"meta":{"at":"2026-10-22T21:36:07.200Z","position":{"index":0,"line":5}}},
    \\{"type":"delivery.consumed","data":{"deliveryId":"d2","turnId":"turn_1","parts":[{"kind":"file","mediaType":"image/png"},{"kind":"text","text":"Mostly the move to Lisbon."}]},"meta":{"at":"2026-10-23T08:00:00.000Z","position":{"index":0,"line":6}}}]
;

/// Sends `events` as a conversion of chat `id`, in chunks, the way Chat does.
fn convertChatEventsVia(store: *Store, id: i64, events: []const u8) !void {
    var offset: usize = 0;
    while (true) {
        const chunk = utf8Chunk(events, offset, chunk_bytes);
        const done = offset + chunk.len >= events.len;
        var payload_buf: [20000]u8 = undefined;
        var writer = std.Io.Writer.fixed(&payload_buf);
        try writer.print("{{\"id\":{d},\"convert\":true,\"baseSeq\":0,\"offset\":{d},\"chunk\":", .{ id, offset });
        try writeJsonString(&writer, chunk);
        try writer.writeAll(",\"done\":");
        try writer.writeAll(if (done) "true" else "false");
        try writer.writeByte('}');
        var out: [256]u8 = undefined;
        _ = try store.chatSave(writer.buffered(), &out);
        if (done) return;
        offset += chunk.len;
    }
}

test "eve 1.0 events read as User and Sage messages" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", v27_chat);
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 4), batch.messages.len);
    try std.testing.expectEqual(@as(i64, 1), batch.messages[0].seq);
    try std.testing.expectEqualStrings("I keep waking at 4am.", batch.messages[0].text);
    try std.testing.expectEqualStrings("Let me look.", batch.messages[1].text);
    try std.testing.expectEqualStrings("That sounds tiring.", batch.messages[2].text);
    try std.testing.expectEqual(@as(i64, 6), batch.messages[3].seq);
    try std.testing.expectEqualStrings("Mostly the move to Lisbon.", batch.messages[3].text);
}

test "a conversion rewrites a chat's events and keeps its place and times" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE chat_conversation SET event_format = 26, updated_at = '2026-10-23T09:00:00.000Z';" },
    }) == .ok);
    var list_out: [1024]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try store.chatList(&list_out), "\"unconverted\":[1]") != null);
    // A batch read before the conversion names the old event numbers.
    var stale = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer stale.deinit(store.allocator);
    try std.testing.expectEqual(@as(usize, 4), stale.messages.len);
    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&store, id, &vec);
    try std.testing.expectEqual(@as(i64, 4), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));

    try convertChatEventsVia(&store, id, v27_chat);

    try std.testing.expectEqual(@as(i64, 7), try store.countDataRows("SELECT count(*) AS n FROM chat_event;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE event_format = 27 AND updated_at = '2026-10-23T09:00:00.000Z';"));
    // Each row keeps the time eve recorded. The epoch and a missing time are none.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_event WHERE seq = 1 AND saved_at = '2026-10-22T21:36:06.912Z';"));
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM chat_event WHERE saved_at IS NULL AND seq IN (2, 3);"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try std.testing.expect(try store.chatIndexDue(id));
    try std.testing.expect(std.mem.indexOf(u8, try store.chatList(&list_out), "\"unconverted\":[]") != null);

    const vectors = [_][]const f32{ &vec, &vec, &vec, &vec };
    try std.testing.expect(!(try store.addChatMessageEmbeddings(id, stale, &vectors, "nomic-embed-text:v1.5")));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try indexChatWith(&store, id, &vec);
    try std.testing.expectEqual(@as(i64, 4), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));

    var get_out: [16384]u8 = undefined;
    const loaded = try store.chatGet("{\"id\":1}", &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"eventFormat\":27") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"title\":\"Sleep\"") != null);
}

test "a conversion refuses a new chat, a partial rewrite, and a missing chat" {
    var store = try testStore();
    defer store.deinit();
    var out: [256]u8 = undefined;
    try std.testing.expectError(error.InvalidSaveChunk, store.chatSave("{\"id\":null,\"convert\":true,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[]\",\"done\":true}", &out));
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    _ = id;
    try std.testing.expectError(error.InvalidSaveChunk, store.chatSave("{\"id\":1,\"convert\":true,\"baseSeq\":2,\"offset\":0,\"chunk\":\"[]\",\"done\":true}", &out));
    try std.testing.expectError(error.NotFound, store.chatSave("{\"id\":9,\"convert\":true,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[]\",\"done\":true}", &out));
    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT count(*) AS n FROM chat_event;"));
}

test "search, get_chat, and Dream read eve 1.0 events" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", v27_chat);

    var search_out: [8192]u8 = undefined;
    const user_json = try store.chatSearch("{\"query\":\"4am\"}", &search_out);
    try std.testing.expect(std.mem.indexOf(u8, user_json, "\"role\":\"user\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, user_json, "\"seq\":1") != null);
    var reply_out: [8192]u8 = undefined;
    const reply_json = try store.chatSearch("{\"query\":\"tiring\"}", &reply_out);
    try std.testing.expect(std.mem.indexOf(u8, reply_json, "\"role\":\"assistant\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply_json, "\"seq\":4") != null);
    // Reasoning is not something Sage said.
    var thought_out: [8192]u8 = undefined;
    const thought_json = try store.chatSearch("{\"query\":\"Thinking it over\"}", &thought_out);
    try std.testing.expect(std.mem.indexOf(u8, thought_json, "\"seq\":2") == null);

    var window_out: [4096]u8 = undefined;
    var window = std.Io.Writer.fixed(&window_out);
    try store.chatWindow(id, 4, &window);
    const around = window.buffered();
    try std.testing.expect(std.mem.indexOf(u8, around, "{\"message\":1,\"role\":\"user\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, around, "\"text\":\"That sounds tiring.\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, around, "\"text\":\"Mostly the move to Lisbon.\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, around, "Thinking it over") == null);
    var reasoning_out: [256]u8 = undefined;
    var reasoning = std.Io.Writer.fixed(&reasoning_out);
    try std.testing.expectError(error.MessageNotFound, store.chatWindow(id, 2, &reasoning));

    const loaded = try store.loadConversationText(id);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "User: I keep waking at 4am.") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "Sage: That sounds tiring.") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "User: Mostly the move to Lisbon.") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded.text, "Thinking it over") == null);
    // Memory extraction reads the eve 1.0 User messages and none of Sage's.
    try std.testing.expectEqualStrings("User: I keep waking at 4am.\n\nUser: Mostly the move to Lisbon.", loaded.user_text);
}

test "converting one chat keeps another chat's index batch" {
    var store = try testStore();
    defer store.deinit();
    const converting = try saveChatEvents(&store, "Old", two_turn_chat);
    const other = try saveChatEvents(&store, "Other", two_turn_chat);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE chat_conversation SET event_format = 26 WHERE id = 1;" },
    }) == .ok);
    var batch = try store.chatMessagesToIndex(other, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    try convertChatEventsVia(&store, converting, v27_chat);
    const vec = [_]f32{ 1, 0, 0 };
    const vectors = [_][]const f32{ &vec, &vec, &vec, &vec };
    try std.testing.expect(try store.addChatMessageEmbeddings(other, batch, &vectors, "nomic-embed-text:v1.5"));
    try std.testing.expectEqual(@as(i64, 4), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding WHERE conversation_id = 2;"));
}

test "a deleted chat's eve session waits in chat_session_end, and wipes clear it" {
    var store = try testStore();
    defer store.deinit();
    var out: [512]u8 = undefined;
    _ = try store.chatSave("{\"id\":null,\"title\":\"Gone\",\"eveSessionId\":\"wrun_01AAAAAAAAAAAAAAAAAAAAAAAA\",\"streamIndex\":4,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":32768,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[]\",\"done\":true}", &out);
    _ = try store.chatSave("{\"id\":null,\"title\":\"Kept\",\"eveSessionId\":\"wrun_01BBBBBBBBBBBBBBBBBBBBBBBB\",\"streamIndex\":4,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":32768,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[]\",\"done\":true}", &out);
    _ = try saveChatEvents(&store, "No session", two_turn_chat);
    var session_buf: [64]u8 = undefined;
    _ = try store.chatDelete("{\"id\":1}", &out, &session_buf, true);
    // A chat with no session has nothing to end.
    _ = try store.chatDelete("{\"id\":3}", &out, &session_buf, true);

    const ids = try store.sessionsToEnd(std.testing.allocator, 16);
    defer {
        for (ids) |item| std.testing.allocator.free(item);
        std.testing.allocator.free(ids);
    }
    try std.testing.expectEqual(@as(usize, 1), ids.len);
    try std.testing.expectEqualStrings("wrun_01AAAAAAAAAAAAAAAAAAAAAAAA", ids[0]);
    try store.sessionEnded(ids[0]);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_session_end;"));

    _ = try store.chatDelete("{\"id\":2}", &out, &session_buf, true);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_session_end;"));
    _ = try store.deleteConversations(&out);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_session_end;"));
}

test "a conversion refuses a chat that is already converted" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", v27_chat);
    try std.testing.expectError(error.ChatConverted, convertChatEventsVia(&store, id, "[{\"type\":\"session.started\",\"data\":{},\"meta\":{\"position\":{\"index\":0,\"line\":0}}}]"));
    try std.testing.expectEqual(@as(i64, 7), try store.countDataRows("SELECT count(*) AS n FROM chat_event;"));
}

/// A JSON array of `count` events, each `fmt` with its index.
fn numberedEvents(allocator: std.mem.Allocator, count: usize, comptime fmt: []const u8) ![]u8 {
    var list: std.ArrayList(u8) = .empty;
    errdefer list.deinit(allocator);
    try list.append(allocator, '[');
    for (0..count) |i| {
        if (i > 0) try list.append(allocator, ',');
        const one = try std.fmt.allocPrint(allocator, fmt, .{i});
        defer allocator.free(one);
        try list.appendSlice(allocator, one);
    }
    try list.append(allocator, ']');
    return list.toOwnedSlice(allocator);
}

test "a conversion that fails partway keeps the chat's saved events" {
    var store = try testStore();
    defer store.deinit();
    const a = std.testing.allocator;
    // More events than one write holds, so the conversion takes several.
    const legacy = try numberedEvents(a, 120, "{{\"type\":\"message.received\",\"data\":{{\"message\":\"old {d}\"}}}}");
    defer a.free(legacy);
    const converted = try numberedEvents(a, 120, "{{\"type\":\"delivery.consumed\",\"data\":{{\"parts\":[{{\"kind\":\"text\",\"text\":\"new {0d}\"}}]}},\"meta\":{{\"at\":\"2026-10-22T21:36:06.912Z\",\"position\":{{\"index\":0,\"line\":{0d}}}}}}}");
    defer a.free(converted);
    const id = try saveChatEvents(&store, "Long", legacy);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE chat_conversation SET event_format = 26;" },
        // Stands in for a full disk or an I/O error after the first write.
        .{ .sql = "CREATE TRIGGER fail_stage BEFORE INSERT ON chat_event_convert WHEN NEW.seq = 100 BEGIN SELECT RAISE(ABORT, 'disk full'); END;" },
    }) == .ok);

    var list_out: [1024]u8 = undefined;
    const unchanged = struct {
        fn check(s: *Store, out: []u8) !void {
            try std.testing.expectEqual(@as(i64, 120), try s.countDataRows("SELECT count(*) AS n FROM chat_event;"));
            try std.testing.expectEqual(@as(i64, 0), try s.countDataRows("SELECT count(*) AS n FROM chat_event_convert;"));
            try std.testing.expect(std.mem.indexOf(u8, try s.chatList(out), "\"unconverted\":[1]") != null);
            var batch = try s.chatMessagesToIndex(1, chat_index_batch_messages);
            defer batch.deinit(s.allocator);
            try std.testing.expectEqualStrings("old 0", batch.messages[0].text);
        }
    }.check;

    try std.testing.expectError(error.SqliteWriteFailed, convertChatEventsVia(&store, id, converted));
    try unchanged(&store, &list_out);

    // The last write, which swaps the rows in, fails as one.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "DROP TRIGGER fail_stage;" },
        .{ .sql = "CREATE TRIGGER fail_swap BEFORE INSERT ON chat_event WHEN NEW.seq = 100 BEGIN SELECT RAISE(ABORT, 'disk full'); END;" },
    }) == .ok);
    try std.testing.expectError(error.SqliteWriteFailed, convertChatEventsVia(&store, id, converted));
    try unchanged(&store, &list_out);

    try std.testing.expect(store.db.exec(&.{.{ .sql = "DROP TRIGGER fail_swap;" }}) == .ok);
    try convertChatEventsVia(&store, id, converted);
    try std.testing.expectEqual(@as(i64, 120), try store.countDataRows("SELECT count(*) AS n FROM chat_event WHERE saved_at = '2026-10-22T21:36:06.912Z';"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_event_convert;"));
    try std.testing.expect(std.mem.indexOf(u8, try store.chatList(&list_out), "\"unconverted\":[]") != null);
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    try std.testing.expectEqualStrings("new 0", batch.messages[0].text);
}

test "launch clears rows a stopped conversion left" {
    var store = try testStore();
    defer store.deinit();
    _ = try saveChatEvents(&store, "Sleep", two_turn_chat);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_event_convert (conversation_id, seq, event) VALUES (1, 0, '{}');" },
    }) == .ok);
    try store.clearStagedConversions();
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_event_convert;"));
    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT count(*) AS n FROM chat_event;"));
}

test "migration 24 forgets eve sessions and marks chats with events for conversion" {
    var store = try upgradedStoreFrom(23, &.{
        "INSERT INTO chat_conversation (id, title, events, eve_session_id, stream_index, created_at, updated_at) VALUES (1, 'Old', '', 'sess-1', 12, '2026-03-01T10:00:00.000Z', '2026-03-02T10:00:00.000Z');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{}');",
        "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (2, 'Empty', '', '2026-10-27T10:00:00.000Z', '2026-10-27T10:00:00.000Z');",
    });
    defer store.deinit();
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE id = 1 AND event_format = 26 AND eve_session_id IS NULL AND stream_index = 0 AND updated_at = '2026-03-02T10:00:00.000Z';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE id = 2 AND event_format = 27;"));
}

test "searchChats ranks messages, keeps two per chat, and leaves out the excluded chat" {
    var store = try testStore();
    defer store.deinit();
    const sleep = try saveChatEvents(&store, "Sleep", two_turn_chat);
    const other = try saveChatEvents(&store, "Other", two_turn_chat);
    const match = [_]f32{ 1, 0, 0 };
    const near = [_]f32{ 0.8, 0.6, 0 };
    const unrelated = [_]f32{ 0, 1, 0 };
    try indexChatWith(&store, sleep, &match);
    try setChatVector(&store, sleep, 3, &near);
    try setChatVector(&store, sleep, 4, &unrelated);
    try indexChatWith(&store, other, &near);
    const short = [_]f32{ 1, 0 };
    try setChatVector(&store, other, 4, &short);

    var out: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.searchChats(.{ .vector = &match, .limit = 5 }, &writer);
    const json = writer.buffered();
    // Sleep has three matches but shows two, then Other fills the rest.
    try std.testing.expect(std.mem.startsWith(u8, json, "{\"hits\":[{\"chatId\":1,\"title\":\"Sleep\",\"message\":0,\"role\":\"user\""));
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, json, "\"chatId\":1,"));
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, json, "\"chatId\":2,"));
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"I keep waking at 4am.\"") != null);
    try std.testing.expect(std.mem.endsWith(u8, json, "\"matched\":6,\"belowCutoff\":1,\"unreadable\":1,\"unindexed\":0}"));

    var excluded_out: [8192]u8 = undefined;
    var excluded = std.Io.Writer.fixed(&excluded_out);
    try store.searchChats(.{ .vector = &match, .exclude = sleep, .limit = 5 }, &excluded);
    try std.testing.expect(std.mem.indexOf(u8, excluded.buffered(), "\"chatId\":1,") == null);
    try std.testing.expect(std.mem.indexOf(u8, excluded.buffered(), "\"chatId\":2,") != null);
}

test "searchChats reads each message's saved_at and falls back to the chat's span" {
    var store = try testStore();
    defer store.deinit();
    const recent = try saveChatEvents(&store, "Recent", two_turn_chat);
    const older = try saveChatEvents(&store, "Older", two_turn_chat);
    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&store, recent, &vec);
    try indexChatWith(&store, older, &vec);
    try setSavedAt(&store, recent, "2026-10-20T09:00:00.000Z");
    // Events from before saved_at existed use the chat's created_at and updated_at.
    try setSavedAt(&store, older, null);
    const span = store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET created_at = '2026-03-01T10:00:00.000Z', updated_at = '2026-03-02T10:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older }},
    }});
    try std.testing.expect(span == .ok);

    const october = InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-26T07:00:00.000Z").?;
    var out: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.searchChats(.{ .vector = &vec, .range = october, .limit = 10 }, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "\"savedAt\":\"2026-10-20T09:00:00.000Z\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "\"chatId\":2,") == null);

    const march = InstantRange.parse("2026-03-02T08:00:00.000Z", "2026-03-03T08:00:00.000Z").?;
    var march_out: [8192]u8 = undefined;
    var march_writer = std.Io.Writer.fixed(&march_out);
    try store.searchChats(.{ .vector = &vec, .range = march, .limit = 10 }, &march_writer);
    try std.testing.expect(std.mem.indexOf(u8, march_writer.buffered(), "\"chatId\":1,") == null);
    try std.testing.expect(std.mem.indexOf(u8, march_writer.buffered(), "\"chatId\":2,\"title\":\"Older\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, march_writer.buffered(), "\"savedAt\":null") != null);
}

/// Opens a store at version 19, runs `setup` SQL on it, then applies the
/// migrations after it, the way an install that already ran migration 19 is
/// upgraded.
fn upgradedStore(setup: []const []const u8) !Store {
    return upgradedStoreFrom(19, setup);
}

/// Like `upgradedStore`, for an install at any version.
fn upgradedStoreFrom(version: usize, setup: []const []const u8) !Store {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, migrations[0..version]);
    var db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    errdefer db.deinit();
    for (setup) |sql| {
        try std.testing.expectEqual(native_sdk.relational_store.Outcome.ok, db.exec(&.{.{ .sql = sql }}));
    }
    const upgraded = db.applyMigrations(&migrations);
    try std.testing.expectEqual(native_sdk.relational_store.OpenOutcome.ok, upgraded.outcome);
    return Store.init(std.testing.allocator, db);
}

test "migration 20 bounds the events saved before saved_at existed and indexes saved_at" {
    var store = try upgradedStore(&.{
        // Chat 1 has only old events. Chat 2 has old events and a save since.
        // Chat 3 has none that are old. Chat 4 has no events.
        "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (1, 'Old', '', '2026-03-01T10:00:00.000Z', '2026-03-02T10:00:00.000Z');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{}');",
        "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (2, 'Continued', '', '2026-03-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (2, 0, '{}');",
        "INSERT INTO chat_event (conversation_id, seq, event, saved_at) VALUES (2, 1, '{}', '2026-10-26T09:00:00.000Z');",
        "INSERT INTO chat_event (conversation_id, seq, event, saved_at) VALUES (2, 2, '{}', '2026-11-01T10:00:00.000Z');",
        "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (3, 'New', '', '2026-10-27T10:00:00.000Z', '2026-10-27T10:00:00.000Z');",
        "INSERT INTO chat_event (conversation_id, seq, event, saved_at) VALUES (3, 0, '{}', '2026-10-27T10:00:00.000Z');",
        "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (4, 'Empty', '', '2026-10-27T10:00:00.000Z', '2026-10-27T10:00:00.000Z');",
    });
    defer store.deinit();

    // The chat's own updated_at while nothing has moved it, and the first
    // later save when something has.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE id = 1 AND unstamped_until = '2026-03-02T10:00:00.000Z';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE id = 2 AND unstamped_until = '2026-10-26T09:00:00.000Z';"));
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation WHERE unstamped_until IS NULL;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'chat_event_saved_at';"));
}

test "a chat picked up after the upgrade keeps its old messages out of the months between" {
    // Started 2026-03-01 and last used 2026-03-02, before saved_at existed.
    var store = try upgradedStore(&.{
        "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (1, 'Old chat', '', '2026-03-01T10:00:00.000Z', '2026-03-02T10:00:00.000Z');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{\"type\":\"message.received\",\"data\":{\"message\":\"I keep waking at 4am.\"}}');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 1, '{\"type\":\"message.completed\",\"data\":{\"message\":\"That sounds tiring.\"}}');",
    });
    defer store.deinit();
    // The chat goes on 2026-10-26, which moves its updated_at.
    _ = try saveChatEventsAt(&store, 1, "Old chat", 2,
        \\[{"type":"message.received","data":{"message":"Mostly the move to Lisbon."}}]
    );
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-10-26T09:00:00.000Z' WHERE seq >= 2;" },
        .{ .sql = "UPDATE chat_conversation SET updated_at = '2026-10-26T09:00:00.000Z';" },
    }) == .ok);
    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&store, 1, &vec);

    const june = InstantRange.parse("2026-06-01T07:00:00.000Z", "2026-06-08T07:00:00.000Z").?;
    var june_out: [8192]u8 = undefined;
    var june_search = std.Io.Writer.fixed(&june_out);
    try store.searchChats(.{ .vector = &vec, .range = june, .limit = 10 }, &june_search);
    try std.testing.expectEqualStrings("{\"hits\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"unindexed\":0}", june_search.buffered());
    var june_list_out: [8192]u8 = undefined;
    var june_list = std.Io.Writer.fixed(&june_list_out);
    try store.listChatsInRange(june, 0, 10, &june_list);
    try std.testing.expectEqualStrings("{\"chats\":[],\"total\":0}", june_list.buffered());

    // Its old messages still turn up in the days they were said.
    const march = InstantRange.parse("2026-03-01T00:00:00.000Z", "2026-03-03T00:00:00.000Z").?;
    var march_out: [8192]u8 = undefined;
    var march_search = std.Io.Writer.fixed(&march_out);
    try store.searchChats(.{ .vector = &vec, .range = march, .limit = 10 }, &march_search);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, march_search.buffered(), "\"savedAt\":null"));
    try std.testing.expect(std.mem.indexOf(u8, march_search.buffered(), "Mostly the move") == null);
    var march_list_out: [8192]u8 = undefined;
    var march_list = std.Io.Writer.fixed(&march_list_out);
    try store.listChatsInRange(march, 0, 10, &march_list);
    try std.testing.expect(std.mem.indexOf(u8, march_list.buffered(), "\"firstAt\":\"2026-03-01T10:00:00.000Z\",\"lastAt\":\"2026-03-02T10:00:00.000Z\"") != null);

    // A week around the new message finds only the new message.
    const october = InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-26T20:00:00.000Z").?;
    var october_out: [8192]u8 = undefined;
    var october_search = std.Io.Writer.fixed(&october_out);
    try store.searchChats(.{ .vector = &vec, .range = october, .limit = 10 }, &october_search);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, october_search.buffered(), "\"message\":"));
    try std.testing.expect(std.mem.indexOf(u8, october_search.buffered(), "\"savedAt\":\"2026-10-26T09:00:00.000Z\"") != null);
    var october_list_out: [8192]u8 = undefined;
    var october_list = std.Io.Writer.fixed(&october_list_out);
    try store.listChatsInRange(october, 0, 10, &october_list);
    try std.testing.expect(std.mem.indexOf(u8, october_list.buffered(), "\"firstAt\":\"2026-10-26T09:00:00.000Z\",\"lastAt\":\"2026-10-26T09:00:00.000Z\"") != null);

    // A range that holds both spans lists the chat from its start to its end.
    const year = InstantRange.parse("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z").?;
    var year_out: [8192]u8 = undefined;
    var year_list = std.Io.Writer.fixed(&year_out);
    try store.listChatsInRange(year, 0, 10, &year_list);
    try std.testing.expect(std.mem.indexOf(u8, year_list.buffered(), "\"firstAt\":\"2026-03-01T10:00:00.000Z\",\"lastAt\":\"2026-10-26T09:00:00.000Z\"") != null);
}

test "searchChats counts chats whose index is behind" {
    var store = try testStore();
    defer store.deinit();
    _ = try saveChatEvents(&store, "Sleep", two_turn_chat);
    const vec = [_]f32{ 1, 0, 0 };
    var out: [1024]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.searchChats(.{ .vector = &vec, .limit = 5 }, &writer);
    try std.testing.expectEqualStrings("{\"hits\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"unindexed\":1}", writer.buffered());
}

test "listChatsInRange lists active chats oldest first with a summary or the first User message" {
    var store = try testStore();
    defer store.deinit();
    const first = try saveChatEvents(&store, "Sleep", two_turn_chat);
    const second = try saveChatEvents(&store, "Lisbon", two_turn_chat);
    const outside = try saveChatEvents(&store, "Outside", two_turn_chat);
    try setSavedAt(&store, first, "2026-10-21T09:00:00.000Z");
    try setSavedAt(&store, second, "2026-10-20T09:00:00.000Z");
    try setSavedAt(&store, outside, "2026-09-01T09:00:00.000Z");
    const vec = [_]f32{ 1, 0, 0 };
    try store.replaceChatSummary(second, "They talked about the move.", &vec, "qwen3:8b", "nomic-embed-text:v1.5");

    const week = InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-26T07:00:00.000Z").?;
    var out: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.listChatsInRange(week, 0, 10, &writer);
    try std.testing.expectEqualStrings(
        "{\"chats\":[" ++
            "{\"chatId\":2,\"title\":\"Lisbon\",\"firstAt\":\"2026-10-20T09:00:00.000Z\",\"lastAt\":\"2026-10-20T09:00:00.000Z\",\"summarized\":true,\"snippet\":\"They talked about the move.\"}," ++
            "{\"chatId\":1,\"title\":\"Sleep\",\"firstAt\":\"2026-10-21T09:00:00.000Z\",\"lastAt\":\"2026-10-21T09:00:00.000Z\",\"summarized\":false,\"snippet\":\"I keep waking at 4am.\"}" ++
            "],\"total\":2}",
        writer.buffered(),
    );

    var excluded_out: [8192]u8 = undefined;
    var excluded = std.Io.Writer.fixed(&excluded_out);
    try store.listChatsInRange(week, second, 10, &excluded);
    try std.testing.expect(std.mem.indexOf(u8, excluded.buffered(), "\"chatId\":2,") == null);
    try std.testing.expect(std.mem.endsWith(u8, excluded.buffered(), "\"total\":1}"));
}

test "chatWindow reads two messages on each side, the last five, or NotFound" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep",
        \\[{"type":"message.received","data":{"message":"one"}},
        \\{"type":"message.completed","data":{"message":"two"}},
        \\{"type":"message.received","data":{"message":"three"}},
        \\{"type":"actions.requested","data":{"actions":[]}},
        \\{"type":"message.completed","data":{"message":"four"}},
        \\{"type":"message.received","data":{"message":"five"}},
        \\{"type":"message.completed","data":{"message":"six"}},
        \\{"type":"message.received","data":{"message":"seven"}}]
    );

    var out: [4096]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.chatWindow(id, 4, &writer);
    const around = writer.buffered();
    try std.testing.expect(std.mem.startsWith(u8, around, "{\"chatId\":1,\"title\":\"Sleep\",\"createdAt\":"));
    try std.testing.expect(std.mem.indexOf(u8, around, "\"summary\":null,\"messages\":[{\"message\":1,\"role\":\"assistant\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, around, "\"text\":\"one\"") == null);
    try std.testing.expect(std.mem.indexOf(u8, around, "\"text\":\"six\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, around, "\"text\":\"seven\"") == null);
    try std.testing.expect(std.mem.endsWith(u8, around, "],\"before\":1,\"after\":1}"));

    var tail_out: [4096]u8 = undefined;
    var tail = std.Io.Writer.fixed(&tail_out);
    try store.chatWindow(id, null, &tail);
    try std.testing.expect(std.mem.indexOf(u8, tail.buffered(), "\"text\":\"two\"") == null);
    try std.testing.expect(std.mem.indexOf(u8, tail.buffered(), "\"text\":\"three\"") != null);
    try std.testing.expect(std.mem.endsWith(u8, tail.buffered(), "],\"before\":2,\"after\":0}"));

    var missing_out: [256]u8 = undefined;
    var missing = std.Io.Writer.fixed(&missing_out);
    // Seq 3 is an action, not a message. The chat itself is there.
    try std.testing.expectError(error.MessageNotFound, store.chatWindow(id, 3, &missing));
    try std.testing.expectError(error.NotFound, store.chatWindow(99, null, &missing));
    try std.testing.expectError(error.NotFound, store.chatWindow(99, 0, &missing));
}

/// Fifteen events as Chat saves them: a message now and then among the turn,
/// step, reasoning, and action events around it. The messages are seqs
/// 0, 3, 4, 8, 10, 11, and 14.
const busy_chat =
    \\[{"type":"message.received","data":{"message":"m0"}},
    \\{"type":"turn.started","data":{"turnId":"t0"}},
    \\{"type":"step.started","data":{"stepIndex":0}},
    \\{"type":"message.received","data":{"message":"m3"}},
    \\{"type":"message.completed","data":{"message":"m4"}},
    \\{"type":"reasoning.appended","data":{"delta":"hm"}},
    \\{"type":"actions.requested","data":{"actions":[]}},
    \\{"type":"action.result","data":{"status":"ok"}},
    \\{"type":"message.completed","data":{"message":"m8"}},
    \\{"type":"step.completed","data":{"stepIndex":0}},
    \\{"type":"message.received","data":{"message":"m10"}},
    \\{"type":"message.completed","data":{"message":"m11"}},
    \\{"type":"turn.completed","data":{"turnId":"t0"}},
    \\{"type":"session.waiting","data":{}},
    \\{"type":"message.received","data":{"message":"m14"}}]
;

fn chatWindowJson(store: *Store, id: i64, seq: ?i64, out: []u8) ![]const u8 {
    var writer = std.Io.Writer.fixed(out);
    try store.chatWindow(id, seq, &writer);
    return writer.buffered();
}

test "chatWindow counts messages, not events, and gives the same answer however much is indexed" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Busy", busy_chat);

    // No index yet: every event is read.
    var none_out: [4096]u8 = undefined;
    const none = try chatWindowJson(&store, id, 8, &none_out);
    try std.testing.expect(std.mem.indexOf(u8, none, "\"messages\":[{\"message\":3,") != null);
    try std.testing.expect(std.mem.indexOf(u8, none, "\"text\":\"m0\"") == null);
    try std.testing.expect(std.mem.indexOf(u8, none, "\"text\":\"m14\"") == null);
    try std.testing.expect(std.mem.endsWith(u8, none, "],\"before\":1,\"after\":1}"));

    // The first three messages are indexed, and the rest are read.
    var first = try store.chatMessagesToIndex(id, 3);
    defer first.deinit(store.allocator);
    const vec = [_]f32{ 1, 0, 0 };
    const vectors = [_][]const f32{ &vec, &vec, &vec };
    try std.testing.expect(try store.addChatMessageEmbeddings(id, first, &vectors, "nomic-embed-text:v1.5"));
    var partial_out: [4096]u8 = undefined;
    try std.testing.expectEqualStrings(none, try chatWindowJson(&store, id, 8, &partial_out));

    // All are indexed.
    try indexChatWith(&store, id, &vec);
    var full_out: [4096]u8 = undefined;
    try std.testing.expectEqualStrings(none, try chatWindowJson(&store, id, 8, &full_out));

    // The last messages, and a number that is an event but not a message.
    var tail_out: [4096]u8 = undefined;
    const tail = try chatWindowJson(&store, id, null, &tail_out);
    try std.testing.expect(std.mem.indexOf(u8, tail, "\"messages\":[{\"message\":4,") != null);
    try std.testing.expect(std.mem.endsWith(u8, tail, "],\"before\":2,\"after\":0}"));
    var missing_out: [256]u8 = undefined;
    var missing = std.Io.Writer.fixed(&missing_out);
    for ([_]i64{ 1, 2, 5, 7, 9, 12, 13, 15, 99 }) |seq| {
        try std.testing.expectError(error.MessageNotFound, store.chatWindow(id, seq, &missing));
    }
}

test "chatWindow decrypts only the window's events once the index is current" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const id = try saveChatEvents(&rig.store, "Busy", busy_chat);
    var plain_out: [4096]u8 = undefined;
    const plain = try chatWindowJson(&rig.store, id, 8, &plain_out);
    try std.testing.expect(std.mem.endsWith(u8, plain, "],\"before\":1,\"after\":1}"));

    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&rig.store, id, &vec);
    // Seq 1 is neither in the window nor a message. Garbage there fails any
    // read of it, so reading around seq 8 shows it is never read.
    try std.testing.expect(rig.store.db.exec(&.{.{
        .sql = "UPDATE chat_event SET event = 'sage:v1:AAAA' WHERE conversation_id = 1 AND seq = 1;",
    }}) == .ok);
    var indexed_out: [4096]u8 = undefined;
    try std.testing.expectEqualStrings(plain, try chatWindowJson(&rig.store, id, 8, &indexed_out));

    // With no index, the same chat has to read every event.
    try std.testing.expect(rig.store.db.exec(&.{.{ .sql = "DELETE FROM chat_embedding;" }}) == .ok);
    var scan_out: [4096]u8 = undefined;
    var scan = std.Io.Writer.fixed(&scan_out);
    try std.testing.expect(std.meta.isError(rig.store.chatWindow(id, 8, &scan)));
}

test "embeddings.pending lists a bounded number of due chats and still lists entries" {
    var store = try testStore();
    defer store.deinit();
    // More chats than the store returns in one result.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8200) INSERT INTO chat_conversation (id, title, events) SELECT i, 'Chat', '' FROM n;" },
        .{ .sql = "INSERT INTO chat_event (conversation_id, seq, event) SELECT id, 0, '{}' FROM chat_conversation;" },
    }) == .ok);

    var output: [64 * 1024]u8 = undefined;
    const json = try store.listPendingEmbeddings("{}", &output);
    try std.testing.expect(std.mem.startsWith(u8, json, "{\"ids\":[1,2,3],\"chatIds\":[1,2,3,4,"));
    const chat_start = std.mem.indexOf(u8, json, "\"chatIds\":[").? + "\"chatIds\":[".len;
    const chat_ids = json[chat_start..std.mem.indexOf(u8, json, "],\"summaryIds\"").?];
    try std.testing.expectEqual(pending_chat_limit, std.mem.count(u8, chat_ids, ",") + 1);
    // The ones left over are still due.
    try std.testing.expect(try store.chatIndexDue(8200));
}

test "chatWindow cuts a long message and says so" {
    var store = try testStore();
    defer store.deinit();
    const long = "word " ** 1000;
    const id = try saveChatEvents(&store, "Long", "[{\"type\":\"message.received\",\"data\":{\"message\":\"" ++ long ++ "\"}}]");
    var out: [8192]u8 = undefined;
    var writer = std.Io.Writer.fixed(&out);
    try store.chatWindow(id, 0, &writer);
    try std.testing.expect(std.mem.indexOf(u8, writer.buffered(), "\"cut\":true") != null);
    try std.testing.expect(writer.buffered().len < 4600);
}

test "InstantRange takes ISO instants in order and nothing else" {
    try std.testing.expect(InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-26T07:00:00.000Z") != null);
    try std.testing.expect(InstantRange.parse("2026-10-26T07:00:00.000Z", "2026-10-19T07:00:00.000Z") == null);
    try std.testing.expect(InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-19T07:00:00.000Z") == null);
    try std.testing.expect(InstantRange.parse("2026-10-19", "2026-10-26") == null);
    try std.testing.expect(InstantRange.parse("2026-02-30T07:00:00.000Z", "2026-10-26T07:00:00.000Z") == null);
    try std.testing.expect(InstantRange.parse("2026-10-19T24:00:00.000Z", "2026-10-26T07:00:00.000Z") == null);
    try std.testing.expect(InstantRange.parse("2026-10-19T07:00:00.000+", "2026-10-26T07:00:00.000Z") == null);
    switch (jsonInstantRange("{\"query\":\"x\"}")) {
        .absent => {},
        else => return error.TestUnexpectedResult,
    }
    switch (jsonInstantRange("{\"from\":\"2026-10-19T07:00:00.000Z\"}")) {
        .invalid => {},
        else => return error.TestUnexpectedResult,
    }
}

test "deleteEmbeddings clears the chat index so it rebuilds" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    const vec = [_]f32{ 1, 0, 0 };
    try indexChatWith(&store, id, &vec);
    var output: [256]u8 = undefined;
    _ = try store.deleteEmbeddings(&output);
    try std.testing.expect(try store.chatIndexDue(id));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_index_state;"));
}

test "deleteAllData wipes dreamed memory tables" {
    var store = try testStore();
    defer store.deinit();
    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{.{ .kind = "profile", .subject = "user", .fact = "Keeps a journal", .embedding = null }};
    const events = [_]NewEvent{.{ .event = "Walked", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, "nomic-embed-text:v1.5");

    var wipe_out: [256]u8 = undefined;
    _ = try store.deleteAllData(&wipe_out);

    var profile_out: [256]u8 = undefined;
    var writer = std.Io.Writer.fixed(&profile_out);
    try store.listProfile(200, &writer);
    try std.testing.expectEqualStrings("{\"facts\":[]}", writer.buffered());
    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    try std.testing.expectEqual(@as(usize, 0), pending.len);
}

test "splitJsonArrayElements reads objects and strings" {
    const items = try splitJsonArrayElements(std.testing.allocator, "[{\"type\":\"a\"}, \"x\", 2]");
    defer std.testing.allocator.free(items);
    try std.testing.expectEqual(@as(usize, 3), items.len);
    try std.testing.expectEqualStrings("{\"type\":\"a\"}", items[0]);
    try std.testing.expectEqualStrings("\"x\"", items[1]);
    try std.testing.expectEqualStrings("2", items[2]);
}

test "chat save get list and delete round-trip" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    const saved = try store.chatSave(
        "{\"id\":null,\"title\":\"What did I write?\",\"eveSessionId\":\"sess-1\",\"streamIndex\":3,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":16384,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[{\\\"type\\\":\\\"x\\\"}]\",\"done\":true}",
        &output,
    );
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"id\":1") != null);

    var list_out: [8192]u8 = undefined;
    const listed = try store.chatList(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, listed, "What did I write?") != null);
    try std.testing.expect(std.mem.indexOf(u8, listed, "\"id\":1") != null);

    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet("{\"id\":1,\"offset\":0}", &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "What did I write?") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "sess-1") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"streamIndex\":3") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"model\":\"llama3.2\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"thinking\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"contextLength\":16384") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "[{\"type\":\"x\"}]") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"done\":true") != null);

    var delete_out: [256]u8 = undefined;
    var session_buf: [64]u8 = undefined;
    const deleted = try store.chatDelete("{\"id\":1}", &delete_out, &session_buf, false);
    try std.testing.expectEqualStrings("{\"ok\":true,\"eveSessionId\":\"sess-1\"}", deleted.json);
    try std.testing.expectEqualStrings("sess-1", deleted.session_id.?);
    var empty_out: [256]u8 = undefined;
    const empty = try store.chatList(&empty_out);
    try std.testing.expectEqualStrings("{\"conversations\":[],\"unconverted\":[]}", empty);
}

test "encrypted chat save stores ciphertext" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const id = try saveChatEvents(&rig.store, "Private chat", "[{\"type\":\"x\"}]");

    var rows = ChatRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.store.db.query(
        "SELECT id, title, events FROM chat_conversation WHERE id = ?1;",
        &.{.{ .integer = id }},
        &rows,
        ChatRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(rows.rows.items[0].title));
    try std.testing.expect(std.mem.indexOf(u8, rows.rows.items[0].title, "Private chat") == null);
    try std.testing.expectEqualStrings("", rows.rows.items[0].events);

    var event_rows = ChatEventRows.init(std.testing.allocator);
    defer event_rows.deinit();
    const event_outcome = rig.store.db.query(
        "SELECT seq, event FROM chat_event WHERE conversation_id = ?1;",
        &.{.{ .integer = id }},
        &event_rows,
        ChatEventRows.collect,
    );
    try std.testing.expect(event_outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), event_rows.rows.items.len);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(event_rows.rows.items[0].event));
    try std.testing.expect(std.mem.indexOf(u8, event_rows.rows.items[0].event, "type") == null);

    var get_out: [8192]u8 = undefined;
    const loaded = try rig.store.chatGet("{\"id\":1,\"offset\":0}", &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Private chat") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "[{\"type\":\"x\"}]") != null);
}

fn largeChatEvents(allocator: std.mem.Allocator, size: usize) ![]u8 {
    const payload_len: usize = 8000;
    var list: std.ArrayList(u8) = .empty;
    errdefer list.deinit(allocator);
    try list.append(allocator, '[');
    var first = true;
    while (list.items.len < size) {
        if (!first) try list.append(allocator, ',');
        first = false;
        try list.append(allocator, '"');
        var i: usize = 0;
        while (i < payload_len) : (i += 1) {
            try list.append(allocator, 'x');
        }
        try list.append(allocator, '"');
    }
    try list.append(allocator, ']');
    return list.toOwnedSlice(allocator);
}

fn saveChatEvents(store: *Store, title: []const u8, events: []const u8) !i64 {
    return saveChatEventsAt(store, null, title, 0, events);
}

fn saveChatEventsAt(store: *Store, id: ?i64, title: []const u8, base_seq: i64, events: []const u8) !i64 {
    var offset: usize = 0;
    var saved_id = id;
    while (true) {
        const chunk = utf8Chunk(events, offset, chunk_bytes);
        const done = offset + chunk.len >= events.len;
        var payload_buf: [20000]u8 = undefined;
        var writer = std.Io.Writer.fixed(&payload_buf);
        try writer.writeAll("{\"id\":");
        if (saved_id) |value| try writer.print("{d}", .{value}) else try writer.writeAll("null");
        try writer.writeAll(",\"title\":");
        try writeJsonString(&writer, title);
        try writer.writeAll(",\"eveSessionId\":null,\"streamIndex\":0,\"baseSeq\":");
        try writer.print("{d}", .{base_seq});
        try writer.writeAll(",\"offset\":");
        try writer.print("{d}", .{offset});
        try writer.writeAll(",\"chunk\":");
        try writeJsonString(&writer, chunk);
        try writer.writeAll(",\"done\":");
        try writer.writeAll(if (done) "true" else "false");
        try writer.writeByte('}');

        var out: [256]u8 = undefined;
        const saved = try store.chatSave(writer.buffered(), &out);
        if (responseId(saved)) |value| saved_id = value;
        if (done) return saved_id orelse error.TestUnexpectedResult;
        offset += chunk.len;
    }
}

fn responseId(saved: []const u8) ?i64 {
    if (jsonIsNull(saved, "id")) return null;
    return jsonI64(saved, "id");
}

fn chatTitleLockedValue(store: *Store, id: i64) !i64 {
    var rows = ChatRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = store.db.query(
        "SELECT id, title_locked FROM chat_conversation WHERE id = ?1;",
        &.{.{ .integer = id }},
        &rows,
        ChatRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    return rows.rows.items[0].title_locked;
}

fn loadChatEvents(store: *Store, id: i64) ![]u8 {
    var events: std.ArrayList(u8) = .empty;
    errdefer events.deinit(std.testing.allocator);
    try events.append(std.testing.allocator, '[');
    var offset: i64 = 0;
    var first = true;
    while (true) {
        var payload_buf: [80]u8 = undefined;
        const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":{d},\"offset\":{d}}}", .{ id, offset });
        var get_out: [1024 * 1024]u8 = undefined;
        const loaded = try store.chatGet(payload, &get_out);
        const raw = jsonRaw(loaded, "events") orelse return error.TestUnexpectedResult;
        if (raw.len < 2 or raw[0] != '[' or raw[raw.len - 1] != ']') return error.TestUnexpectedResult;
        const inner = std.mem.trim(u8, raw[1 .. raw.len - 1], " \n\r\t");
        if (inner.len > 0) {
            if (!first) try events.append(std.testing.allocator, ',');
            try events.appendSlice(std.testing.allocator, inner);
            first = false;
        }
        offset = jsonI64(loaded, "nextSeq") orelse return error.TestUnexpectedResult;
        if (jsonBool(loaded, "done") orelse return error.TestUnexpectedResult) break;
    }
    try events.append(std.testing.allocator, ']');
    return events.toOwnedSlice(std.testing.allocator);
}

test "chat get loads events larger than a query page" {
    var store = try testStore();
    defer store.deinit();

    const events = try largeChatEvents(std.testing.allocator, 300 * 1024);
    defer std.testing.allocator.free(events);
    const id = try saveChatEvents(&store, "Long tool chat", events);
    const loaded = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(events, loaded);
}

test "encrypted chat get loads events larger than a query page" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const events = try largeChatEvents(std.testing.allocator, 300 * 1024);
    defer std.testing.allocator.free(events);
    const id = try saveChatEvents(&rig.store, "Long tool chat", events);
    const loaded = try loadChatEvents(&rig.store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(events, loaded);
}

test "encrypted chat get pages a multi-megabyte transcript" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    // Real conversations with tool output pass the 1 MiB bridge response
    // cap, so paged reads by event range are the only way across.
    const events = try largeChatEvents(std.testing.allocator, 1536 * 1024);
    defer std.testing.allocator.free(events);
    const id = try saveChatEvents(&rig.store, "Long tool chat", events);
    const loaded = try loadChatEvents(&rig.store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(events, loaded);
}

test "chat get serves fresh events after a save" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Chat", "[\"old\"]");
    const first = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(first);
    try std.testing.expectEqualStrings("[\"old\"]", first);

    _ = try saveChatEventsAt(&store, id, "Chat", 0, "[\"new\"]");

    const second = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(second);
    try std.testing.expectEqualStrings("[\"new\"]", second);
}

test "chat delete removes the conversation" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Chat", "[\"gone\"]");
    const first = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(first);
    try std.testing.expectEqualStrings("[\"gone\"]", first);

    var payload_buf: [64]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":{d}}}", .{id});
    var out: [128]u8 = undefined;
    var session_buf: [64]u8 = undefined;
    const deleted = try store.chatDelete(payload, &out, &session_buf, false);
    try std.testing.expectEqualStrings("{\"ok\":true,\"eveSessionId\":null}", deleted.json);
    try std.testing.expect(deleted.session_id == null);

    var get_out: [1024]u8 = undefined;
    try std.testing.expectError(error.NotFound, store.chatGet(payload, &get_out));

    const missing = try store.chatDelete("{\"id\":999}", &out, &session_buf, false);
    try std.testing.expectEqualStrings("{\"ok\":true,\"eveSessionId\":null}", missing.json);
    try std.testing.expect(missing.session_id == null);
}

test "chat delete removes dreamed memories from that conversation" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Chat", "[\"gone\"]");
    const vec = [_]f32{ 1, 0, 0 };
    const facts = [_]NewFact{.{ .kind = "fact", .subject = "Maya", .fact = "Asked about the creek", .embedding = &vec }};
    const events = [_]NewEvent{.{ .event = "Talked it through", .occurred_at = "2026-08-28", .embedding = &vec }};
    _ = try store.commitDreamMemory(.conversation, id, &facts, &events, "nomic-embed-text:v1.5");
    _ = try store.saveMemory(.{
        .kind = .fact,
        .subject = "Sam",
        .fact = "Brought soup",
        .embedding = &vec,
        .model_name = "nomic-embed-text:v1.5",
    });
    try std.testing.expectEqual(@as(i64, 1), try countSourceFacts(&store, "conversation", id));
    try std.testing.expectEqual(@as(i64, 1), try countSourceEvents(&store, "conversation", id));

    var payload_buf: [64]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":{d}}}", .{id});
    var out: [128]u8 = undefined;
    var session_buf: [64]u8 = undefined;
    _ = try store.chatDelete(payload, &out, &session_buf, false);

    try std.testing.expectEqual(@as(i64, 0), try countSourceFacts(&store, "conversation", id));
    try std.testing.expectEqual(@as(i64, 0), try countSourceEvents(&store, "conversation", id));
    try std.testing.expectEqual(@as(i64, 0), try countSourceDreamState(&store, "conversation", id));
    var list_out: [4096]u8 = undefined;
    const json = try store.listMemories(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, json, "Brought soup") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Asked about the creek") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Talked it through") == null);
}

test "chatSessionIds lists stored run ids" {
    var store = try testStore();
    defer store.deinit();

    const empty = try store.chatSessionIds(std.testing.allocator);
    defer if (empty.len > 0) std.testing.allocator.free(empty);
    try std.testing.expectEqual(@as(usize, 0), empty.len);

    var output: [8192]u8 = undefined;
    _ = try store.chatSave(
        "{\"id\":null,\"title\":\"Kept\",\"eveSessionId\":\"wrun_01AAAAAAAAAAAAAAAAAAAAAAAA\",\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":32768,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[{\\\"type\\\":\\\"x\\\"}]\",\"done\":true}",
        &output,
    );
    _ = try saveChatEvents(&store, "No session", "[\"y\"]");

    const ids = try store.chatSessionIds(std.testing.allocator);
    defer {
        for (ids) |id| std.testing.allocator.free(id);
        std.testing.allocator.free(ids);
    }
    try std.testing.expectEqual(@as(usize, 1), ids.len);
    try std.testing.expectEqualStrings("wrun_01AAAAAAAAAAAAAAAAAAAAAAAA", ids[0]);
}

test "chatDelete session id removes that run's workflow files" {
    const eve_sidecar = @import("eve_sidecar.zig");
    var store = try testStore();
    defer store.deinit();
    const session = "wrun_01AAAAAAAAAAAAAAAAAAAAAAAA";

    var output: [8192]u8 = undefined;
    const saved = try store.chatSave(
        "{\"id\":null,\"title\":\"Gone\",\"eveSessionId\":\"wrun_01AAAAAAAAAAAAAAAAAAAAAAAA\",\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":32768,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[{\\\"type\\\":\\\"x\\\"}]\",\"done\":true}",
        &output,
    );
    const id = responseId(saved) orelse return error.TestUnexpectedResult;

    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var data_dir_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &data_dir_buf);
    const data_dir = std.fs.path.dirname(data_dir_buf[0..keep_len]) orelse return error.InvalidPath;
    var root_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const root = try std.fmt.bufPrint(&root_buf, "{s}/eve/.eve/.workflow-data", .{data_dir});

    var run_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const run_path = try std.fmt.bufPrint(&run_buf, "{s}/runs/{s}.json", .{ root, session });
    if (std.fs.path.dirname(run_path)) |dir_path| {
        try std.Io.Dir.cwd().createDirPath(io, dir_path);
    }
    var run_file = try std.Io.Dir.createFileAbsolute(io, run_path, .{});
    try run_file.writeStreamingAll(io, "{\"runId\":\"x\"}");
    run_file.close(io);

    var attr_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const attr_path = try std.fmt.bufPrint(&attr_buf, "{s}/.locks/attributes/{s}-attr.created", .{ root, session });
    if (std.fs.path.dirname(attr_path)) |dir_path| {
        try std.Io.Dir.cwd().createDirPath(io, dir_path);
    }
    var attr_file = try std.Io.Dir.createFileAbsolute(io, attr_path, .{});
    try attr_file.writeStreamingAll(io, "");
    attr_file.close(io);

    var payload_buf: [64]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":{d}}}", .{id});
    var delete_out: [128]u8 = undefined;
    var session_buf: [64]u8 = undefined;
    const deleted = try store.chatDelete(payload, &delete_out, &session_buf, false);
    try std.testing.expectEqualStrings(session, deleted.session_id.?);

    eve_sidecar.deleteSessionData(io, data_dir, deleted.session_id.?);

    try std.testing.expect(!testAbsExists(io, run_path));
    try std.testing.expect(!testAbsExists(io, attr_path));
}

fn testAbsExists(io: std.Io, path: []const u8) bool {
    std.Io.Dir.accessAbsolute(io, path, .{}) catch return false;
    return true;
}

test "chat save updates model and thinking without moving the list" {
    var store = try testStore();
    defer store.deinit();

    const older_id = try saveChatEvents(&store, "Older", "[\"a\"]");
    _ = try saveChatEvents(&store, "Newer", "[\"b\"]");
    const stamp = store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older_id }},
    }});
    try std.testing.expect(stamp == .ok);

    var payload_buf: [320]u8 = undefined;
    const payload = try std.fmt.bufPrint(
        &payload_buf,
        "{{\"id\":{d},\"title\":\"Older\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"qwen3:8b\",\"thinking\":true,\"baseSeq\":1,\"offset\":0,\"chunk\":\"[]\",\"done\":true}}",
        .{older_id},
    );
    var output: [256]u8 = undefined;
    _ = try store.chatSave(payload, &output);

    var get_payload_buf: [64]u8 = undefined;
    const get_payload = try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{older_id});
    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet(get_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"model\":\"qwen3:8b\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"thinking\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "[\"a\"]") != null);

    var list_out: [8192]u8 = undefined;
    const listed = try store.chatList(&list_out);
    const newer = std.mem.indexOf(u8, listed, "Newer") orelse return error.TestUnexpectedResult;
    const older = std.mem.indexOf(u8, listed, "Older") orelse return error.TestUnexpectedResult;
    try std.testing.expect(newer < older);
}

test "chat savePrefs writes model and thinking without moving the list" {
    var store = try testStore();
    defer store.deinit();

    const older_id = try saveChatEvents(&store, "Older", "[\"a\"]");
    _ = try saveChatEvents(&store, "Newer", "[\"b\"]");
    const stamp = store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older_id }},
    }});
    try std.testing.expect(stamp == .ok);

    var payload_buf: [160]u8 = undefined;
    const payload = try std.fmt.bufPrint(
        &payload_buf,
        "{{\"id\":{d},\"model\":\"qwen3:8b\",\"thinking\":false}}",
        .{older_id},
    );
    var output: [64]u8 = undefined;
    const saved = try store.chatSavePrefs(payload, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", saved);

    var get_payload_buf: [64]u8 = undefined;
    const get_payload = try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{older_id});
    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet(get_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"model\":\"qwen3:8b\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"thinking\":false") != null);

    var list_out: [8192]u8 = undefined;
    const listed = try store.chatList(&list_out);
    const newer = std.mem.indexOf(u8, listed, "Newer") orelse return error.TestUnexpectedResult;
    const older = std.mem.indexOf(u8, listed, "Older") orelse return error.TestUnexpectedResult;
    try std.testing.expect(newer < older);
}

test "chat rename writes title without moving the list" {
    var store = try testStore();
    defer store.deinit();

    const older_id = try saveChatEvents(&store, "Older", "[\"a\"]");
    _ = try saveChatEvents(&store, "Newer", "[\"b\"]");
    const stamp = store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older_id }},
    }});
    try std.testing.expect(stamp == .ok);

    var payload_buf: [160]u8 = undefined;
    const payload = try std.fmt.bufPrint(
        &payload_buf,
        "{{\"id\":{d},\"title\":\"Renamed older\"}}",
        .{older_id},
    );
    var output: [64]u8 = undefined;
    const renamed = try store.chatRename(payload, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", renamed);

    var get_payload_buf: [64]u8 = undefined;
    const get_payload = try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{older_id});
    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet(get_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Renamed older") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"title\":\"Older\"") == null);

    var list_out: [8192]u8 = undefined;
    const listed = try store.chatList(&list_out);
    try std.testing.expect(std.mem.indexOf(u8, listed, "Renamed older") != null);
    const newer = std.mem.indexOf(u8, listed, "Newer") orelse return error.TestUnexpectedResult;
    const older = std.mem.indexOf(u8, listed, "Renamed older") orelse return error.TestUnexpectedResult;
    try std.testing.expect(newer < older);

    var missing_out: [64]u8 = undefined;
    try std.testing.expectError(error.NotFound, store.chatRename("{\"id\":99,\"title\":\"Gone\"}", &missing_out));
}

test "chat save keeps a renamed title" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Original", "[\"a\"]");
    var rename_buf: [160]u8 = undefined;
    const rename_payload = try std.fmt.bufPrint(
        &rename_buf,
        "{{\"id\":{d},\"title\":\"Renamed\"}}",
        .{id},
    );
    var rename_out: [64]u8 = undefined;
    _ = try store.chatRename(rename_payload, &rename_out);

    _ = try saveChatEventsAt(&store, id, "Original", 1, "[\"b\"]");

    var get_payload_buf: [64]u8 = undefined;
    const get_payload = try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{id});
    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet(get_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Renamed") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"title\":\"Original\"") == null);
    const events = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(events);
    try std.testing.expectEqualStrings("[\"a\",\"b\"]", events);
}

test "chat rename locks the title so Dream cannot overwrite it" {
    var store = try testStore();
    defer store.deinit();

    const older_id = try saveChatEvents(&store, "Older", "[\"a\"]");
    _ = try saveChatEvents(&store, "Newer", "[\"b\"]");
    const stamp = store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older_id }},
    }});
    try std.testing.expect(stamp == .ok);
    try std.testing.expectEqual(@as(i64, 0), try chatTitleLockedValue(&store, older_id));

    try store.applyDreamChatTitle(older_id, "Fog on the hill");
    try std.testing.expectEqual(@as(i64, 0), try chatTitleLockedValue(&store, older_id));

    var get_payload_buf: [64]u8 = undefined;
    var get_out: [8192]u8 = undefined;
    const dreamed = try store.chatGet(
        try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{older_id}),
        &get_out,
    );
    try std.testing.expect(std.mem.indexOf(u8, dreamed, "Fog on the hill") != null);

    var list_out: [8192]u8 = undefined;
    const listed = try store.chatList(&list_out);
    const newer = std.mem.indexOf(u8, listed, "Newer") orelse return error.TestUnexpectedResult;
    const older = std.mem.indexOf(u8, listed, "Fog on the hill") orelse return error.TestUnexpectedResult;
    try std.testing.expect(newer < older);

    var rename_buf: [160]u8 = undefined;
    var rename_out: [64]u8 = undefined;
    _ = try store.chatRename(
        try std.fmt.bufPrint(&rename_buf, "{{\"id\":{d},\"title\":\"Renamed older\"}}", .{older_id}),
        &rename_out,
    );
    try std.testing.expectEqual(@as(i64, 1), try chatTitleLockedValue(&store, older_id));

    try store.applyDreamChatTitle(older_id, "Should not stick");
    var locked_out: [8192]u8 = undefined;
    const locked = try store.chatGet(
        try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{older_id}),
        &locked_out,
    );
    try std.testing.expect(std.mem.indexOf(u8, locked, "Renamed older") != null);
    try std.testing.expect(std.mem.indexOf(u8, locked, "Should not stick") == null);
}

test "chat save of a missing conversation returns NotFound" {
    var store = try testStore();
    defer store.deinit();

    var out: [64]u8 = undefined;
    try std.testing.expectError(
        error.NotFound,
        store.chatSave(
            "{\"id\":99,\"title\":\"Gone\",\"eveSessionId\":null,\"streamIndex\":0,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[]\",\"done\":true}",
            &out,
        ),
    );
}

test "encrypted chat rename stores ciphertext" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const id = try saveChatEvents(&rig.store, "Private chat", "[{\"type\":\"x\"}]");
    var payload_buf: [160]u8 = undefined;
    const payload = try std.fmt.bufPrint(
        &payload_buf,
        "{{\"id\":{d},\"title\":\"Renamed private\"}}",
        .{id},
    );
    var output: [64]u8 = undefined;
    _ = try rig.store.chatRename(payload, &output);

    var rows = ChatRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.store.db.query(
        "SELECT id, title FROM chat_conversation WHERE id = ?1;",
        &.{.{ .integer = id }},
        &rows,
        ChatRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(rows.rows.items[0].title));
    try std.testing.expect(std.mem.indexOf(u8, rows.rows.items[0].title, "Renamed private") == null);
    try std.testing.expect(std.mem.indexOf(u8, rows.rows.items[0].title, "Private chat") == null);

    var get_payload_buf: [64]u8 = undefined;
    const get_payload = try std.fmt.bufPrint(&get_payload_buf, "{{\"id\":{d},\"offset\":0}}", .{id});
    var get_out: [8192]u8 = undefined;
    const loaded = try rig.store.chatGet(get_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "Renamed private") != null);
}

test "chat get reports empty model prefs for older rows" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Legacy", "[\"a\"]");
    var payload_buf: [80]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":{d},\"offset\":0}}", .{id});
    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet(payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"model\":\"\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"thinking\":null") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"contextLength\":null") != null);
}

test "chat save snapshots context length and later saves keep it" {
    var store = try testStore();
    defer store.deinit();

    var create_out: [256]u8 = undefined;
    const created = try store.chatSave(
        "{\"id\":null,\"title\":\"Frozen\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":true,\"contextLength\":32768,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[\\\"a\\\"]\",\"done\":true}",
        &create_out,
    );
    const id = jsonI64(created, "id") orelse return error.TestUnexpectedResult;

    var update_buf: [384]u8 = undefined;
    const update = try std.fmt.bufPrint(
        &update_buf,
        "{{\"id\":{d},\"title\":\"Frozen\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"qwen3:8b\",\"thinking\":false,\"contextLength\":65536,\"baseSeq\":1,\"offset\":0,\"chunk\":\"[]\",\"done\":true}}",
        .{id},
    );
    var update_out: [256]u8 = undefined;
    _ = try store.chatSave(update, &update_out);

    var get_buf: [64]u8 = undefined;
    const get_payload = try std.fmt.bufPrint(&get_buf, "{{\"id\":{d},\"offset\":0}}", .{id});
    var get_out: [8192]u8 = undefined;
    const loaded = try store.chatGet(get_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"contextLength\":32768") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"contextLength\":65536") == null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"model\":\"qwen3:8b\"") != null);
}

test "chat save fills a missing context length once and later saves keep it" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Legacy window", "[\"a\"]");
    var get_buf: [64]u8 = undefined;
    const missing_payload = try std.fmt.bufPrint(&get_buf, "{{\"id\":{d},\"offset\":0}}", .{id});
    var get_out: [8192]u8 = undefined;
    const missing = try store.chatGet(missing_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, missing, "\"contextLength\":null") != null);

    var fill_buf: [384]u8 = undefined;
    const fill = try std.fmt.bufPrint(
        &fill_buf,
        "{{\"id\":{d},\"title\":\"Legacy window\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"llama3.2\",\"thinking\":true,\"contextLength\":32768,\"baseSeq\":1,\"offset\":0,\"chunk\":\"[]\",\"done\":true}}",
        .{id},
    );
    var fill_out: [256]u8 = undefined;
    _ = try store.chatSave(fill, &fill_out);

    var change_buf: [384]u8 = undefined;
    const change = try std.fmt.bufPrint(
        &change_buf,
        "{{\"id\":{d},\"title\":\"Legacy window\",\"eveSessionId\":null,\"streamIndex\":0,\"model\":\"qwen3:8b\",\"thinking\":false,\"contextLength\":65536,\"baseSeq\":1,\"offset\":0,\"chunk\":\"[]\",\"done\":true}}",
        .{id},
    );
    var change_out: [256]u8 = undefined;
    _ = try store.chatSave(change, &change_out);

    const loaded = try store.chatGet(missing_payload, &get_out);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"contextLength\":32768") != null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"contextLength\":65536") == null);
    try std.testing.expect(std.mem.indexOf(u8, loaded, "\"model\":\"qwen3:8b\"") != null);
}

test "chat save without new events keeps list order" {
    var store = try testStore();
    defer store.deinit();

    const older_id = try saveChatEvents(&store, "Older", "[\"a\"]");
    _ = try saveChatEvents(&store, "Newer", "[\"b\"]");
    const stamp = store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older_id }},
    }});
    try std.testing.expect(stamp == .ok);

    var list_out: [8192]u8 = undefined;
    const before = try store.chatList(&list_out);
    const newer_before = std.mem.indexOf(u8, before, "Newer") orelse return error.TestUnexpectedResult;
    const older_before = std.mem.indexOf(u8, before, "Older") orelse return error.TestUnexpectedResult;
    try std.testing.expect(newer_before < older_before);

    _ = try saveChatEventsAt(&store, older_id, "Older", 1, "[]");
    const after = try store.chatList(&list_out);
    const newer_after = std.mem.indexOf(u8, after, "Newer") orelse return error.TestUnexpectedResult;
    const older_after = std.mem.indexOf(u8, after, "Older") orelse return error.TestUnexpectedResult;
    try std.testing.expect(newer_after < older_after);

    _ = try saveChatEventsAt(&store, older_id, "Older", 1, "[\"c\"]");
    const moved = try store.chatList(&list_out);
    const older_moved = std.mem.indexOf(u8, moved, "Older") orelse return error.TestUnexpectedResult;
    const newer_moved = std.mem.indexOf(u8, moved, "Newer") orelse return error.TestUnexpectedResult;
    try std.testing.expect(older_moved < newer_moved);
}

test "chat save rewrites the tail from baseSeq" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Chat", "[\"s1\",\"c1\"]");
    _ = try saveChatEventsAt(&store, id, "Chat", 1, "[\"s2\",\"c1\"]");
    const loaded = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings("[\"s1\",\"s2\",\"c1\"]", loaded);
}

test "chat save rejects a baseSeq past the end" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Chat", "[\"a\"]");
    var payload_buf: [256]u8 = undefined;
    const payload = try std.fmt.bufPrint(
        &payload_buf,
        "{{\"id\":{d},\"title\":\"Chat\",\"eveSessionId\":null,\"streamIndex\":0,\"baseSeq\":2,\"offset\":0,\"chunk\":\"[\\\"b\\\"]\",\"done\":true}}",
        .{id},
    );
    var out: [256]u8 = undefined;
    try std.testing.expectError(error.InvalidSaveChunk, store.chatSave(payload, &out));
}

test "chat save rejects an oversized event and stores nothing" {
    var store = try testStore();
    defer store.deinit();

    const oversized = try std.testing.allocator.alloc(u8, chat_event_max_plaintext_bytes + 1);
    defer std.testing.allocator.free(oversized);
    @memset(oversized, 'x');
    const events = try std.fmt.allocPrint(std.testing.allocator, "[\"{s}\"]", .{oversized});
    defer std.testing.allocator.free(events);

    try std.testing.expectError(error.ChatEventTooLarge, saveChatEvents(&store, "Big", events));

    var out: [256]u8 = undefined;
    const listed = try store.chatList(&out);
    try std.testing.expectEqualStrings("{\"conversations\":[],\"unconverted\":[]}", listed);
}

test "chat save rejects an oversized tail and keeps the stored events" {
    var store = try testStore();
    defer store.deinit();

    const id = try saveChatEvents(&store, "Chat", "[\"a\"]");
    const oversized = try std.testing.allocator.alloc(u8, chat_event_max_plaintext_bytes + 1);
    defer std.testing.allocator.free(oversized);
    @memset(oversized, 'x');
    const tail = try std.fmt.allocPrint(std.testing.allocator, "[\"{s}\"]", .{oversized});
    defer std.testing.allocator.free(tail);

    try std.testing.expectError(error.ChatEventTooLarge, saveChatEventsAt(&store, id, "Chat", 1, tail));

    const loaded = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings("[\"a\"]", loaded);
}

test "chat save and get an event at the size cap" {
    var store = try testStore();
    defer store.deinit();

    // The element text is the quotes plus the content, so content two bytes
    // under the cap lands exactly on it.
    const content = try std.testing.allocator.alloc(u8, chat_event_max_plaintext_bytes - 2);
    defer std.testing.allocator.free(content);
    @memset(content, 'x');
    const events = try std.fmt.allocPrint(std.testing.allocator, "[\"{s}\"]", .{content});
    defer std.testing.allocator.free(events);

    const id = try saveChatEvents(&store, "Max", events);
    const loaded = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(events, loaded);
}

test "chat event ciphertext cannot move to another seq" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const id = try saveChatEvents(&rig.store, "AAD", "[{\"n\":1},{\"n\":2}]");
    var event_rows = ChatEventRows.init(std.testing.allocator);
    defer event_rows.deinit();
    const selected = rig.store.db.query(
        "SELECT seq, event FROM chat_event WHERE conversation_id = ?1 AND seq = 0;",
        &.{.{ .integer = id }},
        &event_rows,
        ChatEventRows.collect,
    );
    try std.testing.expect(selected == .ok);
    try std.testing.expectEqual(@as(usize, 1), event_rows.rows.items.len);
    const copy = rig.store.db.exec(&.{.{
        .sql = "UPDATE chat_event SET event = ?1 WHERE conversation_id = ?2 AND seq = 1;",
        .params = &.{ .{ .text = event_rows.rows.items[0].event }, .{ .integer = id } },
    }});
    try std.testing.expect(copy == .ok);

    var get_out: [8192]u8 = undefined;
    const payload = try std.fmt.allocPrint(std.testing.allocator, "{{\"id\":{d},\"offset\":0}}", .{id});
    defer std.testing.allocator.free(payload);
    try std.testing.expectError(error.CorruptField, rig.store.chatGet(payload, &get_out));
}

test "chat save and get a transcript larger than 8 MiB" {
    var store = try testStore();
    defer store.deinit();

    const events = try largeChatEvents(std.testing.allocator, 9 * 1024 * 1024);
    defer std.testing.allocator.free(events);
    const id = try saveChatEvents(&store, "Huge tool chat", events);
    const loaded = try loadChatEvents(&store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(events, loaded);
}

test "setRowsEncrypted rewrites a large chat" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const events = try largeChatEvents(std.testing.allocator, 300 * 1024);
    defer std.testing.allocator.free(events);
    const id = try saveChatEvents(&rig.store, "Long tool chat", events);

    try rig.store.setRowsEncrypted(false);
    const after_off = try loadChatEvents(&rig.store, id);
    defer std.testing.allocator.free(after_off);
    try std.testing.expectEqualStrings(events, after_off);

    try rig.store.setRowsEncrypted(true);
    const after_on = try loadChatEvents(&rig.store, id);
    defer std.testing.allocator.free(after_on);
    try std.testing.expectEqualStrings(events, after_on);
}

fn largeJournalBody(allocator: std.mem.Allocator, size: usize) ![]u8 {
    const body = try allocator.alloc(u8, size);
    @memset(body, 'x');
    return body;
}

fn saveJournalBody(store: *Store, title: []const u8, body: []const u8) !i64 {
    var offset: usize = 0;
    while (true) {
        const chunk = utf8Chunk(body, offset, chunk_bytes);
        const done = offset + chunk.len >= body.len;
        var payload_buf: [20000]u8 = undefined;
        var writer = std.Io.Writer.fixed(&payload_buf);
        try writer.writeAll("{\"id\":null,\"title\":");
        try writeJsonString(&writer, title);
        try writer.writeAll(",\"date\":\"2026-09-07\",\"wordCount\":1,\"format\":\"markdown\",\"offset\":");
        try writer.print("{d}", .{offset});
        try writer.writeAll(",\"chunk\":");
        try writeJsonString(&writer, chunk);
        try writer.writeAll(",\"done\":");
        try writer.writeAll(if (done) "true" else "false");
        try writer.writeByte('}');

        var out: [256]u8 = undefined;
        const saved = try store.save(writer.buffered(), &out);
        if (done) return jsonI64(saved, "id") orelse error.TestUnexpectedResult;
        offset += chunk.len;
    }
}

fn loadJournalBody(store: *Store, id: i64) ![]u8 {
    var body: std.ArrayList(u8) = .empty;
    errdefer body.deinit(std.testing.allocator);
    var offset: usize = 0;
    while (true) {
        var payload_buf: [80]u8 = undefined;
        const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":{d},\"offset\":{d}}}", .{ id, offset });
        var get_out: [1024 * 1024]u8 = undefined;
        const loaded = try store.get(payload, &get_out);
        var string_buf: [256 * 1024]u8 = undefined;
        var used: usize = 0;
        const chunk = jsonString(loaded, "chunk", &string_buf, &used) orelse return error.TestUnexpectedResult;
        try body.appendSlice(std.testing.allocator, chunk);
        offset += chunk.len;
        if (jsonBool(loaded, "done") orelse return error.TestUnexpectedResult) break;
    }
    return body.toOwnedSlice(std.testing.allocator);
}

test "get loads a journal body larger than a query page" {
    var store = try testStore();
    defer store.deinit();

    const body = try largeJournalBody(std.testing.allocator, 300 * 1024);
    defer std.testing.allocator.free(body);
    const id = try saveJournalBody(&store, "Long entry", body);
    const loaded = try loadJournalBody(&store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(body, loaded);
}

test "encrypted get loads a journal body larger than a query page" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const body = try largeJournalBody(std.testing.allocator, 300 * 1024);
    defer std.testing.allocator.free(body);
    const id = try saveJournalBody(&rig.store, "Long entry", body);
    const loaded = try loadJournalBody(&rig.store, id);
    defer std.testing.allocator.free(loaded);
    try std.testing.expectEqualStrings(body, loaded);
}

test "setRowsEncrypted rewrites a large journal body" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();

    const body = try largeJournalBody(std.testing.allocator, 300 * 1024);
    defer std.testing.allocator.free(body);
    const id = try saveJournalBody(&rig.store, "Long entry", body);

    try rig.store.setRowsEncrypted(false);
    const after_off = try loadJournalBody(&rig.store, id);
    defer std.testing.allocator.free(after_off);
    try std.testing.expectEqualStrings(body, after_off);

    try rig.store.setRowsEncrypted(true);
    const after_on = try loadJournalBody(&rig.store, id);
    defer std.testing.allocator.free(after_on);
    try std.testing.expectEqualStrings(body, after_on);
}

// --- embedding prefixes, entry chunks, and entry search (Phase 1) ---

const unit_x = [_]f32{ 1, 0, 0 };
const unit_y = [_]f32{ 0, 1, 0 };
/// Scores 0.8 against `unit_x`.
const mostly_x = [_]f32{ 0.8, 0.6, 0 };
/// Scores 0.6 against `unit_x`.
const partly_x = [_]f32{ 0.6, 0.8, 0 };

fn searchEntriesJson(store: *Store, buffer: []u8, query: []const f32, range: ?DateRange, cutoffs: EntryCutoffs) ![]const u8 {
    var writer = std.Io.Writer.fixed(buffer);
    try store.searchEntriesWith(cutoffs, .{ .vector = query, .range = range, .limit = 5 }, &writer);
    return writer.buffered();
}

fn markSummaryOlderVersion(store: *Store, entry_id: i64) !void {
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "UPDATE entry_summary SET embed_version = 0 WHERE entry_id = ?1;",
        .params = &.{.{ .integer = entry_id }},
    }}) == .ok);
}

fn idsIn(json: []const u8, key: []const u8) usize {
    const start = std.mem.indexOf(u8, json, key) orelse return 0;
    const list = json[start + key.len ..];
    const end = std.mem.indexOfScalar(u8, list, ']') orelse return 0;
    if (end == 0) return 0;
    return std.mem.count(u8, list[0..end], ",") + 1;
}

test "migration 27 clears chunk and message vectors and leaves summaries to be embedded again" {
    var store = try upgradedStoreFrom(26, &.{
        "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (1, '2026-09-01', 'One', 'One.', 1);",
        "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (2, '2026-09-02', 'Two', 'Two.', 1);",
        "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (1, 0, 'One.', x'0000803f', 'nomic-embed-text:latest');",
        "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (2, 0, 'Two.', x'0000803f', 'nomic-embed-text:latest');",
        "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) VALUES (1, 'A summary.', x'0000803f', 'qwen3.5:9b', 'nomic-embed-text:latest');",
        "INSERT INTO chat_conversation (id, title, events) VALUES (1, 'Chat', '');",
        "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{}');",
        "INSERT INTO chat_embedding (conversation_id, chunk_index, chunk_text, embedding, model) VALUES (1, 0, 'hello', x'0000803f', 'nomic-embed-text:latest');",
        "INSERT INTO chat_index_state (conversation_id, indexed_at) VALUES (1, '2099-01-01T00:00:00.000Z');",
        "INSERT INTO chat_summary (conversation_id, summary, embedding, model, embed_model) VALUES (1, 'A chat.', x'0000803f', 'qwen3.5:9b', 'nomic-embed-text:latest');",
    });
    defer store.deinit();

    // The vectors made without task prefixes are gone.
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_embedding;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM chat_index_state;"));
    // The text is not, and neither is a summary or a chat's summary.
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM journal_entry;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_conversation;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM chat_summary;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_summary WHERE summary = 'A summary.' AND embed_version = 0;"));
    // chat_summary has no version, because its vectors are never searched.
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM sqlite_master WHERE name = 'chat_summary' AND sql LIKE '%embed_version%';"));

    // The next stale pass finds the work: every entry, the chat, and the summary.
    var output: [512]u8 = undefined;
    try std.testing.expectEqualStrings(
        "{\"ids\":[1,2],\"chatIds\":[1],\"summaryIds\":[1],\"moreEntries\":false,\"moreSummaries\":false}",
        try store.listPendingEmbeddings("{}", &output),
    );
}

test "a new summary is stamped with the current embedding version" {
    var store = try testStore();
    defer store.deinit();
    try store.replaceSummary(1, "Walked without headphones.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    var sql_buf: [128]u8 = undefined;
    const sql = try std.fmt.bufPrint(&sql_buf, "SELECT count(*) AS n FROM entry_summary WHERE entry_id = 1 AND embed_version = {d};", .{summary_embed_version});
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows(sql));
    var output: [512]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try store.listPendingEmbeddings("{}", &output), "\"summaryIds\":[]") != null);
}

test "embeddings.pending lists a summary from an older version and Dream does not summarize it again" {
    var store = try testStore();
    defer store.deinit();
    try store.replaceEmbeddings(2, &.{"Sage should keep every page on this machine."}, &.{&unit_x}, "nomic-embed-text:v1.5");
    try store.replaceSummary(2, "Building Sage on this machine.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    try markSummaryOlderVersion(&store, 2);
    try store.markDreamed(.entry, 2);

    var output: [512]u8 = undefined;
    const json = try store.listPendingEmbeddings("{}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"summaryIds\":[2]") != null);
    // The text is current, so neither a summary nor Dream is due for it.
    try std.testing.expect(!(try store.entrySummaryStale(2)));
    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    for (pending) |item| try std.testing.expect(!(item.source == .entry and item.id == 2));
    try std.testing.expectEqual(@as(usize, 2), pending.len);
}

test "embeddings.pending pages through entries and summaries without passing the store's row limit" {
    var store = try testEmptyStore();
    defer store.deinit();
    const total = pending_page_limit + 104;
    var sql_buf: [256]u8 = undefined;
    const insert_entries = try std.fmt.bufPrint(
        &sql_buf,
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {d}) INSERT INTO journal_entry (id, entry_date, title, body, word_count) SELECT i, '2026-09-01', 'Day', 'Text.', 1 FROM n;",
        .{total},
    );
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = insert_entries },
        .{ .sql = "INSERT INTO entry_summary (entry_id, summary, embedding, model, embed_model) SELECT id, 's', x'0000803f', 'm', 'e' FROM journal_entry;" },
    }) == .ok);

    var output: [128 * 1024]u8 = undefined;
    const first = try store.listPendingEmbeddings("{}", &output);
    try std.testing.expectEqual(pending_page_limit, idsIn(first, "\"ids\":["));
    try std.testing.expectEqual(pending_page_limit, idsIn(first, "\"summaryIds\":["));
    try std.testing.expect(std.mem.endsWith(u8, first, "\"moreEntries\":true,\"moreSummaries\":true}"));
    try std.testing.expect(std.mem.startsWith(u8, first, "{\"ids\":[1,2,3,"));

    // The next page starts after the last id of this one, and is the last.
    var payload_buf: [96]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"entryAfter\":{d},\"summaryAfter\":{d}}}", .{ pending_page_limit, pending_page_limit });
    const second = try store.listPendingEmbeddings(payload, &output);
    try std.testing.expectEqual(total - pending_page_limit, idsIn(second, "\"ids\":["));
    try std.testing.expectEqual(total - pending_page_limit, idsIn(second, "\"summaryIds\":["));
    try std.testing.expect(std.mem.startsWith(u8, second, "{\"ids\":[4097,4098,"));
    try std.testing.expect(std.mem.endsWith(u8, second, "\"moreEntries\":false,\"moreSummaries\":false}"));

    // A page that ends exactly at the limit does not claim another.
    const exact_payload = try std.fmt.bufPrint(&payload_buf, "{{\"entryAfter\":{d},\"summaryAfter\":{d}}}", .{ total - pending_page_limit, total - pending_page_limit });
    const exact = try store.listPendingEmbeddings(exact_payload, &output);
    try std.testing.expectEqual(pending_page_limit, idsIn(exact, "\"ids\":["));
    try std.testing.expect(std.mem.endsWith(u8, exact, "\"moreEntries\":false,\"moreSummaries\":false}"));
}

test "a summary's new vector is written only when the summary is the one that was read" {
    var store = try testStore();
    defer store.deinit();
    try store.replaceSummary(1, "First summary.", &unit_y, "qwen3:8b", "old-embed");
    try markSummaryOlderVersion(&store, 1);

    const stored = (try store.summaryToReembed(1)) orelse return error.TestUnexpectedResult;
    defer stored.deinit(store.allocator);
    try std.testing.expectEqualStrings("First summary.", stored.text);

    // Dream writes a newer summary while the old one is being embedded.
    std.Io.sleep(std.testing.io, .fromMilliseconds(20), .awake) catch {};
    try store.replaceSummary(1, "Second summary.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    const lost = try store.updateSummaryEmbedding(1, stored.summarized_at, &partly_x, "nomic-embed-text:v1.5");
    try std.testing.expect(!lost);

    // The newer summary keeps its own vector, and the old text's vector never landed.
    var output: [8192]u8 = undefined;
    const json = try searchEntriesJson(&store, &output, &unit_x, null, .{});
    try std.testing.expect(std.mem.indexOf(u8, json, "Second summary.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\":1.0000") != null);
    // It is current, so there is nothing left to embed again.
    try std.testing.expect((try store.summaryToReembed(1)) == null);
}

test "a summary read from an older version gets a new vector and its version, and nothing else changes" {
    var store = try testStore();
    defer store.deinit();
    try store.replaceSummary(1, "Walked without headphones.", &unit_y, "qwen3:8b", "old-embed");
    try markSummaryOlderVersion(&store, 1);

    const stored = (try store.summaryToReembed(1)) orelse return error.TestUnexpectedResult;
    defer stored.deinit(store.allocator);
    try std.testing.expect(try store.updateSummaryEmbedding(1, stored.summarized_at, &unit_x, "nomic-embed-text:latest"));

    var sql_buf: [256]u8 = undefined;
    const sql = try std.fmt.bufPrint(
        &sql_buf,
        "SELECT count(*) AS n FROM entry_summary WHERE entry_id = 1 AND summary = 'Walked without headphones.' AND model = 'qwen3:8b' AND embed_model = 'nomic-embed-text:latest' AND embed_version = {d} AND summarized_at = '{s}';",
        .{ summary_embed_version, stored.summarized_at },
    );
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows(sql));
    var output: [8192]u8 = undefined;
    const json = try searchEntriesJson(&store, &output, &unit_x, null, .{});
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\":1.0000") != null);

    // A missing summary is not the same as a current one.
    try std.testing.expectError(error.NotFound, store.summaryToReembed(3));
    try std.testing.expect(!(try store.updateSummaryEmbedding(3, "2026-01-01T00:00:00.000Z", &unit_x, "e")));
}

test "an encrypted summary is read, embedded again, and still found" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    try rig.store.replaceSummary(1, "A walk in the fog.", &unit_y, "qwen3:8b", "old-embed");
    try markSummaryOlderVersion(&rig.store, 1);

    const stored = (try rig.store.summaryToReembed(1)) orelse return error.TestUnexpectedResult;
    defer stored.deinit(rig.store.allocator);
    try std.testing.expectEqualStrings("A walk in the fog.", stored.text);
    try std.testing.expect(try rig.store.updateSummaryEmbedding(1, stored.summarized_at, &unit_x, "nomic-embed-text:latest"));

    var output: [8192]u8 = undefined;
    const json = try searchEntriesJson(&rig.store, &output, &unit_x, null, .{});
    try std.testing.expect(std.mem.indexOf(u8, json, "A walk in the fog.") != null);
}

test "searchEntries finds an entry that has no summary through its chunks" {
    var store = try testStore();
    defer store.deinit();
    try store.replaceEmbeddings(
        3,
        &.{ "The apartment was still after dinner.", "I sat with the window open and wrote until the streetlights came on." },
        &.{ &unit_y, &mostly_x },
        "nomic-embed-text:v1.5",
    );

    var output: [8192]u8 = undefined;
    const range = DateRange.parse("2026-08-01", "2026-08-31").?;
    const json = try searchEntriesJson(&store, &output, &unit_x, range, .{});
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":3,\"title\":\"Quiet evening\"") != null);
    // The snippet is the passage that matched, not the first chunk.
    try std.testing.expect(std.mem.indexOf(u8, json, "I sat with the window open") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "The apartment was still") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\":0.8000") != null);
    // Entries 1 and 2 have nothing to read. Entry 3 does, summary or not.
    try std.testing.expect(std.mem.indexOf(u8, json, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0,\"total\":3,\"unsummarized\":2}") != null);
}

test "searchEntries scores an entry by the better of its summary and its chunks" {
    var store = try testStore();
    defer store.deinit();
    // Entry 1: the summary misses it and a passage holds it.
    try store.replaceSummary(1, "A walk.", &unit_y, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceEmbeddings(1, &.{"I counted the crows."}, &.{&mostly_x}, "nomic-embed-text:v1.5");
    // Entry 2: the summary holds it and the passage does not.
    try store.replaceSummary(2, "Building Sage.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceEmbeddings(2, &.{"The first version is a table."}, &.{&unit_y}, "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    const json = try searchEntriesJson(&store, &output, &unit_x, null, .{});
    const second = std.mem.indexOf(u8, json, "\"id\":2,") orelse return error.TestUnexpectedResult;
    const first = std.mem.indexOf(u8, json, "\"id\":1,") orelse return error.TestUnexpectedResult;
    try std.testing.expect(second < first);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"Building Sage.\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"I counted the crows.\"") != null);
    // One result per entry, with no count for the vectors that missed.
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, json, "\"score\""));
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":2,\"belowCutoff\":0,\"unreadable\":0}"));
}

test "searchEntries holds each kind of vector to its own cutoff" {
    var store = try testStore();
    defer store.deinit();
    // Entry 1 has only a summary and entry 2 only a passage, both scoring 0.6.
    try store.replaceSummary(1, "A walk.", &partly_x, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceEmbeddings(2, &.{"The first version is a table."}, &.{&partly_x}, "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    const strict_summaries = try searchEntriesJson(&store, &output, &unit_x, null, .{ .summary = 0.7, .chunk = 0.5 });
    try std.testing.expect(std.mem.indexOf(u8, strict_summaries, "\"id\":2,") != null);
    try std.testing.expect(std.mem.indexOf(u8, strict_summaries, "\"id\":1,") == null);
    try std.testing.expect(std.mem.endsWith(u8, strict_summaries, "],\"matched\":1,\"belowCutoff\":1,\"unreadable\":0}"));

    var other: [8192]u8 = undefined;
    const strict_chunks = try searchEntriesJson(&store, &other, &unit_x, null, .{ .summary = 0.5, .chunk = 0.7 });
    try std.testing.expect(std.mem.indexOf(u8, strict_chunks, "\"id\":1,") != null);
    try std.testing.expect(std.mem.indexOf(u8, strict_chunks, "\"id\":2,") == null);
    try std.testing.expect(std.mem.endsWith(u8, strict_chunks, "],\"matched\":1,\"belowCutoff\":1,\"unreadable\":0}"));
}

test "searchEntries counts a summary from an older version as unreadable until it is embedded again" {
    var store = try testStore();
    defer store.deinit();
    // Entry 1 has an old summary and nothing else. Entry 2 has an old summary
    // and a passage that matches.
    try store.replaceSummary(1, "A walk.", &unit_x, "qwen3:8b", "old-embed");
    try markSummaryOlderVersion(&store, 1);
    try store.replaceSummary(2, "Building Sage.", &unit_x, "qwen3:8b", "old-embed");
    try markSummaryOlderVersion(&store, 2);
    try store.replaceEmbeddings(2, &.{"The first version is a table."}, &.{&unit_x}, "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    const range = DateRange.parse("2026-08-01", "2026-08-31").?;
    const before = try searchEntriesJson(&store, &output, &unit_x, range, .{});
    try std.testing.expect(std.mem.indexOf(u8, before, "\"id\":2,") != null);
    try std.testing.expect(std.mem.indexOf(u8, before, "\"id\":1,") == null);
    // Entry 3 has no summary and no chunks, and entry 1 has a summary the search cannot read yet.
    try std.testing.expect(std.mem.endsWith(u8, before, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":1,\"total\":3,\"unsummarized\":1}"));

    const stored = (try store.summaryToReembed(1)) orelse return error.TestUnexpectedResult;
    defer stored.deinit(store.allocator);
    try std.testing.expect(try store.updateSummaryEmbedding(1, stored.summarized_at, &unit_x, "nomic-embed-text:v1.5"));
    var after_buf: [8192]u8 = undefined;
    const after = try searchEntriesJson(&store, &after_buf, &unit_x, range, .{});
    try std.testing.expect(std.mem.indexOf(u8, after, "\"id\":1,") != null);
    try std.testing.expect(std.mem.indexOf(u8, after, "],\"matched\":2,\"belowCutoff\":0,\"unreadable\":0,") != null);
}

test "searchEntries reads encrypted passages" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    try rig.store.replaceEmbeddings(1, &.{"Counted the crows by the creek."}, &.{&unit_x}, "nomic-embed-text:v1.5");

    var rows = ChunkTextRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.store.db.query(
        "SELECT rowid, chunk_text FROM entry_embedding WHERE entry_id = 1;",
        &.{},
        &rows,
        ChunkTextRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(rows.rows.items[0].text));

    var output: [8192]u8 = undefined;
    const json = try searchEntriesJson(&rig.store, &output, &unit_x, null, .{});
    try std.testing.expect(std.mem.indexOf(u8, json, "Counted the crows by the creek.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"title\":\"Morning walk\"") != null);
}

test "replaceEmbeddings keeps every chunk of an entry with more chunks than one call holds" {
    var store = try testStore();
    defer store.deinit();
    const count: usize = 150;
    var chunks: [count][]const u8 = undefined;
    var vectors: [count][]const f32 = undefined;
    for (&chunks, &vectors) |*chunk, *vec| {
        chunk.* = "A passage.";
        vec.* = &unit_x;
    }
    try store.replaceEmbeddings(1, &chunks, &vectors, "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(i64, count), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE entry_id = 1;"));
    try std.testing.expectEqual(@as(i64, count - 1), try store.countDataRows("SELECT MAX(chunk_index) AS n FROM entry_embedding WHERE entry_id = 1;"));

    // A shorter entry afterward leaves none of the old chunks.
    try store.replaceEmbeddings(1, chunks[0..3], vectors[0..3], "nomic-embed-text:v1.5");
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE entry_id = 1;"));
    var output: [512]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try store.listPendingEmbeddings("{}", &output), "\"ids\":[2,3]") != null);
}

test "a chat message is cut at the message limit, not the chunk size" {
    var store = try testStore();
    defer store.deinit();
    const long = "word " ** 1000;
    const id = try saveChatEvents(&store, "Long", "[{\"type\":\"message.received\",\"data\":{\"message\":\"" ++ long ++ "\"}}]");
    var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages);
    defer batch.deinit(store.allocator);
    // 5,000 bytes is more than a chunk and less than a message may be.
    try std.testing.expectEqual(@as(usize, 1), batch.messages.len);
    try std.testing.expectEqual(long.len - 1, batch.messages[0].text.len);
    try std.testing.expect(batch.messages[0].text.len > ollama.max_chunk_bytes);
}

test "a chat day is read on this Mac's clock" {
    try std.testing.expectEqual(@as(i64, 0), epochSecondsOfInstant("1970-01-01T00:00:00.000Z"));
    try std.testing.expectEqual(@as(i64, 951_868_800), epochSecondsOfInstant("2000-03-01T00:00:00.000Z"));
    try std.testing.expectEqual(@as(i64, 1_772_335_800), epochSecondsOfInstant("2026-03-01T03:30:00.000Z"));

    var buf: [10]u8 = undefined;
    const evening = 1_772_335_800;
    // 03:30 UTC is still the evening before in California and already morning in India.
    try std.testing.expectEqualStrings("2026-02-28", dayAtOffset(evening, -8 * 3600, &buf));
    try std.testing.expectEqualStrings("2026-03-01", dayAtOffset(evening, 5 * 3600 + 1800, &buf));
    try std.testing.expectEqualStrings("2026-03-01", dayAtOffset(evening, 0, &buf));
    try std.testing.expectEqualStrings("2026-03-02", dayAtOffset(evening + 20 * 3600, 5 * 3600, &buf));

    // Whatever zone the Mac is in, noon UTC is within a day of the UTC date.
    const noon = localDayOfInstant("2026-06-15T12:00:00.000Z", &buf);
    try std.testing.expect(std.mem.order(u8, noon, "2026-06-14") != .lt);
    try std.testing.expect(std.mem.order(u8, noon, "2026-06-16") != .gt);

    // A time that is not in SQLite's shape falls back to its first ten characters.
    var other: [10]u8 = undefined;
    try std.testing.expectEqualStrings("2026-03-01", localDayOfInstant("2026-03-01 10:00:00", &other));
    try std.testing.expectEqualStrings("", localDayOfInstant("", &other));
    try std.testing.expectEqualStrings("odd", localDayOfInstant("odd", &other));
}

test "loadConversationText names the day the chat was created" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Moving", two_turn_chat);
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET created_at = '2026-06-15T12:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = id }},
    }}) == .ok);
    const loaded = try store.loadConversationText(id);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    var expected: [10]u8 = undefined;
    try std.testing.expectEqualStrings(localDayOfInstant("2026-06-15T12:00:00.000Z", &expected), loaded.date);
}

// --- search by words, fused with search by meaning (Phase 2) ---

/// Saves a plain entry, which takes the next id.
fn saveEntryText(store: *Store, title: []const u8, date: []const u8, body: []const u8) !void {
    const payload = try std.fmt.allocPrint(
        std.testing.allocator,
        "{{\"id\":null,\"title\":\"{s}\",\"date\":\"{s}\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"{s}\",\"done\":true}}",
        .{ title, date, body },
    );
    defer std.testing.allocator.free(payload);
    var output: [256]u8 = undefined;
    _ = try store.save(payload, &output);
}

fn searchEntriesFor(store: *Store, buffer: []u8, text: []const u8, vector: ?[]const f32, range: ?DateRange) ![]const u8 {
    var writer = std.Io.Writer.fixed(buffer);
    try store.searchEntries(.{ .text = text, .vector = vector, .range = range, .limit = 5 }, &writer);
    return writer.buffered();
}

fn searchChatsFor(store: *Store, buffer: []u8, text: []const u8, vector: ?[]const f32, range: ?InstantRange, exclude: i64) ![]const u8 {
    var writer = std.Io.Writer.fixed(buffer);
    try store.searchChats(.{ .text = text, .vector = vector, .range = range, .exclude = exclude, .limit = 10 }, &writer);
    return writer.buffered();
}

test "searchEntries finds an entry by a rare name that its vectors miss" {
    var store = try testStore();
    defer store.deinit();
    try saveEntryText(&store, "Lunch", "2026-09-05", "Lunch with Priya today. She is moving to Austin in March.");
    // The passage points away from the query, as the vectors of a name often do.
    try store.replaceEmbeddings(4, &.{"Lunch with Priya today. She is moving to Austin in March."}, &.{&unit_y}, "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    const by_meaning = try searchEntriesFor(&store, &output, "", &unit_x, null);
    try std.testing.expect(std.mem.indexOf(u8, by_meaning, "\"id\":4") == null);
    try std.testing.expect(std.mem.endsWith(u8, by_meaning, "],\"matched\":0,\"belowCutoff\":1,\"unreadable\":0}"));

    var other: [8192]u8 = undefined;
    const json = try searchEntriesFor(&store, &other, "Priya", &unit_x, null);
    try std.testing.expect(std.mem.startsWith(u8, json, "{\"entries\":[{\"id\":4,\"title\":\"Lunch\",\"date\":\"2026-09-05\",\"score\":0.0000,\"snippet\":\"Lunch with Priya today."));
    // The entry no longer counts as one the cutoff dropped.
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0}"));
    try std.testing.expect(std.mem.indexOf(u8, json, "keywordOnly") == null);
}

test "searchEntries ranks by fusing the lists, so an entry two lists agree on comes first" {
    var store = try testStore();
    defer store.deinit();
    // Entry 1 is the closest in meaning. Entry 2 is closer to nothing, but it
    // is the only one that holds the word.
    try store.replaceSummary(1, "A walk.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(2, "Building Sage.", &mostly_x, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    const json = try searchEntriesFor(&store, &output, "machine", &unit_x, null);
    const second = std.mem.indexOf(u8, json, "\"id\":2,") orelse return error.TestUnexpectedResult;
    const first = std.mem.indexOf(u8, json, "\"id\":1,") orelse return error.TestUnexpectedResult;
    try std.testing.expect(second < first);
    // The score stays the cosine, whatever put the entry first.
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\":0.8000") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\":1.0000") != null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":2,\"belowCutoff\":0,\"unreadable\":0}"));
}

test "searchEntries keeps words from entries outside the date range" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;

    // "quiet" is in the body of entry 2 (08-29) and the title of entry 3 (08-31).
    const late = try searchEntriesFor(&store, &output, "quiet", null, DateRange.parse("2026-08-30", "2026-08-31").?);
    try std.testing.expect(std.mem.indexOf(u8, late, "\"id\":3,") != null);
    try std.testing.expect(std.mem.indexOf(u8, late, "\"id\":2,") == null);
    try std.testing.expect(std.mem.endsWith(u8, late, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0,\"total\":1,\"unsummarized\":1,\"keywordOnly\":true}"));

    var early_out: [8192]u8 = undefined;
    const early = try searchEntriesFor(&store, &early_out, "quiet", null, DateRange.parse("2026-08-28", "2026-08-29").?);
    try std.testing.expect(std.mem.indexOf(u8, early, "\"id\":2,") != null);
    try std.testing.expect(std.mem.indexOf(u8, early, "\"id\":3,") == null);

    var empty_out: [8192]u8 = undefined;
    const empty = try searchEntriesFor(&store, &empty_out, "quiet", null, DateRange.parse("2026-09-01", "2026-09-30").?);
    try std.testing.expectEqualStrings(
        "{\"entries\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"total\":0,\"unsummarized\":0,\"nearest\":{\"before\":\"2026-08-31\",\"after\":null},\"keywordOnly\":true}",
        empty,
    );
}

test "searchEntries keeps the date range for words and vectors together" {
    var store = try testStore();
    defer store.deinit();
    try store.replaceSummary(2, "Building Sage.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(3, "A quiet evening.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");

    var output: [8192]u8 = undefined;
    // Entry 2 holds the word and is dated outside the range. Entry 3 is the
    // only one the range lets in.
    const json = try searchEntriesFor(&store, &output, "page", &unit_x, DateRange.parse("2026-08-30", "2026-08-31").?);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":2,") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":3,") != null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0,\"total\":1,\"unsummarized\":0}"));
}

test "searchEntries ignores stop words in the query" {
    var store = try testStore();
    defer store.deinit();
    var output: [8192]u8 = undefined;
    // Every entry holds "the" and "of". None of them is a match for it.
    const none = try searchEntriesFor(&store, &output, "the and of to", null, null);
    try std.testing.expectEqualStrings("{\"entries\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"keywordOnly\":true}", none);

    try store.replaceSummary(1, "A walk.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    var other: [8192]u8 = undefined;
    const by_meaning = try searchEntriesFor(&store, &other, "what was the", &unit_x, null);
    try std.testing.expect(std.mem.indexOf(u8, by_meaning, "\"id\":1,") != null);
    try std.testing.expect(std.mem.endsWith(u8, by_meaning, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0}"));
}

test "searchEntries finds a friend named Will, May, or Don, and don't is not Don" {
    var store = try testStore();
    defer store.deinit();
    try saveEntryText(&store, "Coffee", "2026-09-05", "Coffee with Will at the corner place.");
    try saveEntryText(&store, "Birthday", "2026-09-06", "Don turned forty, and May baked the cake.");
    try saveEntryText(&store, "Stuck", "2026-09-07", "I don't know what to do, and I won't pretend.");

    var will_out: [8192]u8 = undefined;
    const will = try searchEntriesFor(&store, &will_out, "Will", null, null);
    try std.testing.expect(std.mem.indexOf(u8, will, "\"id\":4,") != null);
    try std.testing.expect(std.mem.endsWith(u8, will, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0,\"keywordOnly\":true}"));

    var may_out: [8192]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try searchEntriesFor(&store, &may_out, "May", null, null), "\"id\":5,") != null);

    var don_out: [8192]u8 = undefined;
    const don = try searchEntriesFor(&store, &don_out, "Don", null, null);
    try std.testing.expect(std.mem.indexOf(u8, don, "\"id\":5,") != null);
    try std.testing.expect(std.mem.indexOf(u8, don, "\"id\":6,") == null);
    try std.testing.expect(std.mem.endsWith(u8, don, "],\"matched\":1,\"belowCutoff\":0,\"unreadable\":0,\"keywordOnly\":true}"));
}

test "searchEntries keeps by words alone only the top of the word ranking" {
    var store = try testStore();
    defer store.deinit();
    // Thirty entries hold "rain", and each summary is far from the query.
    for (0..30) |index| {
        var body_buf: [64]u8 = undefined;
        const body = try std.fmt.bufPrint(&body_buf, "Rain again, day {d}.", .{index});
        try saveEntryText(&store, "Weather", "2026-09-05", body);
        try store.replaceSummary(@intCast(4 + index), "Weather.", &unit_y, "qwen3:8b", "nomic-embed-text:v1.5");
    }

    var words_out: [8192]u8 = undefined;
    const words_only = try searchEntriesFor(&store, &words_out, "rain", null, null);
    try std.testing.expect(std.mem.endsWith(u8, words_only, "],\"matched\":25,\"belowCutoff\":0,\"unreadable\":0,\"keywordOnly\":true}"));

    // The five past the top of the word ranking count as under the cutoff.
    var vector_out: [8192]u8 = undefined;
    const with_vector = try searchEntriesFor(&store, &vector_out, "rain", &unit_x, null);
    try std.testing.expect(std.mem.endsWith(u8, with_vector, "],\"matched\":25,\"belowCutoff\":5,\"unreadable\":0}"));

    // The scores tie, so the word ranking goes by id and entry 33 is last.
    // Its vector keeps it.
    try store.replaceSummary(33, "Rain.", &unit_x, "qwen3:8b", "nomic-embed-text:v1.5");
    var kept_out: [8192]u8 = undefined;
    const kept = try searchEntriesFor(&store, &kept_out, "rain", &unit_x, null);
    try std.testing.expect(std.mem.startsWith(u8, kept, "{\"entries\":[{\"id\":33,"));
    try std.testing.expect(std.mem.endsWith(u8, kept, "],\"matched\":26,\"belowCutoff\":4,\"unreadable\":0}"));
}

test "searchChats keeps by words alone only the top of the word ranking" {
    var store = try testStore();
    defer store.deinit();
    var events = std.ArrayList(u8).empty;
    defer events.deinit(std.testing.allocator);
    try events.append(std.testing.allocator, '[');
    for (0..30) |index| {
        if (index > 0) try events.append(std.testing.allocator, ',');
        var line_buf: [128]u8 = undefined;
        try events.appendSlice(std.testing.allocator, try std.fmt.bufPrint(&line_buf, "{{\"type\":\"message.received\",\"data\":{{\"message\":\"fog {d}\",\"turnId\":\"t{d}\"}}}}", .{ index, index }));
    }
    try events.append(std.testing.allocator, ']');
    const id = try saveChatEvents(&store, "Fog", events.items);
    try indexChatWith(&store, id, &unit_y);

    var words_out: [8192]u8 = undefined;
    const words_only = try searchChatsFor(&store, &words_out, "fog", null, null, 0);
    try std.testing.expect(std.mem.endsWith(u8, words_only, "],\"matched\":25,\"belowCutoff\":0,\"unreadable\":0,\"unindexed\":0,\"keywordOnly\":true}"));

    var vector_out: [8192]u8 = undefined;
    const with_vector = try searchChatsFor(&store, &vector_out, "fog", &unit_x, null, 0);
    try std.testing.expect(std.mem.endsWith(u8, with_vector, "],\"matched\":25,\"belowCutoff\":5,\"unreadable\":0,\"unindexed\":0}"));
}

test "searchEntries reads every vector when they take several pages" {
    var store = try testStore();
    defer store.deinit();
    // Vectors of 8,192 numbers fill a page with 63 of them, so 70 summaries
    // take two pages and 140 chunks take three.
    const dimensions = 8192;
    try std.testing.expectEqual(@as(i64, 63), vectorPageRows(dimensions));
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "WITH RECURSIVE n(i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < 73) " ++
            "INSERT INTO journal_entry (id, entry_date, title, body, word_count) SELECT i, '2026-09-05', 'Entry', 'Text.', 1 FROM n;",
    }}) == .ok);
    const near = try std.testing.allocator.alloc(f32, dimensions);
    defer std.testing.allocator.free(near);
    const far = try std.testing.allocator.alloc(f32, dimensions);
    defer std.testing.allocator.free(far);
    @memset(near, 0);
    @memset(far, 0);
    near[0] = 1;
    far[1] = 1;
    for (4..74) |id| {
        // Entry 72's summary and entry 73's second chunk are the only near
        // vectors, and each is the last of its kind.
        const summary: []const f32 = if (id == 72) near else far;
        try store.replaceSummary(@intCast(id), "A day.", summary, "qwen3:8b", "nomic-embed-text:v1.5");
        const second: []const f32 = if (id == 73) near else far;
        try store.replaceEmbeddings(@intCast(id), &.{ "First.", "Second." }, &.{ far, second }, "nomic-embed-text:v1.5");
    }

    var output: [8192]u8 = undefined;
    const json = try searchEntriesFor(&store, &output, "", near, null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":72,") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":73,\"title\":\"Entry\",\"date\":\"2026-09-05\",\"score\":1.0000,\"snippet\":\"Second.\"") != null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":2,\"belowCutoff\":68,\"unreadable\":0}"));
}

test "searchEntries matches a plural, a possessive, a title, and any case" {
    var store = try testStore();
    defer store.deinit();
    try saveEntryText(&store, "Maya's move", "2026-09-05", "We packed the Boxes for the van.");
    var output: [8192]u8 = undefined;

    // The body says "crows". The query says "crow".
    try std.testing.expect(std.mem.indexOf(u8, try searchEntriesFor(&store, &output, "crow", null, null), "\"id\":1,") != null);
    // The title says "Maya's" and the body says "Boxes".
    var second: [8192]u8 = undefined;
    const json = try searchEntriesFor(&store, &second, "MAYA box", null, null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":4,") != null);
    // Only the title holds "evening", so the snippet is the start of the body.
    var third: [8192]u8 = undefined;
    const titled = try searchEntriesFor(&store, &third, "evening", null, null);
    try std.testing.expect(std.mem.indexOf(u8, titled, "\"id\":3,\"title\":\"Quiet evening\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, titled, "\"snippet\":\"The apartment was still after dinner.") != null);
}

test "searchEntries shows the words around the first match" {
    var store = try testStore();
    defer store.deinit();
    const body = "alpha beta gamma delta epsilon " ** 20 ++ "then the needle turned up. " ++ "zeta eta theta iota kappa " ** 20;
    try saveEntryText(&store, "Long", "2026-09-05", body);
    var output: [8192]u8 = undefined;
    const json = try searchEntriesFor(&store, &output, "needle", null, null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"…") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "then the needle turned up.") != null);
    // A window, not the whole entry.
    try std.testing.expect(json.len < 600);
}

test "searchEntries reads a body too large for one query row" {
    var store = try testStore();
    defer store.deinit();
    const big = try std.testing.allocator.alloc(u8, 3 * stored_column_read_bytes);
    defer std.testing.allocator.free(big);
    @memset(big, 'x');
    for (0..big.len / 8) |index| big[index * 8 + 7] = ' ';
    @memcpy(big[big.len - 24 ..][0..10], " zeppelin ");
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (4, '2026-09-05', 'Big', ?1, 1);",
        .params = &.{.{ .text = big }},
    }}) == .ok);

    var output: [8192]u8 = undefined;
    const json = try searchEntriesFor(&store, &output, "zeppelin", null, null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":4,\"title\":\"Big\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "zeppelin") != null);
    // The big entry is in the scan beside small ones, so the rest still count.
    var other: [8192]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try searchEntriesFor(&store, &other, "crows", null, null), "\"id\":1,") != null);
}

test "searchEntries reads encrypted titles and bodies" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    try rig.store.setRowsEncrypted(true);
    try saveEntryText(&rig.store, "Lunch", "2026-09-05", "Lunch with Priya today.");

    const raw = try rig.rawTitle(1);
    defer std.testing.allocator.free(raw);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(raw));

    var output: [8192]u8 = undefined;
    const json = try searchEntriesFor(&rig.store, &output, "priya crows", null, null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":4,\"title\":\"Lunch\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"id\":1,\"title\":\"Morning walk\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Lunch with Priya today.") != null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":2,\"belowCutoff\":0,\"unreadable\":0,\"keywordOnly\":true}"));

    // A body past one query row is read through loadBody and decrypted.
    const big = try std.testing.allocator.alloc(u8, 2 * stored_column_read_bytes);
    defer std.testing.allocator.free(big);
    @memset(big, 'x');
    for (0..big.len / 8) |index| big[index * 8 + 7] = ' ';
    @memcpy(big[big.len - 24 ..][0..10], " zeppelin ");
    const stored = try rig.store.encryptForStorage(vault_mod.aad_entry_body, big);
    defer std.testing.allocator.free(stored);
    try std.testing.expect(stored.len > stored_column_read_bytes);
    const stored_title = try rig.store.encryptForStorage(vault_mod.aad_entry_title, "Big");
    defer std.testing.allocator.free(stored_title);
    try std.testing.expect(rig.store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (9, '2026-09-06', ?1, ?2, 1);",
        .params = &.{ .{ .text = stored_title }, .{ .text = stored } },
    }}) == .ok);
    var other: [8192]u8 = undefined;
    const found = try searchEntriesFor(&rig.store, &other, "zeppelin", null, null);
    try std.testing.expect(std.mem.indexOf(u8, found, "\"id\":9,\"title\":\"Big\"") != null);
}

test "searchEntries leaves no plaintext in the database files" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &path_buf);
    const data_dir = std.fs.path.dirname(path_buf[0..keep_len]) orelse return error.NoDir;

    const entry_word = "quincunxentry";
    const chat_word = "pomegranatechat";
    var rig: FileRig = undefined;
    try rig.init(data_dir);
    defer rig.deinit();
    try saveEntryText(&rig.store, "Orchard", "2026-09-05", "We planted a " ++ entry_word ++ " of trees.");
    const chat = try saveChatEvents(&rig.store, "Fruit", "[{\"type\":\"message.received\",\"data\":{\"message\":\"I ate a " ++ chat_word ++ " today.\"}}]");
    try indexChatWith(&rig.store, chat, &unit_x);
    try std.testing.expect(try dbFilesContain(tmp.dir, entry_word));
    try std.testing.expect(try dbFilesContain(tmp.dir, chat_word));

    try rig.vault.enable("correct horse");
    try rig.store.setRowsEncrypted(true);
    try rig.store.scrubStorage();
    try std.testing.expect(!try dbFilesContain(tmp.dir, entry_word));
    try std.testing.expect(!try dbFilesContain(tmp.dir, chat_word));

    // Searching decrypts in memory, finds the words, and writes nothing.
    var output: [8192]u8 = undefined;
    const entries = try searchEntriesFor(&rig.store, &output, entry_word, &unit_x, null);
    try std.testing.expect(std.mem.indexOf(u8, entries, "\"title\":\"Orchard\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, entries, entry_word) != null);
    var other: [8192]u8 = undefined;
    const chats = try searchChatsFor(&rig.store, &other, chat_word, &unit_x, null, 0);
    try std.testing.expect(std.mem.indexOf(u8, chats, "\"title\":\"Fruit\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, chats, chat_word) != null);
    var keywords: [8192]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try searchEntriesFor(&rig.store, &keywords, entry_word, null, null), "\"title\":\"Orchard\"") != null);

    try std.testing.expect(!try dbFilesContain(tmp.dir, entry_word));
    try std.testing.expect(!try dbFilesContain(tmp.dir, chat_word));
    try std.testing.expect(!try dbFilesContain(tmp.dir, "Orchard"));
}

test "searchChats finds a message by a name its vector misses" {
    var store = try testStore();
    defer store.deinit();
    const id = try saveChatEvents(&store, "Sleep", two_turn_chat);
    try indexChatWith(&store, id, &unit_y);

    var output: [8192]u8 = undefined;
    const json = try searchChatsFor(&store, &output, "Lisbon", &unit_x, null, 0);
    try std.testing.expect(std.mem.startsWith(u8, json, "{\"hits\":[{\"chatId\":1,\"title\":\"Sleep\",\"message\":3,\"role\":\"user\""));
    try std.testing.expect(std.mem.indexOf(u8, json, "\"score\":0.0000,\"snippet\":\"Mostly the move to Lisbon.\"") != null);
    // The other three messages were compared and no word kept them.
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":1,\"belowCutoff\":3,\"unreadable\":0,\"unindexed\":0}"));
}

test "searchChats fuses words and vectors, keeps two messages per chat, and leaves out the excluded chat" {
    var store = try testStore();
    defer store.deinit();
    const busy = try saveChatEvents(&store, "Busy",
        \\[{"type":"message.received","data":{"message":"fog 0","turnId":"t0"}},{"type":"message.received","data":{"message":"fog 1","turnId":"t1"}},{"type":"message.received","data":{"message":"fog 2","turnId":"t2"}},{"type":"message.received","data":{"message":"fog 3","turnId":"t3"}},{"type":"message.received","data":{"message":"fog 4","turnId":"t4"}}]
    );
    const quiet = try saveChatEvents(&store, "Quiet",
        \\[{"type":"message.received","data":{"message":"other fog","turnId":"t0"}}]
    );
    try indexChatWith(&store, busy, &unit_y);
    try indexChatWith(&store, quiet, &unit_y);

    var output: [8192]u8 = undefined;
    const json = try searchChatsFor(&store, &output, "fog", null, null, 0);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, json, "\"chatId\":1,"));
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, json, "\"chatId\":2,"));
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"fog 0\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"fog 2\"") == null);
    try std.testing.expect(std.mem.endsWith(u8, json, "],\"matched\":6,\"belowCutoff\":0,\"unreadable\":0,\"unindexed\":0,\"keywordOnly\":true}"));

    var excluded_out: [8192]u8 = undefined;
    const excluded = try searchChatsFor(&store, &excluded_out, "fog", null, null, busy);
    try std.testing.expect(std.mem.indexOf(u8, excluded, "\"chatId\":1,") == null);
    try std.testing.expect(std.mem.indexOf(u8, excluded, "\"chatId\":2,") != null);
    try std.testing.expect(std.mem.indexOf(u8, excluded, "\"matched\":1,") != null);

    // With vectors, a message that the vector ranks first and a word ranks
    // first beats the rest, and the cap still holds.
    try setChatVector(&store, quiet, 0, &unit_x);
    var vector_out: [8192]u8 = undefined;
    const fused = try searchChatsFor(&store, &vector_out, "fog", &unit_x, null, 0);
    try std.testing.expect(std.mem.startsWith(u8, fused, "{\"hits\":[{\"chatId\":2,"));
    try std.testing.expect(std.mem.indexOf(u8, fused, "\"score\":1.0000") != null);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, fused, "\"chatId\":1,"));
    try std.testing.expect(std.mem.indexOf(u8, fused, "keywordOnly") == null);
}

test "searchChats keeps words to messages saved inside the range" {
    var store = try testStore();
    defer store.deinit();
    const recent = try saveChatEvents(&store, "Recent", two_turn_chat);
    const older = try saveChatEvents(&store, "Older", two_turn_chat);
    try indexChatWith(&store, recent, &unit_y);
    try indexChatWith(&store, older, &unit_y);
    try setSavedAt(&store, recent, "2026-10-20T09:00:00.000Z");
    // Messages from before saved_at existed count by the chat's span.
    try setSavedAt(&store, older, null);
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "UPDATE chat_conversation SET created_at = '2026-03-01T10:00:00.000Z', updated_at = '2026-03-02T10:00:00.000Z' WHERE id = ?1;",
        .params = &.{.{ .integer = older }},
    }}) == .ok);

    const october = InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-26T07:00:00.000Z").?;
    var output: [8192]u8 = undefined;
    const json = try searchChatsFor(&store, &output, "Lisbon", &unit_x, october, 0);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"chatId\":1,\"title\":\"Recent\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"savedAt\":\"2026-10-20T09:00:00.000Z\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"chatId\":2,") == null);

    const march = InstantRange.parse("2026-03-02T08:00:00.000Z", "2026-03-03T08:00:00.000Z").?;
    var march_out: [8192]u8 = undefined;
    const earlier = try searchChatsFor(&store, &march_out, "Lisbon", null, march, 0);
    try std.testing.expect(std.mem.indexOf(u8, earlier, "\"chatId\":1,") == null);
    try std.testing.expect(std.mem.indexOf(u8, earlier, "\"chatId\":2,\"title\":\"Older\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, earlier, "\"savedAt\":null") != null);
}

test "searchChats answers by words alone when there is no vector, and counts chats not indexed yet" {
    var store = try testStore();
    defer store.deinit();
    _ = try saveChatEvents(&store, "Sleep", two_turn_chat);
    var output: [1024]u8 = undefined;
    try std.testing.expectEqualStrings(
        "{\"hits\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"unindexed\":1,\"keywordOnly\":true}",
        try searchChatsFor(&store, &output, "Lisbon", null, null, 0),
    );
}

test "searchChats reads encrypted messages" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const id = try saveChatEvents(&rig.store, "Sleep", two_turn_chat);
    try indexChatWith(&rig.store, id, &unit_y);
    try rig.store.setRowsEncrypted(true);

    var output: [8192]u8 = undefined;
    const json = try searchChatsFor(&rig.store, &output, "lisbon", &unit_x, null, 0);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"snippet\":\"Mostly the move to Lisbon.\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"title\":\"Sleep\"") != null);
}

// --- search timing ---

/// Words for the timing test's journal. A draw takes one of these about half
/// the time, so a few words make up most of the text, as in a real journal.
const bench_common_words = [_][]const u8{
    "the",     "and",     "was",    "with",   "that",   "this",   "have",    "from",   "they",   "were",    "walked", "morning", "evening",
    "today",   "dinner",  "friend", "work",   "home",   "tired",  "happy",   "quiet",  "rain",   "coffee",  "phone",  "mother",  "father",
    "sister",  "week",    "moving", "trip",   "book",   "music",  "garden",  "window", "street", "kitchen", "doctor", "sleep",   "dream",
    "thought", "feeling", "plan",   "money",  "school", "letter", "weather", "city",   "river",  "bridge",  "market", "winter",  "summer",
    "spring",  "autumn",  "light",  "shadow",
};

/// A word for the timing test: a common one, or one of 2,000 made-up words.
fn benchWord(random: std.Random, scratch: *[12]u8) []const u8 {
    if (random.float(f32) < 0.55) return bench_common_words[random.uintLessThan(usize, bench_common_words.len)];
    var made_up = std.Random.DefaultPrng.init(random.uintLessThan(u64, 2000));
    const letters = made_up.random();
    const len = 3 + letters.uintLessThan(usize, 7);
    for (scratch[0..len]) |*ch| ch.* = 'a' + letters.uintLessThan(u8, 26);
    return scratch[0..len];
}

/// About `target` bytes of sentences, with capitals, commas, and paragraph
/// breaks, and `rare` at the end when it is not empty.
fn benchText(allocator: std.mem.Allocator, random: std.Random, target: usize, rare: []const u8) ![]u8 {
    var text = std.ArrayList(u8).empty;
    errdefer text.deinit(allocator);
    var scratch: [12]u8 = undefined;
    while (text.items.len < target) {
        const words = 6 + random.uintLessThan(usize, 12);
        for (0..words) |index| {
            if (index > 0) try text.append(allocator, ' ');
            const start = text.items.len;
            try text.appendSlice(allocator, benchWord(random, &scratch));
            if (index == 0) text.items[start] = std.ascii.toUpper(text.items[start]);
            if (index > 0 and index + 1 < words and random.uintLessThan(u8, 9) == 0) try text.append(allocator, ',');
        }
        try text.appendSlice(allocator, if (random.uintLessThan(u8, 6) == 0) ".\n\n" else ". ");
    }
    if (rare.len > 0) {
        try text.append(allocator, ' ');
        try text.appendSlice(allocator, rare);
        try text.append(allocator, '.');
    }
    return text.toOwnedSlice(allocator);
}

/// A random vector of length one, which scores near 0 against any other.
fn benchVector(random: std.Random, out: []f32) void {
    var norm: f32 = 0;
    for (out) |*value| {
        value.* = random.floatNorm(f32);
        norm += value.* * value.*;
    }
    norm = @sqrt(norm);
    for (out) |*value| value.* /= norm;
}

const BenchTimes = struct { first_ms: f64, fastest_ms: f64, median_ms: f64, matched: usize };

/// Runs a search once, which is the first time the process reads what it
/// needs, and five times more, and gives the first time, the fastest and the
/// middle of the five, and how many matches the answer reports.
fn benchTimes(search_fn: anytype, store: *Store, request: anytype) !BenchTimes {
    const io = std.testing.io;
    var buffer: [64 * 1024]u8 = undefined;
    var runs: [5]f64 = undefined;
    var first_ms: f64 = 0;
    var matched: usize = 0;
    for (0..runs.len + 1) |run| {
        var writer = std.Io.Writer.fixed(&buffer);
        const started = std.Io.Clock.Timestamp.now(io, .awake).raw.nanoseconds;
        try search_fn(store, request, &writer);
        const finished = std.Io.Clock.Timestamp.now(io, .awake).raw.nanoseconds;
        const elapsed = @as(f64, @floatFromInt(finished - started)) / 1_000_000.0;
        if (run == 0) first_ms = elapsed else runs[run - 1] = elapsed;
        const json = writer.buffered();
        const at = std.mem.indexOf(u8, json, "\"matched\":") orelse return error.TestUnexpectedResult;
        const digits = json[at + "\"matched\":".len ..];
        const end = std.mem.indexOfAny(u8, digits, ",}") orelse digits.len;
        matched = try std.fmt.parseInt(usize, digits[0..end], 10);
    }
    std.mem.sort(f64, &runs, {}, std.sort.asc(f64));
    return .{ .first_ms = first_ms, .fastest_ms = runs[0], .median_ms = runs[2], .matched = matched };
}

fn benchReport(out: *std.ArrayList(u8), name: []const u8, times: BenchTimes) !void {
    const line = try std.fmt.allocPrint(std.heap.page_allocator, "search-bench  {s:<38} first {d:>7.1} ms   fastest {d:>7.1} ms   median {d:>7.1} ms   matched {d}\n", .{ name, times.first_ms, times.fastest_ms, times.median_ms, times.matched });
    defer std.heap.page_allocator.free(line);
    try out.appendSlice(std.heap.page_allocator, line);
}

fn benchEntries(store: *Store, request: EntrySearch, writer: *std.Io.Writer) anyerror!void {
    try store.searchEntries(request, writer);
}

fn benchChats(store: *Store, request: ChatSearch, writer: *std.Io.Writer) anyerror!void {
    try store.searchChats(request, writer);
}

// Times one search over a journal as big as a heavy user's: 5,000 entries of
// about 2,000 bytes and 2,000 chat messages, with encryption on, a vector of
// 768 numbers for each summary, chunk, and message, and the store on the page
// allocator the app gives it. The test is skipped unless SAGE_SEARCH_BENCH is
// set, and its times mean little in a Debug build. To run it:
//
//   SAGE_SEARCH_BENCH=1 SAGE_SEARCH_BENCH_OUT=/tmp/search-bench.txt make test-zig \
//     NATIVE_TEST_FLAGS="-Doptimize=ReleaseSafe -Dtest-shards=1 -Dtest-filter=search-bench"
//
// ReleaseSafe is the build Sage ships. ReleaseFast is faster.
//
// It writes the times to the file that SAGE_SEARCH_BENCH_OUT names, and to the
// test's output.
test "search-bench: one search of 5,000 entries and 2,000 chat messages with encryption on" {
    if (std.testing.environ.getPosix("SAGE_SEARCH_BENCH") == null) return error.SkipZigTest;
    const io = std.testing.io;
    const allocator = std.heap.page_allocator;
    const entry_count: usize = 5000;
    const chat_count: usize = 40;
    const messages_per_chat: usize = 50;
    const dimensions: usize = 768;

    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = ".keep", .data = "" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const keep_len = try tmp.dir.realPathFile(io, ".keep", &path_buf);
    const data_dir = std.fs.path.dirname(path_buf[0..keep_len]) orelse return error.NoDir;

    const open_result = try native_sdk.RelationalStore.openMigrated(allocator, data_dir, &migrations);
    const db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => return error.SqliteMigrationFailed,
    };
    var store = Store.init(allocator, db);
    defer store.deinit();
    var vault = try vault_mod.Vault.init(allocator, io, &store.db);
    defer vault.deinit();
    store.vault = &vault;
    try vault.enable("correct horse");

    var prng = std.Random.DefaultPrng.init(0x5a6e);
    const random = prng.random();
    const vector = try allocator.alloc(f32, dimensions);
    defer allocator.free(vector);

    // Entries, and for each a summary and two chunks, all encrypted.
    var body_bytes: usize = 0;
    var next_id: usize = 1;
    while (next_id <= entry_count) {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const a = arena.allocator();
        var statements = std.ArrayList(native_sdk.relational_store.Statement).empty;
        const first = next_id;
        while (statements.items.len < 32 and next_id <= entry_count) : (next_id += 1) {
            // "Austin" is in every 50th entry, and "Priya" too in every 500th.
            const rare: []const u8 = if (next_id % 500 == 0) "Priya Austin" else if (next_id % 50 == 0) "Austin" else "";
            const text = try benchText(a, random, 1950 + random.uintLessThan(usize, 100), rare);
            body_bytes += text.len;
            const params = try a.alloc(native_sdk.relational_store.Value, 5);
            params[0] = .{ .integer = @intCast(next_id) };
            params[1] = .{ .text = try std.fmt.allocPrint(a, "2026-{d:0>2}-{d:0>2}", .{ 1 + (next_id / 28) % 12, 1 + next_id % 28 }) };
            params[2] = .{ .text = try store.encryptForStorage(vault_mod.aad_entry_title, try std.fmt.allocPrint(a, "Entry {d}", .{next_id})) };
            params[3] = .{ .text = try store.encryptForStorage(vault_mod.aad_entry_body, text) };
            params[4] = .{ .integer = 330 };
            try statements.append(a, .{
                .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count) VALUES (?1, ?2, ?3, ?4, ?5);",
                .params = params,
            });
        }
        try std.testing.expect(store.db.exec(statements.items) == .ok);
        for (first..next_id) |id| {
            const body = try store.loadBody(@intCast(id));
            defer allocator.free(body.body);
            defer allocator.free(body.format);
            const middle = utf8AlignEnd(body.body, 0, @min(body.body.len / 2, ollama.max_chunk_bytes));
            const chunks = [_][]const u8{ body.body[0..middle], body.body[middle..@min(body.body.len, middle + ollama.max_chunk_bytes)] };
            var vectors: [2][]f32 = undefined;
            for (&vectors) |*item| {
                item.* = try a.alloc(f32, dimensions);
                benchVector(random, item.*);
            }
            try store.replaceEmbeddings(@intCast(id), &chunks, &.{ vectors[0], vectors[1] }, "nomic-embed-text:v1.5");
            benchVector(random, vector);
            try store.replaceSummary(@intCast(id), "A short summary of the day, about three hundred bytes long, that says what happened and how it went, who was there, and what was left to do the next morning.", vector, "qwen3:8b", "nomic-embed-text:v1.5");
        }
    }

    // Chats: 40 of 50 messages, each indexed with a vector.
    var message_count: usize = 0;
    for (0..chat_count) |chat_index| {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const a = arena.allocator();
        var events = std.ArrayList(u8).empty;
        try events.append(a, '[');
        for (0..messages_per_chat) |message_index| {
            if (message_index > 0) try events.append(a, ',');
            const rare: []const u8 = if ((chat_index * messages_per_chat + message_index) % 100 == 0) "Priya Austin" else "";
            const text = try benchText(a, random, 150 + random.uintLessThan(usize, 250), rare);
            // The text holds a line break, which JSON writes as \n.
            const escaped = try std.mem.replaceOwned(u8, a, text, "\n", " ");
            try events.appendSlice(a, if (message_index % 2 == 0) "{\"type\":\"message.received\",\"data\":{\"message\":\"" else "{\"type\":\"message.completed\",\"data\":{\"message\":\"");
            try events.appendSlice(a, escaped);
            try events.appendSlice(a, "\"}}");
            message_count += 1;
        }
        try events.append(a, ']');
        const id = try saveChatEvents(&store, "Chat", events.items);
        var batch = try store.chatMessagesToIndex(id, chat_index_batch_messages * 2);
        defer batch.deinit(store.allocator);
        const vectors = try a.alloc([]const f32, batch.messages.len);
        for (vectors) |*item| {
            const one = try a.alloc(f32, dimensions);
            benchVector(random, one);
            item.* = one;
        }
        try std.testing.expect(try store.addChatMessageEmbeddings(id, batch, vectors, "nomic-embed-text:v1.5"));
    }

    benchVector(random, vector);
    var report = std.ArrayList(u8).empty;
    defer report.deinit(std.heap.page_allocator);
    {
        const head = try std.fmt.allocPrint(
            std.heap.page_allocator,
            "search-bench  build {s}, {d} entries ({d} bytes of body), {d} chat messages, {d}-number vectors, encryption on\n",
            .{ @tagName(@import("builtin").mode), entry_count, body_bytes, message_count, dimensions },
        );
        defer std.heap.page_allocator.free(head);
        try report.appendSlice(std.heap.page_allocator, head);
    }
    const query = "Priya moving Austin";
    try benchReport(&report, "entries, vectors only", try benchTimes(benchEntries, &store, EntrySearch{ .vector = vector }));
    try benchReport(&report, "entries, words only (embedding down)", try benchTimes(benchEntries, &store, EntrySearch{ .text = query }));
    try benchReport(&report, "entries, words and vectors", try benchTimes(benchEntries, &store, EntrySearch{ .text = query, .vector = vector }));
    try benchReport(&report, "chats, vectors only", try benchTimes(benchChats, &store, ChatSearch{ .vector = vector }));
    try benchReport(&report, "chats, words only (embedding down)", try benchTimes(benchChats, &store, ChatSearch{ .text = query }));
    try benchReport(&report, "chats, words and vectors", try benchTimes(benchChats, &store, ChatSearch{ .text = query, .vector = vector }));
    const many_words = "priya austin moving morning evening dinner friend coffee phone mother sister garden window kitchen doctor weather";
    try benchReport(&report, "entries, words and vectors, 16 words", try benchTimes(benchEntries, &store, EntrySearch{ .text = many_words, .vector = vector }));
    const range = DateRange.parse("2026-03-01", "2026-05-31").?;
    try benchReport(&report, "entries, words and vectors, 3 months", try benchTimes(benchEntries, &store, EntrySearch{ .text = query, .vector = vector, .range = range }));

    std.debug.print("\n{s}", .{report.items});
    if (std.testing.environ.getPosix("SAGE_SEARCH_BENCH_OUT")) |path| {
        try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = path, .data = report.items });
    }
}

// --- Topics, other names, and mentions ---

fn namedTopic(name: []const u8, kind: topics_mod.Kind, also: []const []const u8) topics_mod.FoundName {
    return .{ .name = name, .kind = kind, .also = also };
}

/// An entry with no counted words, so it has no embedding or summary work and
/// the only Dream work it can have is the names step. `updated_at` is long ago.
fn insertWordlessEntry(store: *Store, id: i64, body: []const u8) !void {
    const outcome = store.db.exec(&.{.{
        .sql = "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) VALUES (?1, '2026-09-01', 'Entry', ?2, 0, '2026-09-01T10:00:00.000Z');",
        .params = &.{ .{ .integer = id }, .{ .text = body } },
    }});
    if (outcome != .ok) return error.SqliteWriteFailed;
}

fn insertBareChat(store: *Store, id: i64) !void {
    const outcome = store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (id, title, events, created_at, updated_at) VALUES (?1, 'Chat', '', '2026-09-01T10:00:00.000Z', '2026-09-01T10:00:00.000Z');",
        .params = &.{.{ .integer = id }},
    }});
    if (outcome != .ok) return error.SqliteWriteFailed;
}

/// What a Dream job does with its names: read the source's time, then write.
fn writeNamesFor(store: *Store, source: DreamSource, id: i64, day: []const u8, names: []const topics_mod.FoundName) !MentionWrite {
    const stamp = try store.sourceUpdatedAt(source, id);
    defer store.allocator.free(stamp);
    return store.replaceMentions(source, id, stamp, day, names);
}

fn countMentions(store: *Store, source: []const u8, id: i64) !i64 {
    return countSourceRows(store, "SELECT count(*) AS n FROM topic_mention WHERE source_type = ?1 AND source_id = ?2;", source, id);
}

/// Mark a source read by the About you step with nothing found, so a test about
/// another step sees no About you work.
fn markAboutRead(store: *Store, source: []const u8, id: i64) !void {
    const outcome = store.db.exec(&.{.{
        .sql = "UPDATE dream_state SET about_version = ?3 WHERE source_type = ?1 AND source_id = ?2;",
        .params = &.{ .{ .text = source }, .{ .integer = id }, .{ .integer = topics_mod.about_version } },
    }});
    if (outcome != .ok) return error.SqliteWriteFailed;
}

fn scanVersionOf(store: *Store, source: []const u8, id: i64) !i64 {
    return countSourceRows(store, "SELECT COALESCE(MAX(scan_version), -1) AS n FROM dream_state WHERE source_type = ?1 AND source_id = ?2;", source, id);
}

test "migration 28 adds the topic tables and a scan version to the Dream state that exists" {
    var store = try upgradedStoreFrom(27, &.{
        "INSERT INTO dream_state (source_type, source_id, dreamed_at) VALUES ('entry', 1, '2026-09-01T00:00:00.000Z');",
    });
    defer store.deinit();

    // The Dream state a journal already has is unread by the names step.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM dream_state WHERE scan_version = 0;"));
    for ([_][]const u8{ "topic", "topic_alias", "topic_mention", "topic_id_counter" }) |table| {
        var sql_buf: [128]u8 = undefined;
        const sql = try std.fmt.bufPrint(&sql_buf, "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '{s}';", .{table});
        try std.testing.expectEqual(@as(i64, 1), try store.countDataRows(sql));
    }
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'topic_mention_source';"));
    try std.testing.expectEqual(@as(i64, 0), try store.topicLastId());

    // A topic id is never given out twice, whatever happens to the topic.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (1, 'person', 'Priya', 'dream');" }}) == .ok);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (7, 'place', 'Austin', 'dream');" }}) == .ok);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "DELETE FROM topic;" }}) == .ok);
    try std.testing.expectEqual(@as(i64, 7), try store.topicLastId());
    // The new columns have the defaults the code relies on.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic (kind, name, origin) VALUES ('pet', 'Biscuit', 'user');" }}) == .ok);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE pinned = 0 AND hidden = 0 AND version = 0 AND changed_at IS NOT NULL AND created_at IS NOT NULL;"));
}

test "a topic's other names and mentions leave with the topic" {
    var store = try upgradedStoreFrom(27, &.{});
    defer store.deinit();
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (1, 'person', 'Daniel', 'dream');" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Danny', 'dream');" },
        .{ .sql = "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (1, 'entry', 4, '2026-09-01');" },
    }) == .ok);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "DELETE FROM topic WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_mention;"));
}

test "in a memory build a source the names step has not read is pending for names alone" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Lunch with Priya.");
    try insertBareChat(&store, 1);
    try store.markDreamed(.entry, 1);
    try store.markDreamed(.conversation, 1);
    try markAboutRead(&store, "entry", 1);
    try markAboutRead(&store, "conversation", 1);

    // A build with memory off has no names to read, so nothing is pending and
    // the sidebar dot is clear.
    const off = try store.listPendingDream(false);
    defer store.allocator.free(off);
    try std.testing.expectEqual(@as(usize, 0), off.len);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    // A memory build lists both, for the names step only. Their memories are
    // not extracted again.
    const on = try store.listPendingDream(true);
    defer store.allocator.free(on);
    try std.testing.expectEqual(@as(usize, 2), on.len);
    for (on) |item| {
        try std.testing.expect(item.needs_names);
        try std.testing.expect(!item.needs_memory_extraction);
    }
    try std.testing.expectEqual(@as(usize, 2), try store.countPendingDream(true));

    // Reading the names takes a source off the list, in either build.
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})}));
    try std.testing.expectEqual(@as(i64, 1), try scanVersionOf(&store, "entry", 1));
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(true));
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .conversation, 1, "2026-09-01", &.{}));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));
    const done = try store.listPendingDream(true);
    defer store.allocator.free(done);
    try std.testing.expectEqual(@as(usize, 0), done.len);
}

test "a source that an edit changed gets its names read again along with its extraction" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Lunch with Priya.");
    try store.markDreamed(.entry, 1);
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{}));
    try markAboutRead(&store, "entry", 1);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));

    // An edit moves updated_at past the Dream time.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    const on = try store.listPendingDream(true);
    defer store.allocator.free(on);
    try std.testing.expectEqual(@as(usize, 1), on.len);
    try std.testing.expect(on[0].needs_memory_extraction);
    try std.testing.expect(on[0].needs_names);
    try std.testing.expect(on[0].needs_about);

    // Without memory the edit is pending as before, and no names are due.
    const off = try store.listPendingDream(false);
    defer store.allocator.free(off);
    try std.testing.expectEqual(@as(usize, 1), off.len);
    try std.testing.expect(off[0].needs_memory_extraction);
    try std.testing.expect(!off[0].needs_names);
}

test "a source never dreamed needs its names too, and a memory-off Dream leaves the names unread" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Lunch with Priya.");
    const never = try store.listPendingDream(true);
    defer store.allocator.free(never);
    try std.testing.expectEqual(@as(usize, 1), never.len);
    try std.testing.expect(never[0].needs_memory_extraction);
    try std.testing.expect(never[0].needs_names);

    // A build with memory off marks the source dreamed and leaves scan_version.
    try store.markDreamed(.entry, 1);
    try std.testing.expectEqual(@as(i64, 0), try scanVersionOf(&store, "entry", 1));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));
    // So a build that turns memory on without refreshing, as one that finds no
    // saved mode does, still finds the source and reads its names alone.
    const on = try store.listPendingDream(true);
    defer store.allocator.free(on);
    try std.testing.expectEqual(@as(usize, 1), on.len);
    try std.testing.expect(!on[0].needs_memory_extraction);
    try std.testing.expect(on[0].needs_names);
}

test "a memory refresh and Delete all memories put every source back to unread" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Lunch with Priya.");
    try store.markDreamed(.entry, 1);
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    try std.testing.expectEqual(@as(i64, 1), try scanVersionOf(&store, "entry", 1));

    try store.refreshMemoryExtractions();
    try std.testing.expectEqual(@as(i64, -1), try scanVersionOf(&store, "entry", 1));
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(true));

    // The row comes back as 0 when the source is dreamed again.
    try store.markDreamed(.entry, 1);
    try std.testing.expectEqual(@as(i64, 0), try scanVersionOf(&store, "entry", 1));
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{});
    var output: [64]u8 = undefined;
    _ = try store.deleteMemories(&output);
    try std.testing.expectEqual(@as(i64, -1), try scanVersionOf(&store, "entry", 1));
}

test "replaceMentions makes a topic for each new name and records what the source mentions" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Lunch with Priya.");
    const names = [_]topics_mod.FoundName{
        namedTopic("Priya", .person, &.{}),
        namedTopic("Daniel", .person, &.{"Danny"}),
        namedTopic("Austin", .place, &.{}),
        namedTopic("Biscuit", .pet, &.{}),
        namedTopic("Garden Shed", .project, &.{}),
    };
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .entry, 1, "2026-09-01", &names));

    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE origin = 'dream' AND pinned = 0 AND hidden = 0;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 1 AND name = 'Priya' AND kind = 'person';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 3 AND name = 'Austin' AND kind = 'place';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 4 AND name = 'Biscuit' AND kind = 'pet';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 5 AND name = 'Garden Shed' AND kind = 'project';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_alias WHERE topic_id = 2 AND alias = 'Danny' AND origin = 'dream';"));
    try std.testing.expectEqual(@as(i64, 5), try countMentions(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 5), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE mentioned_on = '2026-09-01';"));
    try std.testing.expectEqual(@as(i64, 5), try store.topicLastId());
    try std.testing.expectEqual(@as(i64, 1), try scanVersionOf(&store, "entry", 1));
    // The write dropped what it read.
    try std.testing.expect(store.topic_names == null);
}

test "a name that a topic has by its name or another name is that topic, however it is cased" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Called Mom.");
    try insertWordlessEntry(&store, 2, "Mother's day.");
    try insertWordlessEntry(&store, 3, "Tea with priya.");
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{ namedTopic("Mom", .person, &.{"Mother"}), namedTopic("Priya", .person, &.{}) });
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic;"));

    // "Mother's" is an other name of Mom, and "priya" is Priya in lower case.
    _ = try writeNamesFor(&store, .entry, 2, "2026-09-02", &.{namedTopic("Mother's", .person, &.{})});
    _ = try writeNamesFor(&store, .entry, 3, "2026-09-03", &.{namedTopic("priya", .person, &.{})});
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE topic_id = 2 AND source_id = 3;"));
    // A name that a topic has as another name stands for that topic even when
    // the text names the person by something new, and the old topic stays alone.
    try insertWordlessEntry(&store, 4, "Mom, also Mama.");
    _ = try writeNamesFor(&store, .entry, 4, "2026-09-04", &.{namedTopic("Mama", .person, &.{"Mother"})});
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 4;"));
}

test "a hidden topic is not made again and its mention is not recorded" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Sam came. Priya too.");
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, hidden) VALUES (1, 'person', 'Sam', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Samuel', 'dream');" },
    }) == .ok);

    const names = [_]topics_mod.FoundName{
        namedTopic("Sam", .person, &.{}),
        namedTopic("Samuel", .person, &.{}),
        namedTopic("Sammy", .person, &.{"Samuel"}),
        namedTopic("Priya", .person, &.{}),
    };
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .entry, 1, "2026-09-01", &names));
    // Only Priya is new, and only Priya is mentioned. The hidden topic stays.
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 1 AND hidden = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try countMentions(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try scanVersionOf(&store, "entry", 1));
}

test "reading a source again replaces its mentions and deletes the Dream topics nothing mentions" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Priya and Sam.");
    try insertWordlessEntry(&store, 2, "Priya again.");
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Sam", .person, &.{"Sammy"}) });
    _ = try writeNamesFor(&store, .entry, 2, "2026-09-02", &.{namedTopic("Priya", .person, &.{})});
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic;"));

    // The entry is edited, and now names only Priya.
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    try std.testing.expectEqual(@as(i64, 1), try countMentions(&store, "entry", 1));
    // Sam, whose only mention went, is deleted with his other name.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));
    // Priya keeps her topic and her other source's mention.
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1;"));

    // Naming Sam again makes a new topic, because his id is gone for good.
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Sam", .person, &.{})});
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 3 AND name = 'Sam';"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 2;"));
}

test "a topic that is pinned, hidden, or a person's own stays when nothing mentions it" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Words.");
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (1, 'person', 'Gone', 'dream');" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Goner', 'dream');" },
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, pinned) VALUES (2, 'person', 'Pinned', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, hidden) VALUES (3, 'person', 'Hidden', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (4, 'person', 'Mine', 'user');" },
        .{ .sql = "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (1, 'entry', 1, '2026-09-01'), (2, 'entry', 1, '2026-09-01'), (3, 'entry', 1, '2026-09-01'), (4, 'entry', 1, '2026-09-01');" },
    }) == .ok);

    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{});
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));
    try std.testing.expectEqual(@as(i64, 0), try countMentions(&store, "entry", 1));
}

test "a stale result is dropped and the source stays pending" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Priya.");
    try store.markDreamed(.entry, 1);
    const started = try store.sourceUpdatedAt(.entry, 1);
    defer store.allocator.free(started);

    // A save moves updated_at after the job read it.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    const names = [_]topics_mod.FoundName{namedTopic("Priya", .person, &.{})};
    try std.testing.expectEqual(MentionWrite.stale, try store.replaceMentions(.entry, 1, started, "2026-09-01", &names));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try countMentions(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try scanVersionOf(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 0), try store.topicLastId());

    // With the new time the write goes through. A source that is gone has
    // nothing to write to.
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .entry, 1, "2026-09-01", &names));
    try std.testing.expectEqual(MentionWrite.stale, try store.replaceMentions(.entry, 99, started, "2026-09-01", &names));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
}

test "a stale result leaves the mentions the source already had" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Priya.");
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    const started = try store.sourceUpdatedAt(.entry, 1);
    defer store.allocator.free(started);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(MentionWrite.stale, try store.replaceMentions(.entry, 1, started, "2026-09-01", &.{}));
    try std.testing.expectEqual(@as(i64, 1), try countMentions(&store, "entry", 1));
    try std.testing.expectEqual(@as(i64, 1), try scanVersionOf(&store, "entry", 1));
    // The caller puts the source back to unread, and it is pending again.
    try store.resetScan(.entry, 1);
    try std.testing.expectEqual(@as(i64, 0), try scanVersionOf(&store, "entry", 1));
}

test "one write holds a source that names as many topics as it may" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Many names.");
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var names = std.ArrayList(topics_mod.FoundName).empty;
    for (0..topics_mod.max_names + 10) |index| {
        const name = try std.fmt.allocPrint(a, "Person{d}", .{index});
        const also = try a.alloc([]const u8, 3);
        for (also, 0..) |*alias, alias_index| alias.* = try std.fmt.allocPrint(a, "Nick{d}x{d}", .{ index, alias_index });
        try names.append(a, namedTopic(name, .person, also));
    }
    try std.testing.expectEqual(MentionWrite.written, try writeNamesFor(&store, .entry, 1, "2026-09-01", names.items));
    // The cap is 64 topics, each with its three other names, in one exec.
    try std.testing.expectEqual(@as(i64, topics_mod.max_names), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, topics_mod.max_names * 3), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));
    try std.testing.expectEqual(@as(i64, topics_mod.max_names), try countMentions(&store, "entry", 1));
}

test "the name cache holds every topic, hidden ones too, and is dropped on a write, a delete, and a wipe" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "Priya.");
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, hidden) VALUES (1, 'person', 'Sam', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Sammy', 'dream');" },
        .{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (2, 'person', 'Priya', 'dream');" },
    }) == .ok);
    const cache = try store.topicNames();
    try std.testing.expect(cache.find("sam").?.hidden);
    try std.testing.expectEqual(@as(i64, 1), cache.find("sammy").?.id);
    try std.testing.expect(!cache.find("priya").?.hidden);
    try std.testing.expect(cache.find("nobody") == null);
    try std.testing.expect(store.topic_names != null);

    store.clearTopicNames();
    try std.testing.expect(store.topic_names == null);

    _ = try store.topicNames();
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{});
    try std.testing.expect(store.topic_names == null);

    _ = try store.topicNames();
    var output: [64]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);
    try std.testing.expect(store.topic_names == null);

    _ = try store.topicNames();
    _ = try store.deleteMemories(&output);
    try std.testing.expect(store.topic_names == null);
}

fn insertTopicSources(store: *Store) !void {
    // Priya is in entry 1 and chat 1. Sam is in entry 1 only. Biscuit is in
    // chat 1 only. A pinned topic, Mine, is in both.
    try insertWordlessEntry(store, 1, "Words.");
    try insertWordlessEntry(store, 2, "More words.");
    try insertBareChat(store, 1);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, pinned) VALUES (50, 'person', 'Mine', 'user', 1);" },
        .{ .sql = "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (50, 'entry', 1, '2026-09-01'), (50, 'conversation', 1, '2026-09-01');" },
    }) == .ok);
    _ = try writeNamesFor(store, .entry, 1, "2026-09-01", &.{ namedTopic("Priya", .person, &.{"Pri"}), namedTopic("Sam", .person, &.{}) });
    _ = try writeNamesFor(store, .conversation, 1, "2026-09-02", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Biscuit", .pet, &.{}) });
    // Mine was written over by the two writes above, so put its mentions back.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT OR IGNORE INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (50, 'entry', 1, '2026-09-01'), (50, 'conversation', 1, '2026-09-02');" }}) == .ok);
}

test "deleting an entry deletes its mentions and the Dream topics only it named" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertTopicSources(&store);
    try std.testing.expectEqual(@as(i64, 4), try store.countDataRows("SELECT count(*) AS n FROM topic;"));

    var output: [64]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);
    try std.testing.expectEqual(@as(i64, 0), try countMentions(&store, "entry", 1));
    // Sam, whom only entry 1 named, is gone. Priya is still in chat 1, Biscuit
    // is untouched, and the pinned topic stays.
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Sam';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Priya';"));
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 3), try countMentions(&store, "conversation", 1));
}

test "deleting a chat deletes its mentions and the Dream topics only it named" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertTopicSources(&store);

    var output: [128]u8 = undefined;
    var session: [64]u8 = undefined;
    _ = try store.chatDelete("{\"id\":1}", &output, &session, false);
    try std.testing.expectEqual(@as(i64, 0), try countMentions(&store, "conversation", 1));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Biscuit';"));
    // Priya is still in entry 1, and Sam and the pinned topic are untouched.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Priya';"));
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 3), try countMentions(&store, "entry", 1));
    try std.testing.expect(store.topic_names == null);
}

test "deleting all entries or all chats deletes those mentions and the Dream topics left empty" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertTopicSources(&store);

    var output: [64]u8 = undefined;
    _ = try store.deleteEntries(&output);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE source_type = 'entry';"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Sam';"));
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 3), try store.countDataRows("SELECT count(*) AS n FROM topic_mention WHERE source_type = 'conversation';"));

    _ = try store.deleteConversations(&output);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_mention;"));
    // Only the pinned topic is left.
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Mine';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));
}

test "every bulk delete that takes memories clears the topic tables and keeps the id counter" {
    const wipes = [_]enum { memories, all_data, memory_off }{ .memories, .all_data, .memory_off };
    for (wipes) |wipe| {
        var store = try testEmptyStore();
        defer store.deinit();
        try insertTopicSources(&store);
        const last_id = try store.topicLastId();
        try std.testing.expect(last_id >= 50);
        try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));

        var output: [64]u8 = undefined;
        switch (wipe) {
            .memories => _ = try store.deleteMemories(&output),
            .all_data => _ = try store.deleteAllData(&output),
            .memory_off => try store.disableMemoriesAndChats(),
        }
        // Pinned and hidden topics go too: Delete all memories means all of them.
        try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
        try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_alias;"));
        try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic_mention;"));
        try std.testing.expect(store.topic_names == null);
        // A topic id is never used again, even after a wipe.
        try std.testing.expectEqual(last_id, try store.topicLastId());
    }
}

test "dataCounts counts visible topics as memories" {
    var store = try testEmptyStore();
    defer store.deinit();
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (1, 'person', 'Priya', 'dream');" },
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, hidden) VALUES (2, 'person', 'Sam', 'dream', 1);" },
    }) == .ok);
    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings(
        "{\"entries\":0,\"conversations\":0,\"embeddings\":0,\"memories\":1}",
        try store.dataCounts(&output),
    );
}

test "topic names and other names are stored as ciphertext, matched when decrypted, and walked" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;

    _ = try writeNamesFor(store, .entry, 1, "2026-08-28", &.{
        namedTopic("Priya", .person, &.{"Pri"}),
        namedTopic("Daniel", .person, &.{}),
    });
    // The name and the other name are ciphertext on disk, and each opens only
    // under the label of its own row.
    {
        var rows = TopicNameRows.init(std.testing.allocator);
        defer rows.deinit();
        try std.testing.expect(store.db.query("SELECT id, id AS topic_id, name AS text, hidden FROM topic ORDER BY id;", &.{}, &rows, TopicNameRows.collect) == .ok);
        try std.testing.expectEqual(@as(usize, 2), rows.rows.items.len);
        for (rows.rows.items) |row| {
            try std.testing.expect(vault_mod.Vault.isEncryptedField(row.text));
            try std.testing.expect(std.mem.indexOf(u8, row.text, "Priya") == null);
        }
        var aad_buf: [80]u8 = undefined;
        const opened = try rig.vault.decryptField(std.testing.allocator, vault_mod.aadTopicName(&aad_buf, rows.rows.items[0].id), rows.rows.items[0].text);
        defer std.testing.allocator.free(opened);
        try std.testing.expectEqualStrings("Priya", opened);
        var other_buf: [80]u8 = undefined;
        try std.testing.expectError(error.CorruptField, rig.vault.decryptField(std.testing.allocator, vault_mod.aadTopicName(&other_buf, rows.rows.items[1].id), rows.rows.items[0].text));
        try std.testing.expectError(error.CorruptField, rig.vault.decryptField(std.testing.allocator, vault_mod.aadTopicAlias(&other_buf, rows.rows.items[0].id), rows.rows.items[0].text));
    }
    {
        var rows = TopicNameRows.init(std.testing.allocator);
        defer rows.deinit();
        try std.testing.expect(store.db.query("SELECT id, topic_id, alias AS text, 0 AS hidden FROM topic_alias ORDER BY id;", &.{}, &rows, TopicNameRows.collect) == .ok);
        try std.testing.expectEqual(@as(usize, 1), rows.rows.items.len);
        try std.testing.expect(vault_mod.Vault.isEncryptedField(rows.rows.items[0].text));
    }

    // A later source names the same people. They match through the decrypted
    // names, so no topic is added.
    _ = try writeNamesFor(store, .entry, 2, "2026-08-29", &.{ namedTopic("priya", .person, &.{}), namedTopic("Pri", .person, &.{}) });
    try std.testing.expectEqual(@as(i64, 2), try store.countDataRows("SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 1), try countMentions(store, "entry", 2));

    // The walk takes every topic and other name out of encryption and back in.
    try store.setRowsEncrypted(false);
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Priya';"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM topic_alias WHERE alias = 'Pri';"));
    try std.testing.expect(try store.hasPlaintextProtectedFields());
    try store.setRowsEncrypted(true);
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM topic WHERE name = 'Priya';"));
    store.clearTopicNames();
    const cache = try store.topicNames();
    try std.testing.expect(cache.find("priya") != null);
    try std.testing.expect(cache.find("pri") != null);
}

test "a topic name left in plaintext is found by the encryption check and then encrypted" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;
    try store.setRowsEncrypted(true);
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));

    // A name, and then an other name, written in plaintext.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (1, 'person', 'Priya', 'dream');" }}) == .ok);
    try std.testing.expect(try store.hasPlaintextProtectedFields());
    try store.setRowsEncrypted(true);
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Pri', 'dream');" }}) == .ok);
    try std.testing.expect(try store.hasPlaintextProtectedFields());
    try store.setRowsEncrypted(true);
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));
    const cache = try store.topicNames();
    try std.testing.expectEqual(@as(i64, 1), cache.find("pri").?.id);
}

test "a chat's mentions are dated by its newest User message, or by the day it began" {
    var store = try testEmptyStore();
    defer store.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"First."}},{"type":"message.completed","data":{"message":"A reply."}},{"type":"message.received","data":{"message":"Second."}},{"type":"message.completed","data":{"message":"Another reply."}}]
    ;
    const id = try saveChatEvents(&store, "Dated", events);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE chat_conversation SET created_at = '2026-06-15T12:00:00.000Z' WHERE id = 1;" },
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-06-15T12:00:00.000Z' WHERE seq = 0;" },
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-06-15T12:00:05.000Z' WHERE seq = 1;" },
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-09-02T12:00:00.000Z' WHERE seq = 2;" },
        // Sage's last reply came later still, and does not count.
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-09-20T12:00:00.000Z' WHERE seq = 3;" },
    }) == .ok);
    {
        const loaded = try store.loadConversationText(id);
        defer {
            store.allocator.free(loaded.date);
            store.allocator.free(loaded.mentioned_on);
            store.allocator.free(loaded.user_days);
            store.allocator.free(loaded.text);
            store.allocator.free(loaded.user_text);
            store.allocator.free(loaded.recent);
        }
        var buf: [10]u8 = undefined;
        try std.testing.expectEqualStrings(localDayOfInstant("2026-09-02T12:00:00.000Z", &buf), loaded.mentioned_on);
        var created: [10]u8 = undefined;
        try std.testing.expectEqualStrings(localDayOfInstant("2026-06-15T12:00:00.000Z", &created), loaded.date);
    }

    // Messages with no time, as a chat from before saved_at holds, fall back to
    // the day the chat began.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE chat_event SET saved_at = NULL;" }}) == .ok);
    {
        const loaded = try store.loadConversationText(id);
        defer {
            store.allocator.free(loaded.date);
            store.allocator.free(loaded.mentioned_on);
            store.allocator.free(loaded.user_days);
            store.allocator.free(loaded.text);
            store.allocator.free(loaded.user_text);
            store.allocator.free(loaded.recent);
        }
        try std.testing.expectEqualStrings(loaded.date, loaded.mentioned_on);
    }
}

// --- Lines on topic pages and About you ---

const axes = [4][4]f32{ .{ 1, 0, 0, 0 }, .{ 0, 1, 0, 0 }, .{ 0, 0, 1, 0 }, .{ 0, 0, 0, 1 } };

/// A unit vector along one axis.
fn axis(n: usize) []const f32 {
    return &axes[n];
}

fn topicVersionOf(store: *Store, id: i64) !i64 {
    var sql_buf: [96]u8 = undefined;
    const sql = try std.fmt.bufPrint(&sql_buf, "SELECT version AS n FROM topic WHERE id = {d};", .{id});
    return store.countDataRows(sql);
}

/// What a lines job does: read the source's time and the topic's version, then
/// write.
fn writeLinesFor(store: *Store, topic_id: i64, source: DreamSource, id: i64, candidates: []const LineCandidate) !LineWrite {
    const stamp = try store.sourceUpdatedAt(source, id);
    defer store.allocator.free(stamp);
    const version = try topicVersionOf(store, topic_id);
    return store.replaceLines(.{ .topic = .{ .id = topic_id, .version = version } }, source, id, stamp, candidates);
}

fn writeAboutFor(store: *Store, source: DreamSource, id: i64, candidates: []const LineCandidate) !LineWrite {
    const stamp = try store.sourceUpdatedAt(source, id);
    defer store.allocator.free(stamp);
    return store.replaceLines(.about, source, id, stamp, candidates);
}

fn lineCandidate(text: []const u8, day: []const u8, vector: []const f32) LineCandidate {
    return .{ .text = text, .said_on = day, .vector = vector };
}

fn rowsOf(store: *Store, sql: []const u8) !i64 {
    return store.countDataRows(sql);
}

/// Priya (topic 1) is named by three entries, so she has a page. Each entry has
/// been read by the names step.
fn insertPriyaPage(store: *Store) !void {
    for ([_]i64{ 1, 2, 3 }) |id| {
        try insertWordlessEntry(store, id, "Lunch with Priya.");
        try store.markDreamed(.entry, id);
    }
    _ = try writeNamesFor(store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    _ = try writeNamesFor(store, .entry, 2, "2026-09-02", &.{namedTopic("Priya", .person, &.{})});
    _ = try writeNamesFor(store, .entry, 3, "2026-09-03", &.{namedTopic("Priya", .person, &.{})});
}

test "migration 29 adds the line tables, a lines mark on each mention, and an About you version" {
    var store = try upgradedStoreFrom(28, &.{
        "INSERT INTO topic (id, kind, name, origin) VALUES (1, 'person', 'Priya', 'dream');",
        "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (1, 'entry', 1, '2026-09-01');",
        "INSERT INTO dream_state (source_type, source_id, dreamed_at, scan_version) VALUES ('entry', 1, '2026-09-01T00:00:00.000Z', 1);",
    });
    defer store.deinit();

    for ([_][]const u8{ "topic_line", "topic_line_source", "topic_note" }) |table| {
        var sql_buf: [128]u8 = undefined;
        const sql = try std.fmt.bufPrint(&sql_buf, "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '{s}';", .{table});
        try std.testing.expectEqual(@as(i64, 1), try store.countDataRows(sql));
    }
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'topic_line_source_source';"));
    // What a journal already has is waiting: its mentions have made no lines, and
    // its sources are unread by the About you step.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE lines_at IS NULL;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM dream_state WHERE about_version = 0 AND scan_version = 1;"));

    // A topic takes its lines, and their support, with it. Its note has no key to
    // follow, so Sage deletes that in code.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic_line (id, topic_id, text, origin) VALUES (1, 1, 'Priya is moving.', 'dream');" },
        .{ .sql = "INSERT INTO topic_line (id, topic_id, text, origin) VALUES (2, NULL, 'Likes tea.', 'dream');" },
        .{ .sql = "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES (1, 'entry', 1, '2026-09-01', 'She is moving.');" },
        .{ .sql = "INSERT INTO topic_note (topic_id, note) VALUES (1, 'A note.');" },
    }) == .ok);
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE pinned = 0 AND hidden = 0 AND created_at IS NOT NULL AND updated_at IS NOT NULL AND embedding IS NULL AND origin_text IS NULL;"));
    try std.testing.expect(store.db.exec(&.{.{ .sql = "DELETE FROM topic WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note;"));
}

test "a topic has a page at three sources, or when pinned, and not when hidden" {
    var store = try testEmptyStore();
    defer store.deinit();
    for ([_]i64{ 1, 2, 3, 4 }) |id| {
        try insertWordlessEntry(&store, id, "Words.");
        try store.markDreamed(.entry, id);
        try markAboutRead(&store, "entry", id);
    }
    // Priya: three sources. Sam: two. Lee: one, and pinned. Kim: three, hidden.
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Sam", .person, &.{}), namedTopic("Lee", .person, &.{}), namedTopic("Kim", .person, &.{}) });
    _ = try writeNamesFor(&store, .entry, 2, "2026-09-02", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Sam", .person, &.{}), namedTopic("Kim", .person, &.{}) });
    _ = try writeNamesFor(&store, .entry, 3, "2026-09-03", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Kim", .person, &.{}) });
    for ([_]i64{ 1, 2, 3 }) |id| try markAboutRead(&store, "entry", id);
    // Topic ids follow the first source's order: Priya 1, Sam 2, Lee 3, Kim 4.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE topic SET pinned = 1 WHERE id = 3;" },
        .{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 4;" },
    }) == .ok);

    const due = try store.listPendingLines(true);
    defer store.allocator.free(due);
    // Priya's three mentions, and Lee's one.
    try std.testing.expectEqual(@as(usize, 4), due.len);
    try std.testing.expectEqual(@as(i64, 1), due[0].topic_id);
    try std.testing.expectEqual(@as(i64, 1), due[0].id);
    try std.testing.expectEqual(@as(i64, 3), due[3].topic_id);
    try std.testing.expectEqual(@as(usize, 4), try store.countPendingLines(true));

    // A topic that falls to two sources loses its page, and a pinned topic that is
    // hidden has none either.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "DELETE FROM topic_mention WHERE topic_id = 1 AND source_id = 3;" },
        .{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 3;" },
    }) == .ok);
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingLines(true));

    // A build with memory off has no lines to make.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 0 WHERE id = 3;" }}) == .ok);
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingLines(true));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingLines(false));
    const off = try store.listPendingLines(false);
    defer store.allocator.free(off);
    try std.testing.expectEqual(@as(usize, 0), off.len);
}

test "a mention waits for its source's names, and is read once its lines are written" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    for ([_]i64{ 1, 2, 3 }) |id| try markAboutRead(&store, "entry", id);
    try std.testing.expectEqual(@as(usize, 3), try store.countPendingLines(true));
    // The sidebar count holds the lines too.
    try std.testing.expectEqual(@as(usize, 3), try store.countPendingDream(true));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    // An empty write marks a mention read, so it is not pending for ever.
    try std.testing.expectEqual(LineWrite{ .outcome = .written }, try writeLinesFor(&store, 1, .entry, 1, &.{}));
    try std.testing.expectEqual(@as(usize, 2), try store.countPendingLines(true));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 1 AND lines_at IS NOT NULL;"));

    // A save moves the source past its Dream time, so its mention waits for the
    // names step, which replaces it.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 2;" }}) == .ok);
    const waiting = try store.listPendingLines(true);
    defer store.allocator.free(waiting);
    try std.testing.expectEqual(@as(usize, 1), waiting.len);
    try std.testing.expectEqual(@as(i64, 3), waiting[0].id);
    // The source itself is pending, so the run still has work.
    try std.testing.expectEqual(@as(usize, 2), try store.countPendingDream(true));

    // A mention read before the save is older than it, and waits too.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingLines(true));
}

test "listing the next batch of mentions continues after the last one" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    const first = try store.listPendingLines(true);
    defer store.allocator.free(first);
    try std.testing.expectEqual(@as(usize, 3), first.len);
    const after = try store.listPendingLinesAfter(first[1], true);
    defer store.allocator.free(after);
    try std.testing.expectEqual(@as(usize, 1), after.len);
    try std.testing.expectEqual(@as(i64, 3), after[0].id);
    const none = try store.listPendingLinesAfter(first[2], true);
    defer store.allocator.free(none);
    try std.testing.expectEqual(@as(usize, 0), none.len);
}

test "a source nothing has read for About you is pending for it, and its write marks it read" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "I like tea.");
    try store.markDreamed(.entry, 1);
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{});

    const on = try store.listPendingDream(true);
    defer store.allocator.free(on);
    try std.testing.expectEqual(@as(usize, 1), on.len);
    try std.testing.expect(on[0].needs_about);
    try std.testing.expect(!on[0].needs_names);
    try std.testing.expect(!on[0].needs_memory_extraction);
    try std.testing.expectEqual(@as(usize, 1), try store.countPendingDream(true));
    // No memory, no About you.
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(false));

    const written = try writeAboutFor(&store, .entry, 1, &.{});
    try std.testing.expectEqual(@as(usize, 0), written.inserted);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT about_version AS n FROM dream_state WHERE source_id = 1;"));
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingDream(true));

    // An edit makes the source pending again, for names and About you both.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    const edited = try store.listPendingDream(true);
    defer store.allocator.free(edited);
    try std.testing.expect(edited[0].needs_about and edited[0].needs_names);
}

test "a new line is written with its source and its day, and the same sentence again adds a source" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);

    const first = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya is moving to Austin in June.", "2026-09-01", axis(0))});
    try std.testing.expectEqual(@as(usize, 1), first.inserted);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE topic_id = 1 AND origin = 'dream' AND pinned = 0 AND hidden = 0 AND embedding IS NOT NULL;"));
    // The sentence is the line and the quote kept with its source, the same words.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line, topic_line_source WHERE topic_line.id = 1 AND topic_line.text = topic_line_source.quote AND topic_line_source.line_id = 1 AND source_type = 'entry' AND source_id = 1 AND said_on = '2026-09-01' AND quote = 'Priya is moving to Austin in June.';"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 1 AND lines_at IS NOT NULL;"));

    // A second source writes the same sentence, in other letters and marks: one
    // line, two sources, each with its own day.
    const second = try writeLinesFor(&store, 1, .entry, 2, &.{lineCandidate("priya is MOVING to Austin in June", "2026-09-02", axis(1))});
    try std.testing.expectEqual(@as(usize, 0), second.inserted);
    try std.testing.expectEqual(@as(usize, 1), second.supported);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 1 AND source_id = 2 AND said_on = '2026-09-02';"));
    // The line keeps the first sentence as it was written.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND text = 'Priya is moving to Austin in June.';"));

    // A sentence that says it in other words is a line of its own, however close
    // its vector is.
    const third = try writeLinesFor(&store, 1, .entry, 3, &.{lineCandidate("Priya will live in Austin from June.", "2026-09-03", axis(0))});
    try std.testing.expectEqual(@as(usize, 1), third.inserted);
    try std.testing.expectEqual(@as(usize, 0), third.supported);
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
}

test "a sentence that repeats a hidden line or an edited line's first sentence is not written" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{
        lineCandidate("Priya hates cilantro.", "2026-09-01", axis(1)),
        lineCandidate("Priya runs a bakery.", "2026-09-01", axis(2)),
    });
    // The person hides the first line, and edits the second.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_line SET hidden = 1 WHERE id = 1;" }}) == .ok);
    var output: [512]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":2,\"text\":\"Priya owns the corner bakery.\"}]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2 AND pinned = 1 AND origin = 'dream' AND origin_text IS NOT NULL;"));

    // Another source writes the first again, in other letters, and the second in
    // Dream's own first words. A sentence that only means the same is new.
    const written = try writeLinesFor(&store, 1, .entry, 2, &.{
        lineCandidate("PRIYA hates cilantro", "2026-09-02", axis(1)),
        lineCandidate("Priya runs a bakery!", "2026-09-02", axis(2)),
        lineCandidate("Priya dislikes cilantro.", "2026-09-02", axis(1)),
    });
    try std.testing.expectEqual(@as(usize, 1), written.inserted);
    // The edited line takes the second source as support. The hidden one gets none.
    try std.testing.expectEqual(@as(usize, 1), written.supported);
    try std.testing.expectEqual(@as(i64, 3), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 1 AND source_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 2 AND source_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 3 AND text = 'Priya dislikes cilantro.';"));
}

test "writing a source's lines again replaces its support and deletes the lines nothing supports" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{
        lineCandidate("Priya runs a bakery.", "2026-09-01", axis(2)),
        lineCandidate("Priya lives in Austin.", "2026-09-01", axis(1)),
    });
    // Reading the source again says only one of them.
    const second = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya lives in Austin.", "2026-09-01", axis(1))});
    try std.testing.expectEqual(@as(usize, 0), second.inserted);
    try std.testing.expectEqual(@as(usize, 1), second.supported);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    // The line it still says is the same line, not a copy.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2;"));
}

test "reading a source's names again removes only its support, and keeps pinned, yours, and hidden lines" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    try std.testing.expect(store.db.exec(&.{
        // L1 is said by entries 1 and 2, L2 by entry 1 alone, L3 is pinned and
        // said by entry 1 alone, L4 is hidden, L5 is yours, and L6 is About you.
        .{ .sql = "INSERT INTO topic_line (id, topic_id, text, origin, pinned, hidden) VALUES (1, 1, 'One.', 'dream', 0, 0), (2, 1, 'Two.', 'dream', 0, 0), (3, 1, 'Three.', 'dream', 1, 0), (4, 1, 'Four.', 'dream', 0, 1), (5, 1, 'Five.', 'user', 1, 0), (6, NULL, 'Six.', 'dream', 0, 0);" },
        .{ .sql = "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES (1, 'entry', 1, '2026-09-01', 'q'), (1, 'entry', 2, '2026-09-02', 'q'), (2, 'entry', 1, '2026-09-01', 'q'), (3, 'entry', 1, '2026-09-01', 'q'), (4, 'entry', 1, '2026-09-01', 'q'), (6, 'entry', 1, '2026-09-01', 'q'), (6, 'entry', 2, '2026-09-02', 'q');" },
    }) == .ok);

    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    // Entry 1's support is gone from every topic's page. L2 had nobody else and goes.
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_id = 1 AND line_id <> 6;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2;"));
    for ([_]i64{ 1, 3, 4, 5, 6 }) |id| {
        var sql_buf: [96]u8 = undefined;
        const sql = try std.fmt.bufPrint(&sql_buf, "SELECT count(*) AS n FROM topic_line WHERE id = {d};", .{id});
        try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, sql));
    }
    // Entry 2's support stays, and the mention is read for lines again.
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_id = 2;"));
    // What entry 1 says about you is the About you step's, and stays.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_id = 1 AND line_id = 6;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 1 AND lines_at IS NULL;"));
}

test "a lines write is dropped when the source, the topic, or the mention changed since the job began" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    const candidates = [_]LineCandidate{lineCandidate("Priya runs a bakery.", "2026-09-01", axis(2))};

    const stamp = try store.sourceUpdatedAt(.entry, 1);
    defer store.allocator.free(stamp);
    const version = try topicVersionOf(&store, 1);

    // The source was saved while the model read.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.{ .topic = .{ .id = 1, .version = version } }, .entry, 1, stamp, &candidates));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 1 AND lines_at IS NULL;"));

    // The topic was edited, which bumps its version.
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"note\":\"A note.\"}", &output);
    try std.testing.expect(try topicVersionOf(&store, 1) > version);
    const stamp2 = try store.sourceUpdatedAt(.entry, 2);
    defer store.allocator.free(stamp2);
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.{ .topic = .{ .id = 1, .version = version } }, .entry, 2, stamp2, &candidates));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));

    // With the version it has now, the write goes through.
    const current = try topicVersionOf(&store, 1);
    try std.testing.expectEqual(@as(usize, 1), (try store.replaceLines(.{ .topic = .{ .id = 1, .version = current } }, .entry, 2, stamp2, &candidates)).inserted);

    // A hidden topic, or a mention that is gone, drops it too.
    const stamp3 = try store.sourceUpdatedAt(.entry, 3);
    defer store.allocator.free(stamp3);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "DELETE FROM topic_mention WHERE topic_id = 1 AND source_id = 3;" }}) == .ok);
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.{ .topic = .{ .id = 1, .version = current } }, .entry, 3, stamp3, &candidates));
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 1;" }}) == .ok);
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.{ .topic = .{ .id = 1, .version = current } }, .entry, 2, stamp2, &candidates));
    // A source that is gone drops it as well, for About you too.
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.about, .entry, 99, stamp2, &candidates));
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.about, .entry, 1, stamp, &candidates));
}

test "About you lines are written under no topic as suggestions, and reach the page only once added" {
    var store = try testEmptyStore();
    defer store.deinit();
    for ([_]i64{ 1, 2 }) |id| {
        try insertWordlessEntry(&store, id, "I like tea.");
        try store.markDreamed(.entry, id);
    }
    const first = try writeAboutFor(&store, .entry, 1, &.{
        lineCandidate("I like tea.", "2026-09-01", axis(0)),
        lineCandidate("I run every morning.", "2026-09-01", axis(2)),
    });
    try std.testing.expectEqual(@as(usize, 2), first.inserted);
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE topic_id IS NULL AND origin = 'dream' AND pinned = 0 AND hidden = 0;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT about_version AS n FROM dream_state WHERE source_id = 1;"));

    // A suggestion nobody added is not on the page, however many sources say it.
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqual(@as(usize, 0), (try store.topicPageText(arena.allocator(), null)).len);
    const second = try writeAboutFor(&store, .entry, 2, &.{lineCandidate("I like tea!", "2026-09-05", axis(0))});
    try std.testing.expectEqual(@as(usize, 0), second.inserted);
    try std.testing.expectEqual(@as(usize, 1), second.supported);
    try std.testing.expectEqual(@as(usize, 0), (try store.topicPageText(arena.allocator(), null)).len);

    var output: [4096]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try store.writeAboutJson(&writer);
    try std.testing.expectEqualStrings("{\"text\":\"\"}", writer.buffered());

    // Adding the first suggestion puts it on the page, with the day it was written
    // and how many sources say it.
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[1]}", &output);
    const page = try store.topicPageText(arena.allocator(), null);
    try std.testing.expectEqualStrings("written 2026-09-05: I like tea. (in 2 sources)", page);
    writer = std.Io.Writer.fixed(&output);
    try store.writeAboutJson(&writer);
    try std.testing.expectEqualStrings("{\"text\":\"written 2026-09-05: I like tea. (in 2 sources)\"}", writer.buffered());
}

test "a topic's page text is built from its lines, newest first, and ends with your note" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya runs a bakery.", "2026-09-01", axis(2))});
    _ = try writeLinesFor(&store, 1, .entry, 3, &.{lineCandidate("Priya moved to Austin last summer.", "2026-09-03", axis(3))});
    var output: [1024]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"note\":\"Ask about the bakery.\",\"addLines\":[\"Her birthday is in May.\"]}", &output);
    // A hidden line never shows, and a sentence that two sources say shows that.
    _ = try writeLinesFor(&store, 1, .entry, 2, &.{lineCandidate("Priya hates cilantro.", "2026-09-02", axis(1))});
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_line SET hidden = 1 WHERE text = 'Priya hates cilantro.';" }}) == .ok);
    _ = try writeLinesFor(&store, 1, .entry, 3, &.{
        lineCandidate("Priya moved to Austin last summer.", "2026-09-03", axis(3)),
        lineCandidate("Priya runs a bakery!", "2026-09-03", axis(2)),
    });

    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const page = try store.topicPageText(arena.allocator(), 1);
    // The line you wrote is dated by the day it was saved, which is today, so it
    // is first. The text only needs its own wording.
    try std.testing.expect(std.mem.indexOf(u8, page, ": Her birthday is in May.") != null);
    try std.testing.expect(std.mem.indexOf(u8, page, "by you") == null);
    const austin = std.mem.indexOf(u8, page, "written 2026-09-03: Priya moved to Austin last summer.\n").?;
    const bakery = std.mem.indexOf(u8, page, "written 2026-09-03: Priya runs a bakery. (in 2 sources)").?;
    try std.testing.expect(bakery < austin);
    try std.testing.expect(std.mem.indexOf(u8, page, "cilantro") == null);
    try std.testing.expect(std.mem.endsWith(u8, page, "\n\nYour notes:\nAsk about the bakery."));
}

/// Three entries and a chat that name Priya, and lines, support, and notes on her
/// page and on About you.
fn insertLineFixture(store: *Store) !void {
    for ([_]i64{ 1, 2, 3 }) |id| {
        try insertWordlessEntry(store, id, "Lunch with Priya.");
        try store.markDreamed(.entry, id);
    }
    try insertBareChat(store, 1);
    try store.markDreamed(.conversation, 1);
    const priya = [_]topics_mod.FoundName{namedTopic("Priya", .person, &.{})};
    _ = try writeNamesFor(store, .entry, 1, "2026-09-01", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Sam", .person, &.{}), namedTopic("Lee", .person, &.{}), namedTopic("Kim", .person, &.{}) });
    _ = try writeNamesFor(store, .entry, 2, "2026-09-02", &priya);
    _ = try writeNamesFor(store, .entry, 3, "2026-09-03", &priya);
    _ = try writeNamesFor(store, .conversation, 1, "2026-09-04", &priya);
    // Priya is topic 1, Sam 2, Lee 3, and Kim 4. Lee has a line you wrote, and Kim
    // has a note.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic_line (id, topic_id, text, origin, pinned, hidden) VALUES " ++
            "(1, 1, 'Said by an entry and a chat.', 'dream', 0, 0), (2, 1, 'Said by entry 2.', 'dream', 0, 0), " ++
            "(3, NULL, 'About you, said by entry 1.', 'dream', 0, 0), (4, 1, 'Pinned, said by entry 1.', 'dream', 1, 0), " ++
            "(5, 2, 'Sam, said by entry 1.', 'dream', 0, 0), (6, 3, 'Written by you.', 'user', 1, 0);" },
        .{ .sql = "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES " ++
            "(1, 'entry', 1, '2026-09-01', 'q'), (1, 'conversation', 1, '2026-09-04', 'q'), (2, 'entry', 2, '2026-09-02', 'q'), " ++
            "(3, 'entry', 1, '2026-09-01', 'q'), (4, 'entry', 1, '2026-09-01', 'q'), (5, 'entry', 1, '2026-09-01', 'q');" },
        .{ .sql = "INSERT INTO topic_note (topic_id, note) VALUES (0, 'About me.'), (1, 'About Priya.'), (4, 'About Kim.');" },
    }) == .ok);
}

fn countLineTables(store: *Store) ![4]i64 {
    return .{
        try rowsOf(store, "SELECT count(*) AS n FROM topic_line;"),
        try rowsOf(store, "SELECT count(*) AS n FROM topic_line_source;"),
        try rowsOf(store, "SELECT count(*) AS n FROM topic_note;"),
        try rowsOf(store, "SELECT count(*) AS n FROM topic;"),
    };
}

fn expectLineExists(store: *Store, id: i64, exists: bool) !void {
    var sql_buf: [96]u8 = undefined;
    const sql = try std.fmt.bufPrint(&sql_buf, "SELECT count(*) AS n FROM topic_line WHERE id = {d};", .{id});
    try std.testing.expectEqual(@as(i64, @intFromBool(exists)), try rowsOf(store, sql));
}

test "deleting an entry deletes the lines only it supports, and a topic left with nothing" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertLineFixture(&store);
    var output: [256]u8 = undefined;
    _ = try store.delete("{\"id\":1}", &output);

    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_type = 'entry' AND source_id = 1;"));
    // Said by a chat as well, said by another entry, and pinned, so they stay.
    try expectLineExists(&store, 1, true);
    try expectLineExists(&store, 2, true);
    try expectLineExists(&store, 4, true);
    // Only entry 1 said these.
    try expectLineExists(&store, 3, false);
    try expectLineExists(&store, 5, false);
    // Sam was named by entry 1 alone, so he goes with his line. Lee has a line of
    // yours and Kim has a note, so they stay. Priya has three more sources.
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 2;"));
    try expectLineExists(&store, 6, true);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 3;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 4;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note WHERE topic_id = 4;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1;"));
    // About you's note has no topic, and stays.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note WHERE topic_id = 0;"));
}

test "deleting a chat deletes its support" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertLineFixture(&store);
    var output: [256]u8 = undefined;
    var session_buf: [64]u8 = undefined;
    _ = try store.chatDelete("{\"id\":1}", &output, &session_buf, false);
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_type = 'conversation';"));
    // Line 1 keeps entry 1.
    try expectLineExists(&store, 1, true);
    try std.testing.expectEqual(@as(i64, 5), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source;"));
}

test "deleting every entry, or every chat, deletes the support they gave" {
    {
        var store = try testEmptyStore();
        defer store.deinit();
        try insertLineFixture(&store);
        var output: [256]u8 = undefined;
        _ = try store.deleteEntries(&output);
        try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_type = 'entry';"));
        // The chat's support stays, with its line. The lines only entries said go,
        // and the pinned and yours stay.
        try expectLineExists(&store, 1, true);
        try expectLineExists(&store, 2, false);
        try expectLineExists(&store, 3, false);
        try expectLineExists(&store, 4, true);
        try expectLineExists(&store, 5, false);
        try expectLineExists(&store, 6, true);
        // Priya is still named by the chat.
        try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1;"));
        try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note WHERE topic_id = 1;"));
    }
    {
        var store = try testEmptyStore();
        defer store.deinit();
        try insertLineFixture(&store);
        var output: [256]u8 = undefined;
        _ = try store.deleteConversations(&output);
        try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_type = 'conversation';"));
        try expectLineExists(&store, 1, true);
        try std.testing.expectEqual(@as(i64, 5), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source;"));
    }
}

test "deleting every memory, every piece of data, or turning memory off clears every line table" {
    const Wipe = enum { memories, all, memory_off };
    for ([_]Wipe{ .memories, .all, .memory_off }) |wipe| {
        var store = try testEmptyStore();
        defer store.deinit();
        try insertLineFixture(&store);
        var output: [256]u8 = undefined;
        switch (wipe) {
            .memories => _ = try store.deleteMemories(&output),
            .all => _ = try store.deleteAllData(&output),
            .memory_off => try store.disableMemoriesAndChats(),
        }
        const left = try countLineTables(&store);
        try std.testing.expectEqual([4]i64{ 0, 0, 0, 0 }, left);
        try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention;"));
    }
}

test "a chat's User messages are dated for the lines they hold" {
    var store = try testEmptyStore();
    defer store.deinit();
    const events =
        \\[{"type":"message.received","data":{"message":"Priya got a dog."}},{"type":"message.completed","data":{"message":"A reply."}},{"type":"message.received","data":{"message":"Priya moved."}},{"type":"message.received","data":{"message":"Priya is fine."}}]
    ;
    const id = try saveChatEvents(&store, "Dated", events);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE chat_conversation SET created_at = '2026-06-15T12:00:00.000Z' WHERE id = 1;" },
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-06-15T12:00:00.000Z' WHERE seq = 0;" },
        .{ .sql = "UPDATE chat_event SET saved_at = '2026-09-02T12:00:00.000Z' WHERE seq = 2;" },
        // The third message has no time of its own.
        .{ .sql = "UPDATE chat_event SET saved_at = '' WHERE seq = 3;" },
    }) == .ok);
    const loaded = try store.loadConversationText(id);
    defer {
        store.allocator.free(loaded.date);
        store.allocator.free(loaded.mentioned_on);
        store.allocator.free(loaded.user_days);
        store.allocator.free(loaded.text);
        store.allocator.free(loaded.user_text);
        store.allocator.free(loaded.recent);
    }
    try std.testing.expectEqual(@as(usize, 3), loaded.user_days.len);
    var buf: [10]u8 = undefined;
    try std.testing.expectEqualStrings(localDayOfInstant("2026-06-15T12:00:00.000Z", &buf), &loaded.user_days[0].day);
    var buf2: [10]u8 = undefined;
    try std.testing.expectEqualStrings(localDayOfInstant("2026-09-02T12:00:00.000Z", &buf2), &loaded.user_days[1].day);
    // A message with no time takes the day the mention is dated.
    try std.testing.expectEqualStrings(loaded.mentioned_on, &loaded.user_days[2].day);
    // Each span ends where its message does, and the last ends the text.
    try std.testing.expectEqual(loaded.user_text.len, loaded.user_days[2].end);
    try std.testing.expect(loaded.user_days[0].end < loaded.user_days[1].end);
    try std.testing.expect(std.mem.startsWith(u8, loaded.user_text[loaded.user_days[0].end..], "\n\nUser: Priya moved."));
}

// --- What the Memories screen reads and writes ---

fn parseJson(bytes: []const u8) !std.json.Parsed(std.json.Value) {
    return std.json.parseFromSlice(std.json.Value, std.testing.allocator, bytes, .{});
}

fn jsonGet(value: std.json.Value, key: []const u8) std.json.Value {
    return value.object.get(key).?;
}

fn topicRow(root: std.json.Value, id: i64) ?std.json.Value {
    for (jsonGet(root, "topics").array.items) |item| {
        if (jsonGet(item, "id").integer == id) return item;
    }
    return null;
}

test "memory.topics lists every topic, hidden ones too, with what the screen needs" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya runs a bakery.", "2026-09-01", axis(1))});
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, hidden) VALUES (7, 'place', 'Austin', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Pri', 'dream');" },
    }) == .ok);

    var output: [8192]u8 = undefined;
    const json = try store.topicsList(&output);
    var parsed = try parseJson(json);
    defer parsed.deinit();
    try std.testing.expectEqual(@as(usize, 2), jsonGet(parsed.value, "topics").array.items.len);
    try std.testing.expectEqual(false, jsonGet(parsed.value, "truncated").bool);

    const priya = topicRow(parsed.value, 1).?;
    try std.testing.expectEqualStrings("person", jsonGet(priya, "kind").string);
    try std.testing.expectEqualStrings("Priya", jsonGet(priya, "name").string);
    try std.testing.expectEqualStrings("Pri", jsonGet(priya, "otherNames").array.items[0].string);
    try std.testing.expectEqual(false, jsonGet(priya, "pinned").bool);
    try std.testing.expectEqual(false, jsonGet(priya, "hidden").bool);
    try std.testing.expectEqualStrings("dream", jsonGet(priya, "origin").string);
    try std.testing.expectEqual(@as(i64, 3), jsonGet(priya, "sourceCount").integer);
    try std.testing.expectEqualStrings("2026-09-03", jsonGet(priya, "lastMentionedOn").string);
    try std.testing.expectEqual(true, jsonGet(priya, "hasPage").bool);
    try std.testing.expectEqualStrings("Priya runs a bakery.", jsonGet(priya, "firstLine").string);

    const austin = topicRow(parsed.value, 7).?;
    try std.testing.expectEqual(true, jsonGet(austin, "hidden").bool);
    try std.testing.expectEqual(false, jsonGet(austin, "hasPage").bool);
    try std.testing.expectEqual(@as(i64, 0), jsonGet(austin, "sourceCount").integer);
    try std.testing.expect(jsonGet(austin, "lastMentionedOn") == .null);
    try std.testing.expect(jsonGet(austin, "firstLine") == .null);
    // The topic with a mention comes first.
    try std.testing.expectEqual(@as(i64, 1), jsonGet(jsonGet(parsed.value, "topics").array.items[0], "id").integer);

    // The newest line is the first line, by the day a source said it.
    _ = try writeLinesFor(&store, 1, .entry, 3, &.{lineCandidate("Priya moved to Austin.", "2026-09-03", axis(2))});
    const again = try store.topicsList(&output);
    var parsed_again = try parseJson(again);
    defer parsed_again.deinit();
    try std.testing.expectEqualStrings("Priya moved to Austin.", jsonGet(topicRow(parsed_again.value, 1).?, "firstLine").string);

    // A list too long for the answer stops, and says so.
    var tiny: [200]u8 = undefined;
    const cut = try store.topicsList(&tiny);
    var parsed_cut = try parseJson(cut);
    defer parsed_cut.deinit();
    try std.testing.expectEqual(true, jsonGet(parsed_cut.value, "truncated").bool);
}

test "memory.topic gives a topic's lines with the sources that say them, its note, and its page" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya runs a bakery.", "2026-09-01", axis(1))});
    _ = try writeLinesFor(&store, 1, .entry, 2, &.{lineCandidate("Priya runs a bakery!", "2026-09-02", axis(1))});
    var output: [8192]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"note\":\"Ask about it.\",\"pinned\":true}", &output);

    const json = try store.topicDetail("{\"id\":1}", &output);
    var parsed = try parseJson(json);
    defer parsed.deinit();
    const root = parsed.value;
    try std.testing.expectEqual(@as(i64, 1), jsonGet(root, "id").integer);
    try std.testing.expectEqualStrings("person", jsonGet(root, "kind").string);
    try std.testing.expectEqualStrings("Priya", jsonGet(root, "name").string);
    try std.testing.expectEqual(true, jsonGet(root, "pinned").bool);
    try std.testing.expectEqualStrings("Ask about it.", jsonGet(root, "note").string);
    try std.testing.expectEqual(@as(usize, 1), jsonGet(root, "lines").array.items.len);
    const line = jsonGet(root, "lines").array.items[0];
    try std.testing.expectEqualStrings("Priya runs a bakery.", jsonGet(line, "text").string);
    try std.testing.expectEqual(false, jsonGet(line, "pinned").bool);
    try std.testing.expectEqual(false, jsonGet(line, "hidden").bool);
    try std.testing.expectEqualStrings("dream", jsonGet(line, "origin").string);
    try std.testing.expectEqual(@as(i64, 2), jsonGet(line, "sourceCount").integer);
    const sources = jsonGet(line, "sources").array.items;
    try std.testing.expectEqual(@as(usize, 2), sources.len);
    // Newest first.
    try std.testing.expectEqualStrings("entry", jsonGet(sources[0], "type").string);
    try std.testing.expectEqual(@as(i64, 2), jsonGet(sources[0], "id").integer);
    try std.testing.expectEqualStrings("2026-09-02", jsonGet(sources[0], "saidOn").string);
    // The line is the sentence, so a source has no quote of its own to show.
    try std.testing.expect(sources[0].object.get("quote") == null);
    try std.testing.expectEqualStrings("Entry", jsonGet(sources[0], "title").string);
    // Only About you says which lines are suggestions.
    try std.testing.expect(line.object.get("suggested") == null);
    try std.testing.expect(std.mem.indexOf(u8, jsonGet(root, "pageText").string, "written 2026-09-02: Priya runs a bakery. (in 2 sources)") != null);
    try std.testing.expect(std.mem.endsWith(u8, jsonGet(root, "pageText").string, "Your notes:\nAsk about it."));

    // A chat source says `chat`, with the chat's title.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (4, 'A chat title', '');" },
        .{ .sql = "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES (1, 'conversation', 4, '2026-09-09', 'In a chat.');" },
    }) == .ok);
    const with_chat = try store.topicDetail("{\"id\":1}", &output);
    var parsed_chat = try parseJson(with_chat);
    defer parsed_chat.deinit();
    const chat_source = jsonGet(jsonGet(parsed_chat.value, "lines").array.items[0], "sources").array.items[0];
    try std.testing.expectEqualStrings("chat", jsonGet(chat_source, "type").string);
    try std.testing.expectEqualStrings("A chat title", jsonGet(chat_source, "title").string);

    try std.testing.expectError(error.NotFound, store.topicDetail("{\"id\":99}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicDetail("{}", &output));
}

test "memory.topic with id 0 is About you, with no kind, and marks each suggestion" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "I like tea.");
    _ = try writeAboutFor(&store, .entry, 1, &.{
        lineCandidate("I like tea.", "2026-09-01", axis(1)),
        lineCandidate("I run every morning.", "2026-09-01", axis(2)),
        lineCandidate("I live in Lisbon.", "2026-09-01", axis(3)),
        lineCandidate("I hate coffee.", "2026-09-01", axis(0)),
    });
    var output: [8192]u8 = undefined;
    // Line 2 is added, line 3 is dismissed, and one line is yours.
    _ = try store.topicSave("{\"id\":0,\"note\":\"Mine.\",\"addLines\":[\"Plays the cello.\"],\"pinLines\":[2],\"hideLines\":[3],\"name\":\"ignored\"}", &output);
    const json = try store.topicDetail("{\"id\":0}", &output);
    var parsed = try parseJson(json);
    defer parsed.deinit();
    const root = parsed.value;
    try std.testing.expectEqual(@as(i64, 0), jsonGet(root, "id").integer);
    try std.testing.expect(jsonGet(root, "kind") == .null);
    try std.testing.expectEqualStrings("About you", jsonGet(root, "name").string);
    try std.testing.expectEqualStrings("Mine.", jsonGet(root, "note").string);
    const lines = jsonGet(root, "lines").array.items;
    try std.testing.expectEqual(@as(usize, 5), lines.len);
    for (lines) |line| {
        const text = jsonGet(line, "text").string;
        const suggested = jsonGet(line, "suggested").bool;
        // A suggestion is Dream's, not added, and not dismissed.
        const expected = std.mem.eql(u8, text, "I like tea.") or std.mem.eql(u8, text, "I hate coffee.");
        try std.testing.expectEqual(expected, suggested);
    }
    // The lines Chat reads come first, then the suggestions, then what was dismissed.
    try std.testing.expectEqual(false, jsonGet(lines[0], "suggested").bool);
    try std.testing.expectEqual(false, jsonGet(lines[1], "suggested").bool);
    try std.testing.expectEqual(true, jsonGet(lines[2], "suggested").bool);
    try std.testing.expectEqual(true, jsonGet(lines[3], "suggested").bool);
    try std.testing.expectEqual(true, jsonGet(lines[4], "hidden").bool);
    // Chat reads only the line you wrote and the one you added.
    const page = jsonGet(root, "pageText").string;
    try std.testing.expect(std.mem.indexOf(u8, page, "Plays the cello.") != null);
    try std.testing.expect(std.mem.indexOf(u8, page, "I run every morning.") != null);
    try std.testing.expect(std.mem.indexOf(u8, page, "I like tea.") == null);
    try std.testing.expect(std.mem.indexOf(u8, page, "I hate coffee.") == null);
    try std.testing.expect(std.mem.indexOf(u8, page, "I live in Lisbon.") == null);
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic;"));
}

test "memory.topic stops before a page with many long source titles would not fit in one answer" {
    var store = try testEmptyStore();
    defer store.deinit();
    // 300 lines, each with 20 sources whose titles are 300 bytes: about 2 MB of
    // titles, which a bridge answer of 1 MiB cannot hold.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, pinned) VALUES (1, 'person', 'Priya', 'user', 1);" },
        .{ .sql = "WITH RECURSIVE m(j) AS (SELECT 1 UNION ALL SELECT j + 1 FROM m WHERE j < 20) " ++
            "INSERT INTO journal_entry (id, entry_date, title, body, word_count, updated_at) " ++
            "SELECT j, '2026-09-01', replace(hex(zeroblob(150)), '00', 'ab'), 'Body.', 0, '2026-09-01T10:00:00.000Z' FROM m;" },
        .{ .sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300) " ++
            "INSERT INTO topic_line (id, topic_id, text, origin) SELECT i, 1, 'Priya said a thing ' || i || '.', 'dream' FROM n;" },
        .{ .sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300), " ++
            "m(j) AS (SELECT 1 UNION ALL SELECT j + 1 FROM m WHERE j < 20) " ++
            "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) " ++
            "SELECT i, 'entry', j, '2026-09-' || printf('%02d', 1 + (i % 28)), 'Priya said a thing.' FROM n, m;" },
    }) == .ok);
    const output = try std.testing.allocator.alloc(u8, 1024 * 1024);
    defer std.testing.allocator.free(output);
    const json = try store.topicDetail("{\"id\":1}", output);
    var parsed = try parseJson(json);
    defer parsed.deinit();
    const root = parsed.value;
    try std.testing.expectEqual(true, jsonGet(root, "truncated").bool);
    const shown = jsonGet(root, "lines").array.items.len;
    try std.testing.expect(shown > 0 and shown < 300);
    try std.testing.expect(jsonGet(root, "pageText").string.len > 0);

    // A page that fits says so.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "DELETE FROM topic_line WHERE id > 1;" }}) == .ok);
    var whole = try parseJson(try store.topicDetail("{\"id\":1}", output));
    defer whole.deinit();
    try std.testing.expectEqual(false, jsonGet(whole.value, "truncated").bool);
    try std.testing.expectEqual(@as(usize, 1), jsonGet(whole.value, "lines").array.items.len);
}

test "memory.topicSave makes a topic of yours, and refuses a name another topic has" {
    var store = try testEmptyStore();
    defer store.deinit();
    var output: [256]u8 = undefined;
    const made = try store.topicSave("{\"name\":\"  Mom's \",\"kind\":\"Person\",\"otherNames\":[\"Mother\",\"mother\",\"Mama\"],\"note\":\"Call on Sundays.\"}", &output);
    try std.testing.expectEqualStrings("{\"ok\":true,\"id\":1}", made);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1 AND name = 'Mom' AND kind = 'person' AND origin = 'user' AND pinned = 1 AND hidden = 0 AND version = 1;"));
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_alias WHERE topic_id = 1 AND origin = 'user';"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note WHERE topic_id = 1;"));

    // The name is taken, by its name or by another name, in any case.
    try std.testing.expectError(error.NameTaken, store.topicSave("{\"name\":\"mom\",\"kind\":\"person\"}", &output));
    try std.testing.expectError(error.NameTaken, store.topicSave("{\"name\":\"MAMA\",\"kind\":\"pet\"}", &output));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic;"));
    // A topic needs a name and a kind, and an id that exists.
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"name\":\"Sam\"}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"name\":\"Sam\",\"kind\":\"company\"}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"kind\":\"person\"}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("[]", &output));
    try std.testing.expectError(error.NotFound, store.topicSave("{\"id\":9,\"pinned\":true}", &output));

    // The next topic is the next id, and a topic that is deleted leaves its id behind.
    const second = try store.topicSave("{\"name\":\"Sam\",\"kind\":\"pet\"}", &output);
    try std.testing.expectEqualStrings("{\"ok\":true,\"id\":2}", second);
    _ = try store.topicDelete("{\"id\":2}", &output);
    const third = try store.topicSave("{\"name\":\"Lee\",\"kind\":\"person\"}", &output);
    try std.testing.expectEqualStrings("{\"ok\":true,\"id\":3}", third);
}

test "memory.topicSave changes a topic's fields, other names, and note in one call and bumps its version" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    var output: [256]u8 = undefined;
    const version = try topicVersionOf(&store, 1);

    _ = try store.topicSave("{\"id\":1,\"name\":\"Priya Raman\",\"kind\":\"pet\",\"pinned\":true,\"hidden\":false,\"otherNames\":[\"Pri\"],\"note\":\"A note.\"}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1 AND name = 'Priya Raman' AND kind = 'pet' AND pinned = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_alias WHERE topic_id = 1 AND alias = 'Pri';"));
    try std.testing.expectEqual(version + 1, try topicVersionOf(&store, 1));
    // Dream finds the topic by its new name, and by its old one no more.
    try std.testing.expect(store.topic_names == null);
    const cache = try store.topicNames();
    try std.testing.expectEqual(@as(i64, 1), cache.find("priya raman").?.id);
    try std.testing.expect(cache.find("priya") == null);

    // The whole list of other names is replaced, and an empty note deletes the note.
    _ = try store.topicSave("{\"id\":1,\"otherNames\":[],\"note\":\"  \"}", &output);
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_alias;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note;"));
    try std.testing.expectEqual(version + 2, try topicVersionOf(&store, 1));

    // Hiding and unhiding are saves too.
    _ = try store.topicSave("{\"id\":1,\"hidden\":true}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1 AND hidden = 1;"));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"id\":1,\"pinned\":\"yes\"}", &output));
}

test "memory.topicSave edits, hides, shows, and adds lines" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{
        lineCandidate("Priya runs a bakery.", "2026-09-01", axis(1)),
        lineCandidate("Priya hates cilantro.", "2026-09-01", axis(2)),
    });
    var output: [256]u8 = undefined;

    // Editing a Dream line pins it, and keeps Dream's first wording once.
    _ = try store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":1,\"text\":\"Priya owns the corner bakery.\"}]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND text = 'Priya owns the corner bakery.' AND pinned = 1 AND origin = 'dream' AND origin_text = 'Priya runs a bakery.';"));
    _ = try store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":1,\"text\":\"  Priya owns   the  bakery. \"}]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND text = 'Priya owns the bakery.' AND origin_text = 'Priya runs a bakery.';"));
    // An edit of a line that is not on this topic fails and writes nothing.
    try std.testing.expectError(error.NotFound, store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":99,\"text\":\"x\"}],\"note\":\"never\"}", &output));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note;"));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":1,\"text\":\"  \"}]}", &output));

    // A line you add is yours and pinned. Hiding it deletes it, since there is
    // nothing to keep it from. Hiding a Dream line keeps it, hidden.
    _ = try store.topicSave("{\"id\":1,\"addLines\":[\"Her birthday is in May.\"]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 3 AND origin = 'user' AND pinned = 1 AND embedding IS NULL;"));
    _ = try store.topicSave("{\"id\":1,\"hideLines\":[2,3]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2 AND hidden = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 3;"));
    _ = try store.topicSave("{\"id\":1,\"showLines\":[2]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2 AND hidden = 0;"));

    // A line of another topic is not this topic's to change.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (5, 'place', 'Austin', 'dream');" }}) == .ok);
    _ = try store.topicSave("{\"id\":5,\"hideLines\":[2]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2 AND hidden = 0;"));
}

test "memory.topicSave pins, unpins, hides, and shows the suggestions on About you" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "I like tea.");
    _ = try writeAboutFor(&store, .entry, 1, &.{
        lineCandidate("I like tea.", "2026-09-01", axis(0)),
        lineCandidate("I run every morning.", "2026-09-02", axis(1)),
        lineCandidate("I live in Lisbon.", "2026-09-03", axis(2)),
    });
    var output: [256]u8 = undefined;
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expectEqual(@as(usize, 0), (try store.topicPageText(a, null)).len);

    // Add pins a suggestion, and Chat reads it from then on. Nothing else changes.
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[2]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2 AND pinned = 1 AND hidden = 0 AND origin = 'dream';"));
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE pinned = 0 AND hidden = 0;"));
    try std.testing.expectEqualStrings("written 2026-09-02: I run every morning.", try store.topicPageText(a, null));

    // Remove on an added suggestion takes it back to the suggestions, so Chat no
    // longer reads it.
    _ = try store.topicSave("{\"id\":0,\"unpinLines\":[2]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2 AND pinned = 0 AND hidden = 0;"));
    try std.testing.expectEqual(@as(usize, 0), (try store.topicPageText(a, null)).len);

    // Dismiss hides a suggestion, and reading the source again does not bring it
    // back.
    _ = try store.topicSave("{\"id\":0,\"hideLines\":[3]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 3 AND hidden = 1;"));
    const again = try writeAboutFor(&store, .entry, 1, &.{
        lineCandidate("I like tea.", "2026-09-01", axis(0)),
        lineCandidate("I run every morning.", "2026-09-02", axis(1)),
        lineCandidate("I live in Lisbon!", "2026-09-03", axis(2)),
    });
    try std.testing.expectEqual(@as(usize, 0), again.inserted);
    try std.testing.expectEqual(@as(i64, 3), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 3;"));
    // Show brings it back among the suggestions.
    _ = try store.topicSave("{\"id\":0,\"showLines\":[3]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 3 AND hidden = 0 AND pinned = 0;"));

    // Pinning a hidden line, or a line you wrote, or one that is not there, changes
    // nothing, and a payload with a value that is not an id is refused.
    _ = try store.topicSave("{\"id\":0,\"hideLines\":[1],\"addLines\":[\"I play the cello.\"]}", &output);
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[1,4,99],\"unpinLines\":[4,99]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND pinned = 0 AND hidden = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 4 AND origin = 'user' AND pinned = 1;"));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"id\":0,\"pinLines\":[\"2\"]}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicSave("{\"id\":0,\"unpinLines\":\"2\"}", &output));

    // The cap on what one save holds still counts them.
    var many = std.ArrayList(u8).empty;
    try many.appendSlice(a, "{\"id\":0,\"pinLines\":[");
    for (0..70) |index| {
        if (index > 0) try many.append(a, ',');
        try many.print(a, "{d}", .{index + 1});
    }
    try many.appendSlice(a, "]}");
    try std.testing.expectError(error.TooManyChunks, store.topicSave(many.items, &output));
}

test "memory.topicSave pins a topic's line, which bumps its version, and About you cannot pin it" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya runs a bakery.", "2026-09-01", axis(1))});
    var output: [256]u8 = undefined;
    // A line of a topic is not About you's to pin.
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[1]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND pinned = 0;"));
    const version = try topicVersionOf(&store, 1);
    _ = try store.topicSave("{\"id\":1,\"pinLines\":[1]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND pinned = 1;"));
    try std.testing.expectEqual(version + 1, try topicVersionOf(&store, 1));
    _ = try store.topicSave("{\"id\":1,\"unpinLines\":[1]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND pinned = 0;"));
    try std.testing.expectEqual(version + 2, try topicVersionOf(&store, 1));
}

test "memory.topic says a line is edited only when you changed its words, not when you added it" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "I like tea.");
    _ = try writeAboutFor(&store, .entry, 1, &.{
        lineCandidate("I like tea.", "2026-09-01", axis(0)),
        lineCandidate("I run every morning.", "2026-09-01", axis(1)),
    });
    var output: [4096]u8 = undefined;
    // Line 1 is added, and line 2 is added and then edited. One line is yours.
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[1,2],\"addLines\":[\"I play the cello.\"]}", &output);
    _ = try store.topicSave("{\"id\":0,\"lineEdits\":[{\"id\":2,\"text\":\"I run most mornings.\"}]}", &output);
    const json = try store.topicDetail("{\"id\":0}", &output);
    var parsed = try parseJson(json);
    defer parsed.deinit();
    const lines = jsonGet(parsed.value, "lines").array.items;
    try std.testing.expectEqual(@as(usize, 3), lines.len);
    for (lines) |line| {
        const id = jsonGet(line, "id").integer;
        try std.testing.expectEqual(true, jsonGet(line, "pinned").bool);
        try std.testing.expectEqual(id == 2, jsonGet(line, "edited").bool);
    }
}

test "removing an added suggestion that you had edited takes it back to Dream's own sentence" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "I like tea.");
    _ = try writeAboutFor(&store, .entry, 1, &.{lineCandidate("I like tea.", "2026-09-01", axis(0))});
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[1]}", &output);
    _ = try store.topicSave("{\"id\":0,\"lineEdits\":[{\"id\":1,\"text\":\"I love green tea.\"}]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND text = 'I love green tea.' AND origin_text = 'I like tea.' AND pinned = 1;"));

    _ = try store.topicSave("{\"id\":0,\"unpinLines\":[1]}", &output);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 1 AND text = 'I like tea.' AND origin_text IS NULL AND pinned = 0 AND hidden = 0;"));
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqual(@as(usize, 0), (try store.topicPageText(arena.allocator(), null)).len);
    // Reading the source again finds the sentence on the line, not a second one.
    const again = try writeAboutFor(&store, .entry, 1, &.{lineCandidate("I like tea.", "2026-09-01", axis(0))});
    try std.testing.expectEqual(@as(usize, 0), again.inserted);
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
}

test "memory.topicMerge folds one topic into another and deletes it" {
    var store = try testEmptyStore();
    defer store.deinit();
    for ([_]i64{ 1, 2, 3, 4 }) |id| try insertWordlessEntry(&store, id, "Words.");
    const unit = "x'0000803F000000000000000000000000'";
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, pinned) VALUES (1, 'person', 'Mom', 'dream', 0), (2, 'person', 'Mama', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Mother', 'dream'), (2, 2, 'Mom', 'dream'), (3, 2, 'Mummy', 'dream');" },
        .{ .sql = "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on, lines_at) VALUES " ++
            "(1, 'entry', 1, '2026-09-01', '2026-09-10T00:00:00.000Z'), (1, 'entry', 2, '2026-09-02', '2026-09-10T00:00:00.000Z'), (1, 'entry', 3, '2026-09-03', '2026-09-10T00:00:00.000Z'), " ++
            "(2, 'entry', 3, '2026-09-03', NULL), (2, 'entry', 4, '2026-09-04', '2026-09-10T00:00:00.000Z');" },
        // Line 1 and line 2 are the same sentence, up to its mark. Line 3 was
        // edited, and line 4 is hidden. Line 5 means the same as line 1 in other
        // words, which is not the same sentence.
        .{ .sql = "INSERT INTO topic_line (id, topic_id, text, embedding, origin, pinned, hidden) VALUES " ++
            "(1, 1, 'Mom is moving to Austin.', " ++ unit ++ ", 'dream', 0, 0), " ++
            "(2, 2, 'mom is moving to austin', " ++ unit ++ ", 'dream', 0, 0), " ++
            "(3, 2, 'Mama knits.', NULL, 'dream', 1, 0), (4, 2, 'Mama sings.', NULL, 'dream', 0, 1), " ++
            "(5, 2, 'Mom will live in Austin.', " ++ unit ++ ", 'dream', 0, 0);" },
        .{ .sql = "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES " ++
            "(1, 'entry', 1, '2026-09-01', 'q1'), (2, 'entry', 3, '2026-09-03', 'q3'), (2, 'entry', 4, '2026-09-04', 'q4'), (3, 'entry', 4, '2026-09-04', 'q5');" },
        .{ .sql = "INSERT INTO topic_note (topic_id, note) VALUES (1, 'One.'), (2, 'Two.');" },
    }) == .ok);
    const version = try topicVersionOf(&store, 1);

    var output: [256]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ok\":true,\"id\":1}", try store.topicMerge("{\"into\":1,\"from\":2}", &output));

    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 2;"));
    try std.testing.expectEqual(version + 1, try topicVersionOf(&store, 1));
    // The pin comes along.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1 AND pinned = 1;"));
    // Four sources, and the one both named is read for lines again.
    try std.testing.expectEqual(@as(i64, 4), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 3 AND lines_at IS NULL;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 1 AND source_id = 4 AND lines_at IS NOT NULL;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE topic_id = 2;"));
    // Mother stays. Mom was `into`'s own name, so it is dropped. Mummy and the old
    // name Mama are other names now.
    try std.testing.expectEqual(@as(i64, 3), try rowsOf(&store, "SELECT count(*) AS n FROM topic_alias WHERE topic_id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_alias WHERE topic_id <> 1;"));
    const cache = try store.topicNames();
    try std.testing.expectEqual(@as(i64, 1), cache.find("mama").?.id);
    try std.testing.expectEqual(@as(i64, 1), cache.find("mummy").?.id);
    // The line that was the same sentence gave its support and went. The edited
    // line, the hidden one, and the one that only means the same moved as they
    // were.
    try std.testing.expectEqual(@as(i64, 4), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE topic_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 5 AND topic_id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 2;"));
    try std.testing.expectEqual(@as(i64, 3), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 3 AND pinned = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line WHERE id = 4 AND hidden = 1;"));
    // The notes join, `into`'s first.
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqualStrings("One.\n\nTwo.", try store.topicNote(arena.allocator(), 1));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note WHERE topic_id = 2;"));
    // An id is not given again.
    try std.testing.expectEqual(@as(i64, 2), try store.topicLastId());

    try std.testing.expectError(error.NotFound, store.topicMerge("{\"into\":1,\"from\":2}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicMerge("{\"into\":1,\"from\":1}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicMerge("{\"into\":0,\"from\":1}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicMerge("{\"into\":1}", &output));
}

test "memory.topicDelete deletes a topic you made and hides one Dream made" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"name\":\"Mom\",\"kind\":\"person\",\"note\":\"A note.\",\"addLines\":[\"A line.\"]}", &output);
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(&store, "SELECT count(*) AS n FROM topic;"));

    try std.testing.expectEqualStrings("{\"ok\":true,\"deleted\":true}", try store.topicDelete("{\"id\":2}", &output));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 2;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note;"));

    // A topic Dream made is hidden, so the next Dream does not make it again.
    const version = try topicVersionOf(&store, 1);
    try std.testing.expectEqualStrings("{\"ok\":true,\"deleted\":false}", try store.topicDelete("{\"id\":1}", &output));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic WHERE id = 1 AND hidden = 1;"));
    try std.testing.expectEqual(version + 1, try topicVersionOf(&store, 1));
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM topic;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_mention WHERE source_id = 1;"));

    try std.testing.expectError(error.NotFound, store.topicDelete("{\"id\":9}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicDelete("{\"id\":0}", &output));
    try std.testing.expectError(error.InvalidRequest, store.topicDelete("{}", &output));
}

test "memory.topicSave is dropped from a job that began before it, by the version it bumps" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    const began = try topicVersionOf(&store, 1);
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"addLines\":[\"A line.\"]}", &output);
    _ = try store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":1,\"text\":\"Edited.\"}]}", &output);
    try std.testing.expect(try topicVersionOf(&store, 1) >= began + 2);
    const stamp = try store.sourceUpdatedAt(.entry, 1);
    defer store.allocator.free(stamp);
    try std.testing.expectEqual(LineWrite{ .outcome = .stale }, try store.replaceLines(.{ .topic = .{ .id = 1, .version = began } }, .entry, 1, stamp, &.{}));
}

test "searching topics finds a name in the query, and the closest lines by meaning" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (5, 'pet', 'Biscuit', 'dream'), (6, 'place', 'Austin', 'dream');" },
        .{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 5, 'Bisc', 'dream');" },
    }) == .ok);
    _ = try writeLinesFor(&store, 1, .entry, 1, &.{lineCandidate("Priya runs a bakery.", "2026-09-01", axis(1))});
    // Biscuit and Austin have lines of their own, which no source said, so they
    // are written by hand here with their vectors.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic_line (id, topic_id, text, embedding, origin) VALUES " ++
        "(10, 5, 'Biscuit needs a vet visit.', x'00000000" ++ "0000803F" ++ "0000000000000000', 'dream'), " ++
        "(11, 6, 'Austin is hot in June.', x'00000000" ++ "00000000" ++ "0000803F00000000', 'dream');" }}) == .ok);

    var out: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer out.deinit();
    // The name of a topic in the query finds it with no vector.
    try store.searchTopics("How is Priya doing, and Bisc?", null, 5, &out.writer);
    var parsed = try parseJson(out.written());
    defer parsed.deinit();
    const results = jsonGet(parsed.value, "results").array.items;
    try std.testing.expectEqual(@as(usize, 2), results.len);
    try std.testing.expectEqual(true, jsonGet(parsed.value, "keywordOnly").bool);
    var found_priya = false;
    var found_biscuit = false;
    for (results) |item| {
        if (jsonGet(item, "topicId").integer == 1) {
            found_priya = true;
            try std.testing.expectEqualStrings("Priya", jsonGet(item, "name").string);
            try std.testing.expectEqualStrings("person", jsonGet(item, "kind").string);
            try std.testing.expect(std.mem.indexOf(u8, jsonGet(item, "pageText").string, "Priya runs a bakery.") != null);
            try std.testing.expectEqual(@as(f64, 1.0), jsonGet(item, "score").float);
        }
        if (jsonGet(item, "topicId").integer == 5) found_biscuit = true;
    }
    try std.testing.expect(found_priya and found_biscuit);

    // A capitalized name keeps its capitals, and a hidden topic is never found.
    var verb: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer verb.deinit();
    try store.searchTopics("priya says austin is fine", null, 5, &verb.writer);
    var parsed_verb = try parseJson(verb.written());
    defer parsed_verb.deinit();
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed_verb.value, "results").array.items.len);

    // By meaning: the query vector is closest to Biscuit's line, then to nothing
    // else above the floor.
    var meaning: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer meaning.deinit();
    const query = [_]f32{ 0, 0.95, 0.1, 0 };
    try store.searchTopics("what about the dog's health", &query, 5, &meaning.writer);
    var parsed_meaning = try parseJson(meaning.written());
    defer parsed_meaning.deinit();
    const by_meaning = jsonGet(parsed_meaning.value, "results").array.items;
    // Priya's line is along the same axis as Biscuit's here, so it is found too.
    try std.testing.expect(by_meaning.len >= 1);
    try std.testing.expectEqual(false, jsonGet(parsed_meaning.value, "keywordOnly").bool);
    try std.testing.expect(jsonGet(by_meaning[0], "score").float > 0.9);
    var hidden_found = false;
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 5;" }}) == .ok);
    var after_hide: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer after_hide.deinit();
    try store.searchTopics("Bisc is here", &query, 5, &after_hide.writer);
    var parsed_hide = try parseJson(after_hide.written());
    defer parsed_hide.deinit();
    for (jsonGet(parsed_hide.value, "results").array.items) |item| {
        if (jsonGet(item, "topicId").integer == 5) hidden_found = true;
    }
    try std.testing.expect(!hidden_found);
    // A line far from the query is under the floor, and counted.
    const far = [_]f32{ 0, 0, 0, 1 };
    var floor: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer floor.deinit();
    try store.searchTopics("nothing here", &far, 5, &floor.writer);
    var parsed_floor = try parseJson(floor.written());
    defer parsed_floor.deinit();
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed_floor.value, "results").array.items.len);
    try std.testing.expect(jsonGet(parsed_floor.value, "belowCutoff").integer >= 1);
}

fn rawText(store: *Store, sql: []const u8, column: []const u8) ![]u8 {
    var grid = try store.queryGrid(sql, &.{});
    defer grid.deinit();
    if (grid.len() == 0) return error.TestUnexpectedResult;
    return std.testing.allocator.dupe(u8, grid.text(0, column));
}

test "line text, first wording, quotes, and notes are ciphertext on disk, and read back as text" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;
    for ([_]i64{ 1, 2, 3 }) |id| {
        var buf: [32]u8 = undefined;
        const day = try std.fmt.bufPrint(&buf, "2026-09-0{d}", .{id});
        _ = try writeNamesFor(store, .entry, id, day, &.{namedTopic("Fog", .place, &.{})});
    }
    _ = try writeLinesFor(store, 1, .entry, 1, &.{lineCandidate("Fog sits low on the trail.", "2026-08-28", axis(1))});
    var output: [4096]u8 = undefined;
    _ = try store.topicSave("{\"id\":1,\"lineEdits\":[{\"id\":1,\"text\":\"Fog is thick.\"}],\"note\":\"Ask the ranger.\"}", &output);
    _ = try store.topicSave("{\"id\":0,\"note\":\"About me.\"}", &output);
    // The entries the rig starts with are plaintext until a walk encrypts them.
    try store.setRowsEncrypted(true);

    for ([_][2][]const u8{
        .{ "SELECT text FROM topic_line WHERE id = 1;", "text" },
        .{ "SELECT origin_text FROM topic_line WHERE id = 1;", "origin_text" },
        .{ "SELECT quote FROM topic_line_source WHERE line_id = 1;", "quote" },
        .{ "SELECT note FROM topic_note WHERE topic_id = 1;", "note" },
        .{ "SELECT note FROM topic_note WHERE topic_id = 0;", "note" },
    }) |query| {
        const raw = try rawText(store, query[0], query[1]);
        defer std.testing.allocator.free(raw);
        try std.testing.expect(vault_mod.Vault.isEncryptedField(raw));
    }
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));

    // Through the store they read as text.
    const json = try store.topicDetail("{\"id\":1}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Fog is thick.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "Ask the ranger.") != null);

    // Turning encryption off and on again walks each column, and a plaintext row
    // among them is found.
    try store.setRowsEncrypted(false);
    const plain = try rawText(store, "SELECT text FROM topic_line WHERE id = 1;", "text");
    defer std.testing.allocator.free(plain);
    try std.testing.expectEqualStrings("Fog is thick.", plain);
    const plain_quote = try rawText(store, "SELECT quote FROM topic_line_source WHERE line_id = 1;", "quote");
    defer std.testing.allocator.free(plain_quote);
    // The quote kept with a source is the sentence itself.
    try std.testing.expectEqualStrings("Fog sits low on the trail.", plain_quote);
    try std.testing.expect(try store.hasPlaintextProtectedFields());
    try store.setRowsEncrypted(true);
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));

    // Each column on its own: a plaintext value in it is a plaintext field.
    for ([_][]const u8{
        "UPDATE topic_line SET text = 'plain' WHERE id = 1;",
        "UPDATE topic_line SET origin_text = 'plain' WHERE id = 1;",
        "UPDATE topic_line_source SET quote = 'plain' WHERE line_id = 1;",
        "UPDATE topic_note SET note = 'plain' WHERE topic_id = 0;",
    }) |update| {
        try std.testing.expect(store.db.exec(&.{.{ .sql = update }}) == .ok);
        try std.testing.expect(try store.hasPlaintextProtectedFields());
        try store.setRowsEncrypted(true);
        try std.testing.expect(!(try store.hasPlaintextProtectedFields()));
    }
    const walked = try rawText(store, "SELECT note FROM topic_note WHERE topic_id = 0;", "note");
    defer std.testing.allocator.free(walked);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(walked));
}

test "a ciphertext moved to another line does not open" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;
    for ([_]i64{ 1, 2, 3 }) |id| {
        var buf: [32]u8 = undefined;
        const day = try std.fmt.bufPrint(&buf, "2026-09-0{d}", .{id});
        _ = try writeNamesFor(store, .entry, id, day, &.{namedTopic("Fog", .place, &.{})});
    }
    _ = try writeLinesFor(store, 1, .entry, 1, &.{
        lineCandidate("Fog sits low.", "2026-08-28", axis(1)),
        lineCandidate("The creek is glass.", "2026-08-28", axis(2)),
    });
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_line SET text = (SELECT text FROM topic_line WHERE id = 1) WHERE id = 2;" }}) == .ok);
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectError(error.CorruptField, store.topicPageText(arena.allocator(), 1));
}

test "a merge that moves a quote to another line keeps it readable in an encrypted journal" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;
    // Every entry names both Fog (topic 1) and Mist (topic 2).
    for ([_]i64{ 1, 2, 3 }) |id| {
        var buf: [32]u8 = undefined;
        const day = try std.fmt.bufPrint(&buf, "2026-09-0{d}", .{id});
        _ = try writeNamesFor(store, .entry, id, day, &.{ namedTopic("Fog", .place, &.{}), namedTopic("Mist", .place, &.{}) });
    }
    // One line on each page is the same sentence, from a different entry.
    _ = try writeLinesFor(store, 1, .entry, 1, &.{lineCandidate("The fog sits low on the trail.", "2026-08-28", axis(0))});
    _ = try writeLinesFor(store, 2, .entry, 2, &.{lineCandidate("the fog sits low on the trail!", "2026-08-29", axis(0))});

    var output: [8192]u8 = undefined;
    _ = try store.topicMerge("{\"into\":1,\"from\":2}", &output);
    // Mist's line gave its support to Fog's line, which now has both sources.
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(store, "SELECT count(*) AS n FROM topic_line;"));
    try std.testing.expectEqual(@as(i64, 2), try rowsOf(store, "SELECT count(*) AS n FROM topic_line_source WHERE line_id = 1;"));
    const quote = try rawText(store, "SELECT quote FROM topic_line_source WHERE line_id = 1 AND source_id = 2;", "quote");
    defer std.testing.allocator.free(quote);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(quote));

    const json = try store.topicDetail("{\"id\":1}", &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "The fog sits low on the trail.") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"sourceCount\":2") != null);
    // The walk that turns encryption off opens every quote too.
    try store.setRowsEncrypted(false);
    const plain = try rawText(store, "SELECT quote FROM topic_line_source WHERE line_id = 1 AND source_id = 2;", "quote");
    defer std.testing.allocator.free(plain);
    try std.testing.expectEqualStrings("the fog sits low on the trail!", plain);
}

test "a topic that first reaches three sources makes all its mentions pending, the old ones too" {
    var store = try testEmptyStore();
    defer store.deinit();
    for ([_]i64{ 1, 2, 3 }) |id| {
        try insertWordlessEntry(&store, id, "Words.");
        try store.markDreamed(.entry, id);
        try markAboutRead(&store, "entry", id);
    }
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{namedTopic("Priya", .person, &.{})});
    _ = try writeNamesFor(&store, .entry, 2, "2026-09-02", &.{namedTopic("Priya", .person, &.{})});
    // Two sources are not enough for a page, so nothing waits.
    try std.testing.expectEqual(@as(usize, 0), try store.countPendingLines(true));
    _ = try writeNamesFor(&store, .entry, 3, "2026-09-03", &.{namedTopic("Priya", .person, &.{})});
    try std.testing.expectEqual(@as(usize, 3), try store.countPendingLines(true));
    const due = try store.listPendingLines(true);
    defer store.allocator.free(due);
    try std.testing.expectEqual(@as(i64, 1), due[0].id);

    // Pinning a topic with one source gives it a page too.
    _ = try writeNamesFor(&store, .entry, 1, "2026-09-01", &.{ namedTopic("Priya", .person, &.{}), namedTopic("Sam", .person, &.{}) });
    try std.testing.expectEqual(@as(usize, 3), try store.countPendingLines(true));
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":2,\"pinned\":true}", &output);
    try std.testing.expectEqual(@as(usize, 4), try store.countPendingLines(true));
}

test "the most lines one source can write fit in one write, and so does a full topic edit" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertWordlessEntry(&store, 1, "I like many things.");
    try store.markDreamed(.entry, 1);

    const lines = topics_mod.max_lines_per_source;
    var vectors: [topics_mod.max_lines_per_source][topics_mod.max_lines_per_source]f32 = undefined;
    var texts: [topics_mod.max_lines_per_source][32]u8 = undefined;
    var candidates: [topics_mod.max_lines_per_source]LineCandidate = undefined;
    for (0..lines) |index| {
        @memset(&vectors[index], 0);
        vectors[index][index] = 1;
        const text = try std.fmt.bufPrint(&texts[index], "Likes thing number {d}.", .{index});
        candidates[index] = lineCandidate(text, "2026-09-01", &vectors[index]);
    }
    const written = try writeAboutFor(&store, .entry, 1, &candidates);
    try std.testing.expectEqual(lines, written.inserted);
    try std.testing.expectEqual(@as(i64, @intCast(lines)), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line_source WHERE source_id = 1;"));
    // Reading it again with the same lines changes no line and adds no copy.
    const again = try writeAboutFor(&store, .entry, 1, &candidates);
    try std.testing.expectEqual(@as(usize, 0), again.inserted);
    try std.testing.expectEqual(lines, again.supported);
    try std.testing.expectEqual(@as(i64, @intCast(lines)), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));

    // A save with more changes than one write holds is refused whole.
    var edits = std.ArrayList(u8).empty;
    defer edits.deinit(std.testing.allocator);
    try edits.appendSlice(std.testing.allocator, "{\"id\":0,\"addLines\":[");
    for (0..70) |index| {
        if (index > 0) try edits.append(std.testing.allocator, ',');
        try edits.print(std.testing.allocator, "\"Line {d}.\"", .{index});
    }
    try edits.appendSlice(std.testing.allocator, "]}");
    var output: [256]u8 = undefined;
    try std.testing.expectError(error.TooManyChunks, store.topicSave(edits.items, &output));
    try std.testing.expectEqual(@as(i64, @intCast(lines)), try rowsOf(&store, "SELECT count(*) AS n FROM topic_line;"));
}

// --- Recall ---

fn recallRequest(wire: recall_mod.Wire) !recall_mod.Request {
    return (try recall_mod.fromWire(std.testing.allocator, wire)).?;
}

/// What `Store.recall` answers, parsed.
fn recallJson(store: *Store, request: *const recall_mod.Request, sources: RecallSources) !std.json.Parsed(std.json.Value) {
    return recallJsonIn(store, request, null, null, sources);
}

fn recallJsonIn(store: *Store, request: *const recall_mod.Request, range: ?DateRange, chat_range: ?InstantRange, sources: RecallSources) !std.json.Parsed(std.json.Value) {
    var out = std.Io.Writer.Allocating.init(std.testing.allocator);
    defer out.deinit();
    try store.recall(request, range, chat_range, sources, &out.writer);
    return std.json.parseFromSlice(std.json.Value, std.testing.allocator, out.written(), .{ .allocate = .alloc_always });
}

/// A topic with a page of one line, named by `mentions` sources. A pinned topic has
/// a page whatever its mentions say.
fn insertPageTopic(store: *Store, id: i64, name: []const u8, mentions: usize, pinned: bool) !void {
    var statements = std.ArrayList(native_sdk.relational_store.Statement).empty;
    defer statements.deinit(std.testing.allocator);
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try statements.append(std.testing.allocator, .{
        .sql = "INSERT INTO topic (id, kind, name, origin, pinned) VALUES (?1, 'person', ?2, 'dream', ?3);",
        .params = try a.dupe(native_sdk.relational_store.Value, &.{ .{ .integer = id }, .{ .text = name }, .{ .integer = @intFromBool(pinned) } }),
    });
    for (0..mentions) |source| {
        try statements.append(std.testing.allocator, .{
            .sql = "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (?1, 'entry', ?2, '2026-09-01');",
            .params = try a.dupe(native_sdk.relational_store.Value, &.{ .{ .integer = id }, .{ .integer = @intCast(source + 1) } }),
        });
    }
    try statements.append(std.testing.allocator, .{
        .sql = "INSERT INTO topic_line (topic_id, text, origin, pinned) VALUES (?1, ?2, 'user', 1);",
        .params = try a.dupe(native_sdk.relational_store.Value, &.{ .{ .integer = id }, .{ .text = try std.fmt.allocPrint(a, "{s} likes tea.", .{name}) } }),
    });
    try std.testing.expect(store.db.exec(statements.items) == .ok);
}

fn recallTopicIds(root: std.json.Value, out: []i64) []const i64 {
    const items = jsonGet(root, "topics").array.items;
    for (items, 0..) |item, index| out[index] = jsonGet(item, "id").integer;
    return out[0..items.len];
}

test "recall gives the pages of the topics the conversation names, the newest message's first, at most three" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPageTopic(&store, 1, "Priya", 3, false);
    try insertPageTopic(&store, 2, "Sam", 4, false);
    try insertPageTopic(&store, 3, "Lee", 5, false);
    try insertPageTopic(&store, 4, "Kim", 6, false);
    // Ana has a page because she is pinned, and her mentions are few.
    try insertPageTopic(&store, 5, "Ana", 0, true);
    // Zed is hidden, and Bo has two mentions and no page.
    try insertPageTopic(&store, 6, "Zed", 9, true);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 6;" }}) == .ok);
    try insertPageTopic(&store, 7, "Bo", 2, false);

    var request = try recallRequest(.{
        .texts = &.{ "I saw Priya, Sam, Lee, and Kim.", "How is Ana? Bo and Zed came too." },
        .latest = "How is Ana? Bo and Zed came too.",
    });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .skipped);
    defer parsed.deinit();
    var ids: [8]i64 = undefined;
    // Ana is in the newest message. Kim and Lee follow with the most mentions.
    try std.testing.expectEqualSlices(i64, &.{ 5, 4, 3 }, recallTopicIds(parsed.value, &ids));
    const first = jsonGet(parsed.value, "topics").array.items[0];
    try std.testing.expectEqualStrings("Ana", jsonGet(first, "name").string);
    try std.testing.expectEqualStrings("person", jsonGet(first, "kind").string);
    try std.testing.expect(std.mem.indexOf(u8, jsonGet(first, "pageText").string, ": Ana likes tea.") != null);
    try std.testing.expect(jsonGet(parsed.value, "about") == .null);
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed.value, "sources").array.items.len);
    try std.testing.expectEqual(false, jsonGet(parsed.value, "keywordOnly").bool);

    // A topic the session holds is left out, and the next one takes its place.
    var held = try recallRequest(.{
        .texts = &.{ "I saw Priya, Sam, Lee, and Kim.", "How is Ana? Bo and Zed came too." },
        .latest = "How is Ana? Bo and Zed came too.",
        .known = &.{ "topic-5", "topic-4", "entry-1" },
    });
    defer held.deinit(std.testing.allocator);
    var parsed_held = try recallJson(&store, &held, .skipped);
    defer parsed_held.deinit();
    try std.testing.expectEqualSlices(i64, &.{ 3, 2, 1 }, recallTopicIds(parsed_held.value, &ids));
}

test "recall finds a name by its other name or a possessive, and keeps the capitals of a name" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPageTopic(&store, 1, "Mom", 3, false);
    try insertPageTopic(&store, 2, "Will", 3, false);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Mother', 'dream');" }}) == .ok);
    var ids: [4]i64 = undefined;

    var possessive = try recallRequest(.{ .texts = &.{"Mom's soup was good."}, .latest = "Mom's soup was good." });
    defer possessive.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &possessive, .skipped);
    defer parsed.deinit();
    try std.testing.expectEqualSlices(i64, &.{1}, recallTopicIds(parsed.value, &ids));

    var other = try recallRequest(.{ .texts = &.{"Mother called me."}, .latest = "Mother called me." });
    defer other.deinit(std.testing.allocator);
    var parsed_other = try recallJson(&store, &other, .skipped);
    defer parsed_other.deinit();
    try std.testing.expectEqualSlices(i64, &.{1}, recallTopicIds(parsed_other.value, &ids));

    // "will" the verb is not the topic Will.
    var verb = try recallRequest(.{ .texts = &.{"I will see mom soon."}, .latest = "I will see mom soon." });
    defer verb.deinit(std.testing.allocator);
    var parsed_verb = try recallJson(&store, &verb, .skipped);
    defer parsed_verb.deinit();
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed_verb.value, "topics").array.items.len);
}

test "recall leaves out a page with no text, and takes the next topic" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPageTopic(&store, 1, "Priya", 3, false);
    try insertPageTopic(&store, 2, "Sam", 3, false);
    // Priya's only line is hidden, so her page is empty.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic_line SET hidden = 1 WHERE topic_id = 1;" }}) == .ok);
    var request = try recallRequest(.{ .texts = &.{"Priya and Sam."}, .latest = "Priya and Sam." });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .skipped);
    defer parsed.deinit();
    var ids: [4]i64 = undefined;
    try std.testing.expectEqualSlices(i64, &.{2}, recallTopicIds(parsed.value, &ids));
}

test "recall gives About you only when asked, and null when the page is empty" {
    var store = try testEmptyStore();
    defer store.deinit();
    for ([_]i64{ 1, 2 }) |id| {
        try insertWordlessEntry(&store, id, "I like tea.");
        try store.markDreamed(.entry, id);
    }
    var asked = try recallRequest(.{ .texts = &.{"hello"}, .latest = "hello", .wantAbout = true });
    defer asked.deinit(std.testing.allocator);
    var empty = try recallJson(&store, &asked, .skipped);
    defer empty.deinit();
    try std.testing.expect(jsonGet(empty.value, "about") == .null);

    // Dream suggests a sentence from two entries. Chat reads nothing of it until
    // the person adds it.
    _ = try writeAboutFor(&store, .entry, 1, &.{lineCandidate("I like tea.", "2026-09-01", axis(0))});
    _ = try writeAboutFor(&store, .entry, 2, &.{lineCandidate("I like tea!", "2026-09-05", axis(0))});
    var suggested = try recallJson(&store, &asked, .skipped);
    defer suggested.deinit();
    try std.testing.expect(jsonGet(suggested.value, "about") == .null);
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":0,\"pinLines\":[1]}", &output);
    var filled = try recallJson(&store, &asked, .skipped);
    defer filled.deinit();
    try std.testing.expectEqualStrings("written 2026-09-05: I like tea. (in 2 sources)", jsonGet(filled.value, "about").string);

    var quiet = try recallRequest(.{ .texts = &.{"hello"}, .latest = "hello" });
    defer quiet.deinit(std.testing.allocator);
    var not_asked = try recallJson(&store, &quiet, .skipped);
    defer not_asked.deinit();
    try std.testing.expect(jsonGet(not_asked.value, "about") == .null);
}

test "a message of fewer than six words needs a search of sources only when it names a topic" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPageTopic(&store, 1, "Priya", 3, false);
    // Bo has no page, and naming him still counts.
    try insertPageTopic(&store, 2, "Bo", 1, false);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 3;" }}) == .ok);
    const cases = [_]struct { latest: []const u8, expected: bool }{
        .{ .latest = "ok", .expected = false },
        .{ .latest = "", .expected = false },
        .{ .latest = "   ", .expected = false },
        .{ .latest = "what about her?", .expected = false },
        .{ .latest = "How is Priya doing?", .expected = true },
        .{ .latest = "Bo called", .expected = true },
        .{ .latest = "priya called", .expected = false },
        // Six words is long enough on its own.
        .{ .latest = "what did the doctor say today", .expected = true },
        .{ .latest = "what did the doctor say", .expected = false },
    };
    for (cases) |case| {
        var request = try recallRequest(.{ .texts = &.{case.latest}, .latest = case.latest });
        defer request.deinit(std.testing.allocator);
        try std.testing.expectEqual(case.expected, try store.recallNeedsSources(&request));
    }
}

/// Entries 1 to 3 from `testStore`, with summaries along the first axes: entry 1 is the
/// query itself, entry 2 is close to it (0.8), and entry 3 is far. Two chats follow,
/// the first close (0.9) and the second less so (0.6).
fn recallSourcesStore() !Store {
    var store = try testStore();
    errdefer store.deinit();
    try store.replaceSummary(1, "Walked without headphones.", &.{ 1, 0, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(2, "Building Sage on this machine.", &.{ 0.8, 0.6, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    try store.replaceSummary(3, "A quiet evening in.", &.{ 0, 0, 1 }, "qwen3:8b", "nomic-embed-text:v1.5");
    const sleep = try saveChatEvents(&store, "Sleep", two_turn_chat);
    const other = try saveChatEvents(&store, "Lisbon", two_turn_chat);
    try indexChatWith(&store, sleep, &.{ 0.9, 0.4359, 0 });
    try indexChatWith(&store, other, &.{ 0.6, 0.8, 0 });
    try store.replaceChatSummary(sleep, "They talked about sleep and the move.", &.{ 0.9, 0.4359, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    return store;
}

fn recallSourceIds(root: std.json.Value, out: [][]const u8) []const []const u8 {
    const items = jsonGet(root, "sources").array.items;
    for (items, 0..) |item, index| out[index] = jsonGet(item, "id").string;
    return out[0..items.len];
}

fn expectIds(expected: []const []const u8, actual: []const []const u8) !void {
    try std.testing.expectEqual(expected.len, actual.len);
    for (expected, actual) |left, right| try std.testing.expectEqualStrings(left, right);
}

const recall_query = [_]f32{ 1, 0, 0 };

test "recall keeps the best three entries and chats by vector, with their summaries" {
    var store = try recallSourcesStore();
    defer store.deinit();
    var request = try recallRequest(.{ .texts = &.{"Tell me what I wrote about my morning walk"}, .latest = "Tell me what I wrote about my morning walk" });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .{ .vector = &recall_query });
    defer parsed.deinit();
    var ids: [8][]const u8 = undefined;
    // Entry 1 is 1.0, the first chat 0.9, entry 2 0.8, and the second chat 0.6.
    // Entry 3 is under its cutoff. Three are kept.
    try expectIds(&.{ "entry-1", "chat-1", "entry-2" }, recallSourceIds(parsed.value, &ids));
    try std.testing.expectEqual(false, jsonGet(parsed.value, "keywordOnly").bool);

    const sources = jsonGet(parsed.value, "sources").array.items;
    try std.testing.expectEqualStrings("Morning walk", jsonGet(sources[0], "title").string);
    try std.testing.expectEqualStrings("2026-08-28", jsonGet(sources[0], "date").string);
    // The text is the stored summary, not the passage that matched.
    try std.testing.expectEqualStrings("Walked without headphones.", jsonGet(sources[0], "text").string);
    try std.testing.expectEqualStrings("Sleep", jsonGet(sources[1], "title").string);
    try std.testing.expectEqualStrings("They talked about sleep and the move.", jsonGet(sources[1], "text").string);
    try std.testing.expectEqual(@as(usize, 10), jsonGet(sources[1], "date").string.len);
}

test "recall leaves out the chat being answered and the ids the session holds" {
    var store = try recallSourcesStore();
    defer store.deinit();
    var ids: [8][]const u8 = undefined;

    var request = try recallRequest(.{ .texts = &.{"x"}, .latest = "x", .excludeChat = 1, .known = &.{"entry-1"} });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .{ .vector = &recall_query });
    defer parsed.deinit();
    // What is left, best first: entry 2 at 0.8, then the second chat at 0.6.
    try expectIds(&.{ "entry-2", "chat-2" }, recallSourceIds(parsed.value, &ids));

    var held = try recallRequest(.{ .texts = &.{"x"}, .latest = "x", .known = &.{ "chat-1", "entry-2", "entry-1", "chat-2", "topic-1", "about-you" } });
    defer held.deinit(std.testing.allocator);
    var parsed_held = try recallJson(&store, &held, .{ .vector = &recall_query });
    defer parsed_held.deinit();
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed_held.value, "sources").array.items.len);
}

test "recall shows the start of the text of a source with no summary" {
    var store = try testStore();
    defer store.deinit();
    // Entry 3 has a passage vector and no summary. Its body is long.
    var long = std.ArrayList(u8).empty;
    defer long.deinit(std.testing.allocator);
    for (0..40) |_| try long.appendSlice(std.testing.allocator, "The apartment was still after dinner. ");
    try std.testing.expect(store.db.exec(&.{.{
        .sql = "UPDATE journal_entry SET body = ?1 WHERE id = 3;",
        .params = &.{.{ .text = long.items }},
    }}) == .ok);
    try store.replaceEmbeddings(3, &.{"The apartment was still after dinner."}, &.{&.{ 1, 0, 0 }}, "nomic-embed-text:v1.5");
    // A chat with no summary.
    const sleep = try saveChatEvents(&store, "Sleep", two_turn_chat);
    try indexChatWith(&store, sleep, &.{ 0.9, 0.4359, 0 });

    var request = try recallRequest(.{ .texts = &.{"x"}, .latest = "x" });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .{ .vector = &recall_query });
    defer parsed.deinit();
    const sources = jsonGet(parsed.value, "sources").array.items;
    try std.testing.expectEqual(@as(usize, 2), sources.len);
    try std.testing.expectEqualStrings("entry-3", jsonGet(sources[0], "id").string);
    const entry_text = jsonGet(sources[0], "text").string;
    try std.testing.expect(std.mem.startsWith(u8, entry_text, "The apartment was still after dinner. The apartment"));
    // 600 bytes and an ellipsis.
    try std.testing.expect(entry_text.len <= recall_mod.excerpt_bytes + 3);
    try std.testing.expect(entry_text.len > recall_mod.excerpt_bytes - 40);
    try std.testing.expect(std.mem.endsWith(u8, entry_text, "\u{2026}"));
    // The chat shows how it began.
    try std.testing.expectEqualStrings("chat-1", jsonGet(sources[1], "id").string);
    try std.testing.expect(std.mem.startsWith(u8, jsonGet(sources[1], "text").string, "User: I keep waking at 4am."));
}

test "recall never adds a source that only its words found" {
    var store = try testStore();
    defer store.deinit();
    // Entry 3 holds the words of the message, and its only vector is far from it.
    try store.replaceSummary(3, "A quiet evening in.", &.{ 0, 0, 1 }, "qwen3:8b", "nomic-embed-text:v1.5");
    // Entry 2 has no vector at all.
    var request = try recallRequest(.{
        .texts = &.{"The apartment was still after dinner, and I sat with the window open"},
        .latest = "The apartment was still after dinner, and I sat with the window open",
    });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .{ .vector = &recall_query });
    defer parsed.deinit();
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed.value, "sources").array.items.len);
    try std.testing.expectEqual(false, jsonGet(parsed.value, "keywordOnly").bool);
}

test "recall keeps its sources to the date range it is given" {
    var store = try recallSourcesStore();
    defer store.deinit();
    try setSavedAt(&store, 1, "2026-10-20T09:00:00.000Z");
    try setSavedAt(&store, 2, "2026-03-02T09:00:00.000Z");
    var request = try recallRequest(.{ .texts = &.{"x"}, .latest = "x" });
    defer request.deinit(std.testing.allocator);
    var ids: [8][]const u8 = undefined;

    // Entries dated the 29th and after. Entry 1 is the 28th.
    var days = try recallJsonIn(&store, &request, DateRange.parse("2026-08-29", "2026-08-31"), null, .{ .vector = &recall_query });
    defer days.deinit();
    try expectIds(&.{ "chat-1", "entry-2", "chat-2" }, recallSourceIds(days.value, &ids));

    // Chats saved in October only.
    const october = InstantRange.parse("2026-10-19T07:00:00.000Z", "2026-10-26T07:00:00.000Z").?;
    var instants = try recallJsonIn(&store, &request, null, october, .{ .vector = &recall_query });
    defer instants.deinit();
    try expectIds(&.{ "entry-1", "chat-1", "entry-2" }, recallSourceIds(instants.value, &ids));
    var both = try recallJsonIn(&store, &request, DateRange.parse("2026-08-29", "2026-08-31"), InstantRange.parse("2026-03-02T00:00:00.000Z", "2026-03-03T00:00:00.000Z").?, .{ .vector = &recall_query });
    defer both.deinit();
    try expectIds(&.{ "entry-2", "chat-2" }, recallSourceIds(both.value, &ids));
}

test "recall with a query that could not be embedded has no sources, says so, and still gives the pages" {
    var store = try recallSourcesStore();
    defer store.deinit();
    try insertPageTopic(&store, 1, "Priya", 3, false);
    var request = try recallRequest(.{ .texts = &.{"How is Priya doing these days"}, .latest = "How is Priya doing these days" });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(&store, &request, .failed);
    defer parsed.deinit();
    try std.testing.expectEqual(@as(usize, 0), jsonGet(parsed.value, "sources").array.items.len);
    try std.testing.expectEqual(true, jsonGet(parsed.value, "keywordOnly").bool);
    var ids: [4]i64 = undefined;
    try std.testing.expectEqualSlices(i64, &.{1}, recallTopicIds(parsed.value, &ids));
}

test "recall reads names, titles, summaries, and pages through encryption" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;
    try store.replaceSummary(1, "Walked without headphones.", &.{ 1, 0, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"name\":\"Priya\",\"kind\":\"person\",\"otherNames\":[\"Pri\"],\"addLines\":[\"Priya bakes bread.\"],\"note\":\"Ask about the bakery.\"}", &output);
    _ = try store.topicSave("{\"id\":0,\"addLines\":[\"Likes tea.\"]}", &output);
    try store.setRowsEncrypted(true);
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));

    var request = try recallRequest(.{ .texts = &.{"Pri and I talked about the morning walk"}, .latest = "Pri and I talked about the morning walk", .wantAbout = true });
    defer request.deinit(std.testing.allocator);
    var parsed = try recallJson(store, &request, .{ .vector = &recall_query });
    defer parsed.deinit();
    var ids: [4]i64 = undefined;
    try std.testing.expectEqualSlices(i64, &.{1}, recallTopicIds(parsed.value, &ids));
    const page = jsonGet(jsonGet(parsed.value, "topics").array.items[0], "pageText").string;
    try std.testing.expect(std.mem.indexOf(u8, page, "Priya bakes bread.") != null);
    try std.testing.expect(std.mem.endsWith(u8, page, "Ask about the bakery."));
    try std.testing.expect(std.mem.indexOf(u8, jsonGet(parsed.value, "about").string, "Likes tea.") != null);
    const sources = jsonGet(parsed.value, "sources").array.items;
    try std.testing.expectEqual(@as(usize, 1), sources.len);
    try std.testing.expectEqualStrings("Morning walk", jsonGet(sources[0], "title").string);
    try std.testing.expectEqualStrings("Walked without headphones.", jsonGet(sources[0], "text").string);
}

// --- The move into Your notes ---

fn moveNote(store: *Store, a: std.mem.Allocator, topic_id: i64) ![]const u8 {
    return store.topicNote(a, topic_id);
}

/// Old rows as a journal that used the facts and events tabs would hold them: a
/// Dream row nobody touched, a row a person added, one a person edited, one a person
/// pinned, and one a person hid.
fn insertOldMemories(store: *Store) !void {
    const vec = [_]f32{ 1, 0, 0 };
    const model = "nomic-embed-text:v1.5";
    // Dream wrote these: ids 1 to 4 are facts, and 1 and 2 are events.
    const facts = [_]NewFact{
        .{ .kind = "profile", .subject = "user", .fact = "Dream profile nobody touched", .embedding = null },
        .{ .kind = "fact", .subject = "Priya", .fact = "Priya is edited later", .embedding = &vec },
        .{ .kind = "fact", .subject = "Priya", .fact = "Dream fact nobody touched", .embedding = &vec },
        .{ .kind = "fact", .subject = "Sam", .fact = "Sam was hidden", .embedding = &vec },
    };
    const events = [_]NewEvent{
        .{ .event = "Dream event nobody touched", .occurred_at = "2026-08-01", .embedding = &vec },
        .{ .event = "Dream event a person pinned", .occurred_at = "2026-08-28", .embedding = &vec },
    };
    _ = try store.commitDreamMemory(.entry, 1, &facts, &events, model);
    // A person edits fact 2, and hides fact 4, which keeps it, hidden.
    _ = try store.saveMemory(.{ .id = 2, .kind = .fact, .subject = "Priya", .fact = "Priya was edited by hand", .embedding = &vec, .model_name = model });
    try store.deleteMemory(.fact, 4);
    // A person pins event 2.
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE episodic_event SET pinned = 1 WHERE id = 2;" }}) == .ok);
    // A person adds a profile sentence, a fact about Priya and one about Bo, whose
    // topic does not exist, and an event.
    _ = try store.saveMemory(.{ .kind = .profile, .fact = "Is vegetarian", .model_name = "user" });
    _ = try store.saveMemory(.{ .kind = .fact, .subject = "priya", .fact = "Is allergic to nuts", .embedding = &vec, .model_name = model });
    _ = try store.saveMemory(.{ .kind = .fact, .subject = "Bo", .fact = "Plays chess", .embedding = &vec, .model_name = model });
    _ = try store.saveMemory(.{ .kind = .event, .event = "Ran a half marathon", .occurred_at = "2026-06-14", .embedding = &vec, .model_name = model });
    // A row a person added and then hid, which is not how the app hides one, but
    // a hidden row never moves whoever added it.
    _ = try store.saveMemory(.{ .kind = .fact, .subject = "Priya", .fact = "Hidden by hand", .embedding = &vec, .model_name = model });
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE semantic_fact SET hidden = 1 WHERE fact = 'Hidden by hand';" }}) == .ok);
}

test "the move puts what a person kept into Your notes, leaves out what they hid, and deletes the old rows" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    // A person's own note on About you is kept, and what moves comes after it.
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":0,\"note\":\"Mine.\"}", &output);
    try insertOldMemories(&store);
    try std.testing.expectEqual(@as(i64, 8), try rowsOf(&store, "SELECT count(*) AS n FROM semantic_fact;"));
    try std.testing.expectEqual(@as(i64, 3), try rowsOf(&store, "SELECT count(*) AS n FROM episodic_event;"));

    const moved = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(@as(usize, 2), moved.notes);
    try std.testing.expectEqual(@as(usize, 11), moved.deleted);

    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    // About you: the profile sentence, the fact about Bo, then the events, by id.
    // The edited fact and the one a person added go to Priya's note, whose topic
    // the subject names, ignoring case.
    try std.testing.expectEqualStrings(
        "Mine.\n\nIs vegetarian\nBo: Plays chess\n2026-08-28: Dream event a person pinned\n2026-06-14: Ran a half marathon",
        try moveNote(&store, a, 0),
    );
    try std.testing.expectEqualStrings("Priya was edited by hand\nIs allergic to nuts", try moveNote(&store, a, 1));
    // Nothing a person never touched moved, and nothing a person hid.
    for ([_][]const u8{ "Dream profile", "Dream fact nobody", "Dream event nobody", "Sam was hidden", "Hidden by hand" }) |text| {
        try std.testing.expect(std.mem.indexOf(u8, try moveNote(&store, a, 0), text) == null);
        try std.testing.expect(std.mem.indexOf(u8, try moveNote(&store, a, 1), text) == null);
    }
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM semantic_fact;"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM episodic_event;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM app_setting WHERE key = 'memory.moved_to_notes' AND value = 'done';"));
    // The notes show on the pages.
    try std.testing.expect(std.mem.endsWith(u8, try store.topicPageText(a, 1), "Your notes:\nPriya was edited by hand\nIs allergic to nuts"));

    // Run again: nothing more moves, and nothing is added twice.
    const again = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(NotesMove{}, again);
    try std.testing.expectEqualStrings("Priya was edited by hand\nIs allergic to nuts", try moveNote(&store, a, 1));
}

test "a fact about a topic that is hidden goes to About you with its subject" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "UPDATE topic SET hidden = 1 WHERE id = 1;" }}) == .ok);
    _ = try store.saveMemory(.{ .kind = .fact, .subject = "Priya", .fact = "Is allergic to nuts", .embedding = &.{ 1, 0, 0 }, .model_name = "m" });
    _ = try store.moveMemoriesIntoNotes();
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqualStrings("Priya: Is allergic to nuts", try moveNote(&store, arena.allocator(), 0));
    try std.testing.expectEqualStrings("", try moveNote(&store, arena.allocator(), 1));
}

test "the move with nothing to move records itself and deletes nothing it should keep" {
    var store = try testStore();
    defer store.deinit();
    // Only a row Dream wrote and nobody touched.
    const facts = [_]NewFact{.{ .kind = "profile", .subject = "user", .fact = "Dream profile", .embedding = null }};
    _ = try store.commitDreamMemory(.entry, 1, &facts, &.{}, "m");
    const moved = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(@as(usize, 0), moved.notes);
    try std.testing.expectEqual(@as(usize, 1), moved.deleted);
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note;"));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM app_setting WHERE key = 'memory.moved_to_notes' AND value = 'done';"));
    try std.testing.expectEqual(NotesMove{}, try store.moveMemoriesIntoNotes());
}

test "a move that stopped after its notes only deletes the next time, and never appends twice" {
    var store = try testEmptyStore();
    defer store.deinit();
    try insertPriyaPage(&store);
    _ = try store.saveMemory(.{ .kind = .profile, .fact = "Is vegetarian", .model_name = "user" });

    // The app stopped after the exec that wrote the notes and the record, and
    // before the delete. The notes hold the line, and the record says done.
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"id\":0,\"note\":\"Is vegetarian\"}", &output);
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO app_setting (key, value) VALUES ('memory.moved_to_notes', 'done');" }}) == .ok);

    const moved = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(@as(usize, 0), moved.notes);
    try std.testing.expectEqual(@as(usize, 1), moved.deleted);
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqualStrings("Is vegetarian", try moveNote(&store, arena.allocator(), 0));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM semantic_fact;"));
}

test "a move of more notes than one write holds goes in batches and resumes where it stopped" {
    var store = try testEmptyStore();
    defer store.deinit();
    const total: i64 = 70;
    var id: i64 = 1;
    while (id <= total) : (id += 1) {
        var name_buf: [16]u8 = undefined;
        const name = try std.fmt.bufPrint(&name_buf, "Name{d}", .{id});
        try std.testing.expect(store.db.exec(&.{.{
            .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (?1, 'person', ?2, 'dream');",
            .params = &.{ .{ .integer = id }, .{ .text = name } },
        }}) == .ok);
        var fact_buf: [32]u8 = undefined;
        const fact = try std.fmt.bufPrint(&fact_buf, "Fact about {d}", .{id});
        _ = try store.saveMemory(.{ .kind = .fact, .subject = name, .fact = fact, .embedding = &.{ 1, 0, 0 }, .model_name = "m" });
    }

    // The first write finished the first 60 notes and stopped. Its record holds the last.
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    id = 1;
    while (id <= 60) : (id += 1) {
        try std.testing.expect(store.db.exec(&.{.{
            .sql = "INSERT INTO topic_note (topic_id, note) VALUES (?1, ?2);",
            .params = &.{ .{ .integer = id }, .{ .text = try std.fmt.allocPrint(a, "Fact about {d}", .{id}) } },
        }}) == .ok);
    }
    try std.testing.expect(store.db.exec(&.{.{ .sql = "INSERT INTO app_setting (key, value) VALUES ('memory.moved_to_notes', '60');" }}) == .ok);

    const moved = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(@as(usize, 10), moved.notes);
    try std.testing.expectEqual(@as(i64, total), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note;"));
    try std.testing.expectEqualStrings("Fact about 1", try moveNote(&store, a, 1));
    try std.testing.expectEqualStrings("Fact about 70", try moveNote(&store, a, 70));
    try std.testing.expectEqual(@as(i64, 1), try rowsOf(&store, "SELECT count(*) AS n FROM app_setting WHERE key = 'memory.moved_to_notes' AND value = 'done';"));
    try std.testing.expectEqual(@as(i64, 0), try rowsOf(&store, "SELECT count(*) AS n FROM semantic_fact;"));
}

test "a move of a hundred notes writes them all, in batches, from the start" {
    var store = try testEmptyStore();
    defer store.deinit();
    var id: i64 = 1;
    while (id <= 100) : (id += 1) {
        var name_buf: [16]u8 = undefined;
        const name = try std.fmt.bufPrint(&name_buf, "Name{d}", .{id});
        try std.testing.expect(store.db.exec(&.{.{
            .sql = "INSERT INTO topic (id, kind, name, origin) VALUES (?1, 'person', ?2, 'dream');",
            .params = &.{ .{ .integer = id }, .{ .text = name } },
        }}) == .ok);
        _ = try store.saveMemory(.{ .kind = .fact, .subject = name, .fact = "Likes tea", .embedding = &.{ 1, 0, 0 }, .model_name = "m" });
    }
    const moved = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(@as(usize, 100), moved.notes);
    try std.testing.expectEqual(@as(usize, 100), moved.lines);
    try std.testing.expectEqual(@as(i64, 100), try rowsOf(&store, "SELECT count(*) AS n FROM topic_note WHERE note = 'Likes tea';"));
    try std.testing.expectEqual(NotesMove{}, try store.moveMemoriesIntoNotes());
}

test "the move reads and writes through encryption" {
    var rig: EncRig = undefined;
    try rig.init("correct horse");
    defer rig.deinit();
    const store = &rig.store;
    try store.replaceSummary(1, "Walked.", &.{ 1, 0, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    var output: [256]u8 = undefined;
    _ = try store.topicSave("{\"name\":\"Priya\",\"kind\":\"person\",\"note\":\"Mine.\"}", &output);
    _ = try store.saveMemory(.{ .kind = .fact, .subject = "Priya", .fact = "Is allergic to nuts", .embedding = &.{ 1, 0, 0 }, .model_name = "m" });
    _ = try store.saveMemory(.{ .kind = .event, .event = "Ran a half marathon", .occurred_at = "2026-06-14", .embedding = &.{ 1, 0, 0 }, .model_name = "m" });
    try store.setRowsEncrypted(true);

    const moved = try store.moveMemoriesIntoNotes();
    try std.testing.expectEqual(@as(usize, 2), moved.notes);
    const raw = try rawText(store, "SELECT note FROM topic_note WHERE topic_id = 1;", "note");
    defer std.testing.allocator.free(raw);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(raw));
    const raw_about = try rawText(store, "SELECT note FROM topic_note WHERE topic_id = 0;", "note");
    defer std.testing.allocator.free(raw_about);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(raw_about));
    try std.testing.expect(!(try store.hasPlaintextProtectedFields()));
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqualStrings("Mine.\n\nIs allergic to nuts", try moveNote(store, arena.allocator(), 1));
    try std.testing.expectEqualStrings("2026-06-14: Ran a half marathon", try moveNote(store, arena.allocator(), 0));
}
