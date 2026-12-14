//! The models people pick in Settings: what a new chat starts with, Dream's
//! summary and embedding models, and Tidy's model. Each lives in the
//! `app_setting` table under its own key, next to the lock and onboarding
//! rows, so it needs no migration, and a missing row means the built-in
//! default. Only the loop thread reads or writes them.

const std = @import("std");
const native_sdk = @import("native_sdk");
const journal = @import("journal.zig");
const ollama = @import("ollama.zig");

const relational = native_sdk.relational_store;

pub const chat_model_key = "chat.default_model";
pub const chat_thinking_key = "chat.default_thinking";
pub const chat_context_key = "chat.default_context_length";
pub const summary_model_key = "dream.summary_model";
pub const embed_model_key = "dream.embed_model";
pub const tidy_model_key = "tidy.model";

const upsert_sql = "INSERT INTO app_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value;";
const delete_sql = "DELETE FROM app_setting WHERE key = ?1;";

/// The context lengths Chat offers run from 4K to 256K. The page's list is in
/// `frontend/src/lib/chat/model-prefs.ts`.
pub const min_context_length: u32 = 4096;
pub const max_context_length: u32 = 262_144;

pub const Settings = struct {
    /// What a new chat starts with. An empty model, or null, means none was
    /// picked, and the page chooses as it did before Settings had these.
    chat_model: ollama.ModelName = .{},
    chat_thinking: ?bool = null,
    chat_context_length: ?u32 = null,
    /// Empty means the built-in default.
    summary_model: ollama.ModelName = .{},
    /// A family from `ollama.embed_models`, or empty for the default.
    embed_model: ollama.ModelName = .{},
    tidy_model: ollama.ModelName = .{},

    /// Read every row. A row Sage would not write, such as a name Ollama would
    /// not accept, reads as no row.
    pub fn load(allocator: std.mem.Allocator, db: *native_sdk.RelationalStore) !Settings {
        var rows = journal.KvRows.init(allocator);
        defer rows.deinit();
        const outcome = db.query(
            "SELECT key, value FROM app_setting WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6);",
            &.{
                .{ .text = chat_model_key },
                .{ .text = chat_thinking_key },
                .{ .text = chat_context_key },
                .{ .text = summary_model_key },
                .{ .text = embed_model_key },
                .{ .text = tidy_model_key },
            },
            &rows,
            journal.KvRows.collect,
        );
        if (outcome != .ok) return error.SqliteQueryFailed;
        if (rows.failed) return error.SqlitePageFailed;
        var settings: Settings = .{};
        for (rows.rows.items) |row| settings.apply(row.key, row.value);
        return settings;
    }

    fn apply(self: *Settings, key: []const u8, value: []const u8) void {
        if (std.mem.eql(u8, key, chat_model_key)) {
            if (ollama.validModelName(value)) self.chat_model = ollama.ModelName.init(value, .exact, .saved);
        } else if (std.mem.eql(u8, key, chat_thinking_key)) {
            self.chat_thinking = parseBool(value);
        } else if (std.mem.eql(u8, key, chat_context_key)) {
            self.chat_context_length = parseContextLength(value);
        } else if (std.mem.eql(u8, key, summary_model_key)) {
            if (ollama.validModelName(value)) self.summary_model = ollama.ModelName.init(value, .exact, .saved);
        } else if (std.mem.eql(u8, key, embed_model_key)) {
            if (ollama.embedModelFor(value)) |entry| self.embed_model = ollama.ModelName.init(entry.family, .family, .saved);
        } else if (std.mem.eql(u8, key, tidy_model_key)) {
            if (ollama.validModelName(value)) self.tidy_model = ollama.ModelName.init(value, .exact, .saved);
        }
    }

    /// Save the fields `payload` names, and keep the rest. A field set to null
    /// or "" goes back to the default. The embedding model is not here: it
    /// changes with `journal.Store.switchEmbedModel`, which embeds everything
    /// again. On success `self` holds what was saved.
    pub fn save(self: *Settings, allocator: std.mem.Allocator, db: *native_sdk.RelationalStore, payload: []const u8) !void {
        var parsed = std.json.parseFromSlice(std.json.Value, allocator, payload, .{}) catch return error.InvalidRequest;
        defer parsed.deinit();
        if (parsed.value != .object) return error.InvalidRequest;
        const fields = parsed.value.object;

        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const scratch = arena.allocator();
        var statements: std.ArrayList(relational.Statement) = .empty;
        var next = self.*;

        if (fields.get("chatModel")) |value| {
            const name = try modelField(value);
            next.chat_model = if (name.len == 0) .{} else ollama.ModelName.init(name, .exact, .saved);
            try statements.append(scratch, try writeOrClear(scratch, chat_model_key, name));
        }
        if (fields.get("chatThinking")) |value| {
            switch (value) {
                .null => {
                    next.chat_thinking = null;
                    try statements.append(scratch, try writeOrClear(scratch, chat_thinking_key, ""));
                },
                .bool => |on| {
                    next.chat_thinking = on;
                    try statements.append(scratch, try writeOrClear(scratch, chat_thinking_key, if (on) "true" else "false"));
                },
                else => return error.InvalidRequest,
            }
        }
        if (fields.get("chatContextLength")) |value| {
            switch (value) {
                .null => {
                    next.chat_context_length = null;
                    try statements.append(scratch, try writeOrClear(scratch, chat_context_key, ""));
                },
                .integer => |tokens| {
                    if (tokens < min_context_length or tokens > max_context_length) return error.InvalidRequest;
                    next.chat_context_length = @intCast(tokens);
                    const text = try std.fmt.allocPrint(scratch, "{d}", .{tokens});
                    try statements.append(scratch, try writeOrClear(scratch, chat_context_key, text));
                },
                else => return error.InvalidRequest,
            }
        }
        if (fields.get("summaryModel")) |value| {
            const name = try modelField(value);
            next.summary_model = if (name.len == 0) .{} else ollama.ModelName.init(name, .exact, .saved);
            try statements.append(scratch, try writeOrClear(scratch, summary_model_key, name));
        }
        if (fields.get("tidyModel")) |value| {
            const name = try modelField(value);
            next.tidy_model = if (name.len == 0) .{} else ollama.ModelName.init(name, .exact, .saved);
            try statements.append(scratch, try writeOrClear(scratch, tidy_model_key, name));
        }
        if (statements.items.len == 0) return;
        if (db.exec(statements.items) != .ok) return error.SqliteWriteFailed;
        self.* = next;
    }

    /// The statement that saves the embedding model, for the one write that
    /// also clears the old vectors. `family` must be in `ollama.embed_models`,
    /// and the default's family deletes the row.
    pub fn embedModelStatement(scratch: std.mem.Allocator, family: []const u8) !relational.Statement {
        const entry = ollama.embedModelFor(family) orelse return error.InvalidRequest;
        const value = if (std.mem.eql(u8, entry.family, ollama.model_prefix)) "" else entry.family;
        return writeOrClear(scratch, embed_model_key, value);
    }

    /// Record a switch that `embedModelStatement` wrote.
    pub fn setEmbedModel(self: *Settings, family: []const u8) void {
        const entry = ollama.embedModelFor(family) orelse return;
        self.embed_model = if (std.mem.eql(u8, entry.family, ollama.model_prefix)) .{} else ollama.ModelName.init(entry.family, .family, .saved);
    }

    /// `settings.models`: what each picker shows and where it came from. The
    /// `SAGE_*_MODEL` variables in `env` win over a saved choice.
    pub fn writeJson(self: *const Settings, env: ollama.ModelPrefixes, writer: *std.Io.Writer) !void {
        const models = resolve(env, self.*);
        try writer.writeAll("{\"chat\":{\"model\":");
        try writeOptionalName(writer, &self.chat_model);
        try writer.writeAll(",\"thinking\":");
        if (self.chat_thinking) |on| try writer.writeAll(if (on) "true" else "false") else try writer.writeAll("null");
        try writer.writeAll(",\"contextLength\":");
        if (self.chat_context_length) |tokens| try writer.print("{d}", .{tokens}) else try writer.writeAll("null");
        try writer.writeAll("},\"summaryModel\":");
        try writeChoice(writer, &models.summary);
        try writer.writeAll(",\"embedModel\":");
        try writeChoice(writer, &models.embed);
        try writer.writeAll(",\"tidyModel\":");
        try writeChoice(writer, &models.tidy);
        try writer.writeAll(",\"embedModels\":[");
        for (ollama.embed_models, 0..) |entry, index| {
            if (index > 0) try writer.writeByte(',');
            try writer.writeAll("{\"family\":");
            try journal.writeJsonStringStreaming(writer, entry.family);
            try writer.writeAll(",\"tag\":");
            try journal.writeJsonStringStreaming(writer, entry.tag);
            try writer.writeByte('}');
        }
        try writer.writeAll("],\"defaults\":{\"summaryModel\":");
        try journal.writeJsonStringStreaming(writer, ollama.summary_model);
        try writer.writeAll(",\"embedModel\":");
        try journal.writeJsonStringStreaming(writer, ollama.model_prefix);
        try writer.writeAll(",\"tidyModel\":");
        try journal.writeJsonStringStreaming(writer, ollama.tidy_model);
        try writer.writeAll("}}");
    }
};

/// The models each job uses: a `SAGE_*_MODEL` variable first, then the
/// Settings choice, then the built-in default. `env` comes from
/// `ollama.ModelPrefixes.fromEnv`, which holds the defaults where no variable
/// is set.
pub fn resolve(env: ollama.ModelPrefixes, settings: Settings) ollama.ModelPrefixes {
    var models = env;
    if (env.summary.source != .env and settings.summary_model.len > 0) models.summary = settings.summary_model;
    if (env.embed.source != .env and settings.embed_model.len > 0) models.embed = settings.embed_model;
    if (settings.tidy_model.len > 0) models.tidy = settings.tidy_model;
    return models;
}

fn writeChoice(writer: *std.Io.Writer, model: *const ollama.ModelName) !void {
    try writer.writeAll("{\"name\":");
    try journal.writeJsonStringStreaming(writer, model.text());
    try writer.writeAll(",\"source\":\"");
    try writer.writeAll(@tagName(model.source));
    try writer.writeAll("\"}");
}

fn writeOptionalName(writer: *std.Io.Writer, model: *const ollama.ModelName) !void {
    if (model.len == 0) return writer.writeAll("null");
    try journal.writeJsonStringStreaming(writer, model.text());
}

/// A model name from the page: a name Ollama would accept, or "" for null.
fn modelField(value: std.json.Value) ![]const u8 {
    switch (value) {
        .null => return "",
        .string => |name| {
            if (name.len == 0) return "";
            if (!ollama.validModelName(name)) return error.InvalidRequest;
            return name;
        },
        else => return error.InvalidRequest,
    }
}

/// An upsert of `value`, or a delete when it is empty.
fn writeOrClear(scratch: std.mem.Allocator, key: []const u8, value: []const u8) !relational.Statement {
    if (value.len == 0) {
        const list = try scratch.alloc(relational.Value, 1);
        list[0] = .{ .text = key };
        return .{ .sql = delete_sql, .params = list };
    }
    const list = try scratch.alloc(relational.Value, 2);
    list[0] = .{ .text = key };
    list[1] = .{ .text = try scratch.dupe(u8, value) };
    return .{ .sql = upsert_sql, .params = list };
}

fn parseBool(text: []const u8) ?bool {
    if (std.mem.eql(u8, text, "true")) return true;
    if (std.mem.eql(u8, text, "false")) return false;
    return null;
}

fn parseContextLength(text: []const u8) ?u32 {
    const tokens = std.fmt.parseInt(u32, text, 10) catch return null;
    if (tokens < min_context_length or tokens > max_context_length) return null;
    return tokens;
}

fn testDb() !native_sdk.RelationalStore {
    const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &journal.migrations);
    return switch (open_result.outcome) {
        .ok => open_result.database.?,
        else => error.SqliteMigrationFailed,
    };
}

fn expectContains(haystack: []const u8, needle: []const u8) !void {
    if (std.mem.indexOf(u8, haystack, needle) == null) {
        std.debug.print("missing {s} in {s}\n", .{ needle, haystack });
        return error.TestExpectedContains;
    }
}

test "a fresh journal uses the built-in models" {
    var db = try testDb();
    defer db.deinit();
    const settings = try Settings.load(std.testing.allocator, &db);
    const models = resolve(.{}, settings);
    try std.testing.expectEqualStrings(ollama.summary_model, models.summary.text());
    try std.testing.expectEqual(ollama.Source.default, models.summary.source);
    try std.testing.expectEqualStrings(ollama.model_prefix, models.embed.text());
    try std.testing.expectEqualStrings(ollama.tidy_model, models.tidy.text());
    try std.testing.expect(settings.chat_thinking == null and settings.chat_context_length == null and settings.chat_model.len == 0);
}

test "saved choices survive a relaunch and win over the defaults" {
    var db = try testDb();
    defer db.deinit();
    var settings = try Settings.load(std.testing.allocator, &db);
    try settings.save(std.testing.allocator, &db, "{\"chatModel\":\"gpt-oss:20b\",\"chatThinking\":false,\"chatContextLength\":65536,\"summaryModel\":\"gpt-oss:20b\",\"tidyModel\":\"lfm2.5:8b\"}");

    const again = try Settings.load(std.testing.allocator, &db);
    try std.testing.expectEqualStrings("gpt-oss:20b", again.chat_model.text());
    try std.testing.expectEqual(@as(?bool, false), again.chat_thinking);
    try std.testing.expectEqual(@as(?u32, 65536), again.chat_context_length);
    const models = resolve(.{}, again);
    try std.testing.expectEqualStrings("gpt-oss:20b", models.summary.text());
    try std.testing.expectEqual(ollama.Match.exact, models.summary.match);
    try std.testing.expectEqual(ollama.Source.saved, models.summary.source);
    try std.testing.expectEqualStrings("lfm2.5:8b", models.tidy.text());
}

test "a SAGE_*_MODEL variable wins over a saved choice" {
    var db = try testDb();
    defer db.deinit();
    var settings = try Settings.load(std.testing.allocator, &db);
    try settings.save(std.testing.allocator, &db, "{\"summaryModel\":\"gpt-oss:20b\"}");
    var env_map = std.process.Environ.Map.init(std.testing.allocator);
    defer env_map.deinit();
    try env_map.put("SAGE_SUMMARY_MODEL", "qwen3:4b");
    const models = resolve(ollama.ModelPrefixes.fromEnv(&env_map), settings);
    try std.testing.expectEqualStrings("qwen3:4b", models.summary.text());
    try std.testing.expectEqual(ollama.Source.env, models.summary.source);
    try std.testing.expectEqual(ollama.Match.prefix, models.summary.match);

    var output: [2048]u8 = undefined;
    var writer = std.Io.Writer.fixed(&output);
    try settings.writeJson(ollama.ModelPrefixes.fromEnv(&env_map), &writer);
    try expectContains(writer.buffered(), "\"summaryModel\":{\"name\":\"qwen3:4b\",\"source\":\"env\"}");
}

test "null or an empty name goes back to the default" {
    var db = try testDb();
    defer db.deinit();
    var settings = try Settings.load(std.testing.allocator, &db);
    try settings.save(std.testing.allocator, &db, "{\"summaryModel\":\"gpt-oss:20b\",\"chatThinking\":true}");
    try settings.save(std.testing.allocator, &db, "{\"summaryModel\":null,\"chatThinking\":null}");
    const again = try Settings.load(std.testing.allocator, &db);
    try std.testing.expectEqual(@as(usize, 0), again.summary_model.len);
    try std.testing.expect(again.chat_thinking == null);
    try std.testing.expectEqualStrings(ollama.summary_model, resolve(.{}, again).summary.text());
}

test "a save refuses a bad name or context length and writes nothing" {
    var db = try testDb();
    defer db.deinit();
    var settings = try Settings.load(std.testing.allocator, &db);
    try std.testing.expectError(error.InvalidRequest, settings.save(std.testing.allocator, &db, "{\"summaryModel\":\"bad name\"}"));
    try std.testing.expectError(error.InvalidRequest, settings.save(std.testing.allocator, &db, "{\"chatContextLength\":10}"));
    try std.testing.expectError(error.InvalidRequest, settings.save(std.testing.allocator, &db, "{\"chatThinking\":\"yes\"}"));
    try std.testing.expectError(error.InvalidRequest, settings.save(std.testing.allocator, &db, "[]"));
    const again = try Settings.load(std.testing.allocator, &db);
    try std.testing.expectEqual(@as(usize, 0), again.summary_model.len);
    try std.testing.expect(again.chat_context_length == null);
}

test "only a listed embedding model can be saved, and the default deletes the row" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectError(error.InvalidRequest, Settings.embedModelStatement(arena.allocator(), "all-minilm"));
    const statement = try Settings.embedModelStatement(arena.allocator(), "nomic-embed-text:latest");
    try std.testing.expectEqualStrings(delete_sql, statement.sql);

    var db = try testDb();
    defer db.deinit();
    try std.testing.expect(db.exec(&.{.{ .sql = upsert_sql, .params = &.{ .{ .text = embed_model_key }, .{ .text = "all-minilm" } } }}) == .ok);
    const settings = try Settings.load(std.testing.allocator, &db);
    try std.testing.expectEqual(@as(usize, 0), settings.embed_model.len);
}
