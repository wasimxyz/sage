const std = @import("std");
const builtin = @import("builtin");
const build_options = @import("build_options");
const runner = @import("runner");
const native_sdk = @import("native_sdk");
const journal = @import("journal.zig");
const import_mod = @import("import.zig");
const export_mod = @import("export.zig");
const keychain = @import("keychain.zig");
const lock_mod = @import("lock.zig");
const menu = @import("menu.zig");
const update_sheet = @import("update_sheet.zig");
const microphone = @import("microphone.zig");
const session_lock = @import("session_lock.zig");
const quit_save = @import("quit_save.zig");
const ollama = @import("ollama.zig");
const onboarding_mod = @import("onboarding.zig");
const model_settings = @import("model_settings.zig");
const touchid = @import("touchid.zig");
const vault_mod = @import("vault.zig");
const window_chrome = @import("window.zig");
const agent_server = @import("agent_server.zig");
const chat_relay = @import("chat_relay.zig");
const eve_sidecar = @import("eve_sidecar.zig");
const ollama_server = @import("ollama_server.zig");
const dream = @import("dream.zig");
const dictation_mod = @import("dictation.zig");
const display_awake = @import("display_awake.zig");
const speech_apple = @import("speech_apple.zig");
const memory_feature = @import("memory_feature.zig");
const launch = @import("launch.zig");

pub const panic = std.debug.FullPanic(native_sdk.debug.capturePanic);

// Keep command names, the packaged origins, and external-link prefixes in
// sync with app.json (`bridge.commands` and `security.navigation`).
// `make dev` sets NATIVE_SDK_MODE=dev, and a development build adds the Vite
// origin then. A build Sage ships never does (`src/launch.zig`).
// `zero://inline` is the automation server's origin for bridge round-trips;
// only builds compiled with -Dautomation=true carry it, so smoke tests can
// drive the bridge without widening the packaged app's policy.
const app_origin = "zero://app";
const vite_origin = "http://127.0.0.1:5173";
const inline_origin = "zero://inline";
const navigation_origins_packaged = [_][]const u8{app_origin};
const navigation_origins_dev = [_][]const u8{ app_origin, vite_origin };
const bridge_origins_app = [_][]const u8{app_origin};
const bridge_origins_app_inline = [_][]const u8{ app_origin, inline_origin };
const bridge_origins_dev = [_][]const u8{ app_origin, vite_origin };
const bridge_origins_dev_inline = [_][]const u8{ app_origin, vite_origin, inline_origin };
const external_link_urls = [_][]const u8{
    "https://canirun.ai",
    "https://canirun.ai/*",
    "https://www.canirun.ai",
    "https://www.canirun.ai/*",
};
const command_names = [_][]const u8{
    "journal.list",
    "journal.get",
    "journal.search",
    "journal.save",
    "journal.delete",
    "journal.readFile",
    "journal.importDialog",
    "journal.export",
    "journal.exportDialog",
    "data.counts",
    "data.deleteEntries",
    "data.deleteConversations",
    "data.deleteEmbeddings",
    "data.deleteMemories",
    "data.deleteAll",
    "embeddings.status",
    "embeddings.generate",
    "embeddings.pending",
    "dream.start",
    "dream.status",
    "memory.search",
    "memory.topics",
    "memory.topic",
    "memory.topicSave",
    "memory.topicMerge",
    "memory.topicDelete",
    "features.get",
    "window.drag",
    "window.alignTitlebar",
    "lock.status",
    "lock.setIdleTimeout",
    "lock.unlock",
    "lock.unlockTouchId",
    "lock.unlockRecoveryKey",
    "lock.setPassword",
    "lock.removePassword",
    "lock.disable",
    "lock.setTouchId",
    "lock.saved",
    "quit.saved",
    "encryption.enable",
    "encryption.disable",
    "encryption.newRecoveryKey",
    "encryption.saveRecoveryKey",
    "encryption.scrub",
    "chat.list",
    "chat.search",
    "chat.get",
    "chat.save",
    "chat.savePrefs",
    "chat.rename",
    "chat.delete",
    "chat.agent",
    "chat.agentToken",
    "chat.request",
    "chat.requestCancel",
    "agent.instructions.get",
    "agent.instructions.save",
    "ollama.models",
    "ollama.start",
    "ollama.pull",
    "ollama.pulls",
    "ollama.pullCancel",
    "ollama.delete",
    "system.hardware",
    "onboarding.status",
    "onboarding.save",
    "onboarding.reminderShown",
    "onboarding.remindersOff",
    "ollama.setupStatus",
    "dictation.status",
    "dictation.start",
    "dictation.stop",
    "dictation.openSettings",
    "dictation.downloadModel",
    "journal.tidy",
    "settings.models",
    "settings.saveModels",
    "dream.stop",
    "dream.switchEmbedModel",
    "ollama.modelInfo",
};
const async_handler_count = 15;

fn navigationOrigins(dev_mode: bool) []const []const u8 {
    if (dev_mode) return &navigation_origins_dev;
    return &navigation_origins_packaged;
}

fn bridgeOrigins(dev_mode: bool) []const []const u8 {
    if (dev_mode and build_options.automation) return &bridge_origins_dev_inline;
    if (dev_mode) return &bridge_origins_dev;
    if (build_options.automation) return &bridge_origins_app_inline;
    return &bridge_origins_app;
}

fn commandPolicy(dev_mode: bool, out: []native_sdk.BridgeCommandPolicy) []const native_sdk.BridgeCommandPolicy {
    const origins = bridgeOrigins(dev_mode);
    std.debug.assert(out.len == command_names.len);
    for (command_names, out) |name, *slot| {
        slot.* = .{ .name = name, .origins = origins };
    }
    return out;
}

/// Whether this build may follow the variables `src/launch.zig` lists.
const development_build = launch.isDevelopmentBuild(builtin.mode, build_options.automation);

/// The page the window loads. Only dev mode takes the address from
/// NATIVE_SDK_FRONTEND_URL, which `native dev` sets to the Vite server.
fn frontendSource(dev_mode: bool, env_map: *std.process.Environ.Map) native_sdk.WebViewSource {
    const config: native_sdk.frontend.Config = .{ .dist = "frontend/dist", .entry = "index.html" };
    if (dev_mode) return native_sdk.frontend.sourceFromEnv(env_map, config);
    return native_sdk.frontend.productionSource(config);
}

test "only dev mode takes the page address from the environment" {
    var env = std.process.Environ.Map.init(std.testing.allocator);
    defer env.deinit();
    try env.put("NATIVE_SDK_FRONTEND_URL", vite_origin ++ "/");
    const dev = frontendSource(true, &env);
    try std.testing.expectEqual(.url, dev.kind);
    try std.testing.expectEqualStrings(vite_origin ++ "/", dev.bytes);
    const shipped = frontendSource(false, &env);
    try std.testing.expectEqual(.assets, shipped.kind);
    try std.testing.expectEqualStrings(app_origin, shipped.asset_options.?.origin);
}

fn originListed(origins: []const []const u8, origin: []const u8) bool {
    for (origins) |allowed| {
        if (std.mem.eql(u8, allowed, origin)) return true;
    }
    return false;
}

/// Commands only automation builds act on, sent with
/// `native automate native-command <name>`. `make screenshots` uses them to
/// open a screen, to pick light or dark, and to zoom the page without a click.
const AutomationCommand = union(enum) {
    /// A hash route with dots for slashes, such as `chat.3` for `/chat/3`.
    /// The automation server refuses a command name with a slash in it.
    route: []const u8,
    appearance: window_chrome.Appearance,
    /// The page zoom in percent, such as `110`.
    zoom: u16,
};

const route_command_prefix = "app.route:";
const appearance_command_prefix = "app.appearance:";
const zoom_command_prefix = "app.zoom:";
const max_automation_route_len = 63;
const min_automation_zoom: u16 = 50;
const max_automation_zoom: u16 = 200;

fn parseAutomationCommand(name: []const u8) ?AutomationCommand {
    if (std.mem.startsWith(u8, name, route_command_prefix)) {
        const route = name[route_command_prefix.len..];
        if (!isAutomationRoute(route)) return null;
        return .{ .route = route };
    }
    if (std.mem.startsWith(u8, name, appearance_command_prefix)) {
        const value = name[appearance_command_prefix.len..];
        if (std.mem.eql(u8, value, "light")) return .{ .appearance = .light };
        if (std.mem.eql(u8, value, "dark")) return .{ .appearance = .dark };
    }
    if (std.mem.startsWith(u8, name, zoom_command_prefix)) {
        const percent = parseAutomationZoom(name[zoom_command_prefix.len..]) orelse return null;
        return .{ .zoom = percent };
    }
    return null;
}

/// A whole percent from 50 to 200, digits only, so no sign, fraction, or
/// stray character gets through.
fn parseAutomationZoom(value: []const u8) ?u16 {
    if (value.len == 0 or value.len > 3) return null;
    for (value) |char| switch (char) {
        '0'...'9' => {},
        else => return null,
    };
    const percent = std.fmt.parseInt(u16, value, 10) catch return null;
    if (percent < min_automation_zoom or percent > max_automation_zoom) return null;
    return percent;
}

/// Lowercase letters, digits, and dashes in parts joined by single dots, so
/// the path goes into the event's JSON as is.
fn isAutomationRoute(route: []const u8) bool {
    if (route.len == 0 or route.len > max_automation_route_len) return false;
    if (route[0] == '.' or route[route.len - 1] == '.') return false;
    if (std.mem.indexOf(u8, route, "..") != null) return false;
    for (route) |char| switch (char) {
        'a'...'z', '0'...'9', '.', '-' => {},
        else => return false,
    };
    return true;
}

/// `chat.3` becomes `/chat/3`.
fn automationRoutePath(route: []const u8, buffer: []u8) ![]const u8 {
    if (route.len + 1 > buffer.len) return error.NoSpaceLeft;
    buffer[0] = '/';
    for (route, buffer[1 .. route.len + 1]) |char, *slot| {
        slot.* = if (char == '.') '/' else char;
    }
    return buffer[0 .. route.len + 1];
}

fn emitAutomationRoute(runtime: *native_sdk.Runtime, route: []const u8) !void {
    var path_buffer: [max_automation_route_len + 1]u8 = undefined;
    const path = try automationRoutePath(route, &path_buffer);
    var buffer: [max_automation_route_len + 16]u8 = undefined;
    const detail = try std.fmt.bufPrint(&buffer, "{{\"path\":\"{s}\"}}", .{path});
    try runtime.emitWindowEvent(1, "automation:route", detail);
}

test "automation commands parse routes, appearances, and zoom" {
    try std.testing.expectEqualStrings("chat.3", parseAutomationCommand("app.route:chat.3").?.route);
    try std.testing.expectEqualStrings("settings.models", parseAutomationCommand("app.route:settings.models").?.route);
    try std.testing.expectEqualStrings("chat.new", parseAutomationCommand("app.route:chat.new").?.route);
    try std.testing.expectEqualStrings("journal", parseAutomationCommand("app.route:journal").?.route);
    try std.testing.expectEqual(window_chrome.Appearance.dark, parseAutomationCommand("app.appearance:dark").?.appearance);
    try std.testing.expectEqual(window_chrome.Appearance.light, parseAutomationCommand("app.appearance:light").?.appearance);
    try std.testing.expectEqual(@as(u16, 110), parseAutomationCommand("app.zoom:110").?.zoom);
    try std.testing.expectEqual(@as(u16, 100), parseAutomationCommand("app.zoom:100").?.zoom);
    try std.testing.expectEqual(@as(u16, 50), parseAutomationCommand("app.zoom:50").?.zoom);
    try std.testing.expectEqual(@as(u16, 200), parseAutomationCommand("app.zoom:200").?.zoom);
}

test "automation routes turn dots into slashes" {
    var buffer: [max_automation_route_len + 1]u8 = undefined;
    try std.testing.expectEqualStrings("/chat/3", try automationRoutePath("chat.3", &buffer));
    try std.testing.expectEqualStrings("/settings/models", try automationRoutePath("settings.models", &buffer));
    try std.testing.expectEqualStrings("/journal", try automationRoutePath("journal", &buffer));
}

test "automation commands refuse anything else" {
    try std.testing.expect(parseAutomationCommand("app.lock") == null);
    try std.testing.expect(parseAutomationCommand("app.route:") == null);
    try std.testing.expect(parseAutomationCommand("app.route:/chat/3") == null);
    try std.testing.expect(parseAutomationCommand("app.route:.chat") == null);
    try std.testing.expect(parseAutomationCommand("app.route:chat.") == null);
    try std.testing.expect(parseAutomationCommand("app.route:chat..3") == null);
    try std.testing.expect(parseAutomationCommand("app.route:chat.\"x") == null);
    try std.testing.expect(parseAutomationCommand("app.route:Chat") == null);
    try std.testing.expect(parseAutomationCommand("app.route:" ++ "a" ** (max_automation_route_len + 1)) == null);
    try std.testing.expect(parseAutomationCommand("app.appearance:auto") == null);
    try std.testing.expect(parseAutomationCommand("app.appearance:") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:49") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:201") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:1000") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:+110") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:-110") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:110.5") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:1_0") == null);
    try std.testing.expect(parseAutomationCommand("app.zoom:abc") == null);
    try std.testing.expect(parseAutomationCommand("app.sync") == null);
}

// The handlers only run in automation builds. Naming them here makes every
// test build compile them, so a break shows up in `make test` and not only
// in `make screenshots`.
test "automation-only handlers compile in every build" {
    _ = &emitAutomationRoute;
    _ = &window_chrome.setAppearance;
    _ = &window_chrome.setPageZoom;
}

test "packaged policy does not trust the vite origin" {
    try std.testing.expect(originListed(navigationOrigins(false), app_origin));
    try std.testing.expect(!originListed(navigationOrigins(false), vite_origin));
    try std.testing.expect(originListed(navigationOrigins(true), vite_origin));
    try std.testing.expect(!originListed(bridgeOrigins(false), vite_origin));
    try std.testing.expect(originListed(bridgeOrigins(false), app_origin));
    try std.testing.expect(originListed(bridgeOrigins(true), vite_origin));
    if (build_options.automation) {
        try std.testing.expect(originListed(bridgeOrigins(false), inline_origin));
        try std.testing.expect(originListed(bridgeOrigins(true), inline_origin));
    } else {
        try std.testing.expect(!originListed(bridgeOrigins(false), inline_origin));
        try std.testing.expect(!originListed(bridgeOrigins(true), inline_origin));
    }
    for (external_link_urls) |url| {
        try std.testing.expect(std.mem.indexOf(u8, url, vite_origin) == null);
    }

    var policy: [command_names.len]native_sdk.BridgeCommandPolicy = undefined;
    for (commandPolicy(false, &policy)) |command| {
        try std.testing.expect(!originListed(command.origins, vite_origin));
        try std.testing.expect(originListed(command.origins, app_origin));
    }
    for (commandPolicy(true, &policy)) |command| {
        try std.testing.expect(originListed(command.origins, vite_origin));
    }
}

test "the bridge takes calls from the Vite server only in dev mode" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const shipped = rig.app.bridge(false).policy;
    for (command_names) |name| {
        try std.testing.expect(!shipped.allows(name, vite_origin));
        try std.testing.expect(shipped.allows(name, app_origin));
    }
    const dev = rig.app.bridge(true).policy;
    for (command_names) |name| try std.testing.expect(dev.allows(name, vite_origin));
}

test "app.json lists the packaged origin only" {
    const raw = try std.Io.Dir.cwd().readFileAlloc(
        std.testing.io,
        "app.json",
        std.testing.allocator,
        .limited(64 * 1024),
    );
    defer std.testing.allocator.free(raw);
    const parsed = try std.json.parseFromSlice(
        std.json.Value,
        std.testing.allocator,
        raw,
        .{ .allocate = .alloc_always },
    );
    defer parsed.deinit();
    const root = parsed.value;
    try std.testing.expect(root == .object);

    const dev_url = root.object.get("frontend").?.object.get("dev").?.object.get("url").?;
    try std.testing.expect(dev_url == .string);
    try std.testing.expect(std.mem.startsWith(u8, dev_url.string, vite_origin));

    const allowed = root.object.get("security").?.object.get("navigation").?.object.get("allowed_origins").?;
    try std.testing.expect(allowed == .array);
    try std.testing.expectEqual(@as(usize, 1), allowed.array.items.len);
    try std.testing.expectEqualStrings(app_origin, allowed.array.items[0].string);

    const external = root.object.get("security").?.object.get("navigation").?.object.get("external_links").?.object.get("allowed_urls").?;
    try std.testing.expect(external == .array);
    for (external.array.items) |url| {
        try std.testing.expect(url == .string);
        try std.testing.expect(std.mem.indexOf(u8, url.string, vite_origin) == null);
    }

    const commands = root.object.get("bridge").?.object.get("commands").?;
    try std.testing.expect(commands == .array);
    try std.testing.expectEqual(command_names.len, commands.array.items.len);
    for (commands.array.items, command_names) |command, name| {
        try std.testing.expect(command == .object);
        const command_name = command.object.get("name").?;
        try std.testing.expectEqualStrings(name, command_name.string);
        const origins = command.object.get("origins").?;
        try std.testing.expect(origins == .array);
        try std.testing.expectEqual(@as(usize, 1), origins.array.items.len);
        try std.testing.expectEqualStrings(app_origin, origins.array.items[0].string);
    }
}

// Home was the old first screen. Sage now opens on a new chat, and the
// commands only Home sent are gone from both lists.
test "Home's bridge commands are gone" {
    const raw = try std.Io.Dir.cwd().readFileAlloc(
        std.testing.io,
        "app.json",
        std.testing.allocator,
        .limited(64 * 1024),
    );
    defer std.testing.allocator.free(raw);
    const parsed = try std.json.parseFromSlice(
        std.json.Value,
        std.testing.allocator,
        raw,
        .{ .allocate = .alloc_always },
    );
    defer parsed.deinit();

    const removed = [_][]const u8{ "home.feed", "system.calendar" };
    const commands = parsed.value.object.get("bridge").?.object.get("commands").?;
    try std.testing.expect(commands == .array);
    for (commands.array.items) |command| {
        const name = command.object.get("name").?.string;
        for (removed) |gone| try std.testing.expect(!std.mem.eql(u8, gone, name));
    }
    for (command_names) |name| {
        for (removed) |gone| try std.testing.expect(!std.mem.eql(u8, gone, name));
    }
}

const App = struct {
    env_map: *std.process.Environ.Map,
    /// What the launch environment turned on. Always the default in a build
    /// Sage ships.
    launch_mode: launch.Mode = .{},
    io: std.Io,
    app_id: [:0]const u8,
    /// Set for a journal in `SAGE_DATA_DIR`; see `dataDirKeychainService`.
    keychain_service: ?[:0]const u8 = null,
    store: journal.Store,
    lock: lock_mod.Lock,
    vault: vault_mod.Vault,
    onboarding: onboarding_mod.Onboarding,
    lock_queue: *LockQueue,
    services: ?native_sdk.platform.PlatformServices = null,
    runtime: ?*native_sdk.Runtime = null,
    /// True until Sage runs its one update check for this launch. See
    /// `checkForUpdatesOnceUnlocked`.
    update_check_pending: bool = false,
    lock_job: ?*LockJob = null,
    /// A lock was asked for and waits for the page to save the open entry.
    /// `finishSessionLock` runs when the page answers or the wait runs out.
    lock_waits_for_page: bool = false,
    /// The recovery key Sage just generated, normalized. It waits here until
    /// `encryption.enable` or `encryption.saveRecoveryKey` is called with the
    /// same text, so the web view can show a key but never choose one. Zeroed
    /// after use and when the session locks.
    recovery_candidate: ?[vault_mod.recovery_key_len]u8 = null,
    /// Whether FileVault is on, read with `fdesetup`. `on` is kept; `off` is
    /// read again after a while, so turning FileVault on clears the warning.
    file_vault: ?lock_mod.FileVault = null,
    file_vault_read_ms: i64 = 0,
    handlers: [command_names.len - async_handler_count]native_sdk.BridgeHandler = undefined,
    command_policy: [command_names.len]native_sdk.BridgeCommandPolicy = undefined,
    async_handlers: [async_handler_count]native_sdk.bridge.AsyncHandler = undefined,
    embed_queue: *EmbedQueue,
    dream_queue: *dream.Queue,
    dream_runner: dream.Runner = .{},
    /// Voice dictation: the microphone, the speech engine, and the text they
    /// produce. Only the loop thread calls into it.
    dictation: dictation_mod.Controller = .{},
    agent_queue: *agent_server.Queue,
    agent: agent_server.Server = .{},
    eve: eve_sidecar.Sidecar = .{},
    /// The Chat screen's requests to packaged Chat.
    chat_relay: chat_relay.Relay = .{},
    /// Ends the eve sessions of deleted chats, from a worker.
    session_end_queue: *SessionEndQueue,
    /// A worker is ending sessions, so no second one starts.
    session_end_running: bool = false,
    /// When the last worker started, so a session the Chat server keeps
    /// refusing is tried at most every `session_end_retry_ms`.
    session_end_last_ms: ?i64 = null,
    ollama_server: ollama_server.Server = .{},
    data_dir: []const u8 = &.{},
    memory_mode_ready: bool = false,
    /// The models the `SAGE_*_MODEL` variables name, or the built-in ones.
    /// Jobs take `currentModels`, which applies the Settings choices.
    models: ollama.ModelPrefixes = .{},
    /// The models picked in Settings, from `app_setting`.
    model_settings: model_settings.Settings = .{},
    /// Which journal is open, from `journal.Store.pageId`. The page reads it in
    /// `lock.status`. Null when Sage could not read or save it, and the page then
    /// saves no waiting deletes and runs none from an earlier launch.
    journal_id: ?[journal.page_id_len]u8 = null,
    /// Copies of the vault flags, set at launch and whenever a handler
    /// persists a change. Any pending flag means the journal is still securing.
    rewrite_pending: bool = false,
    disable_pending: bool = false,
    scrub_pending: bool = false,
    pull_state: ollama.PullState = .{},
    pull_abort: ollama.Abort = .{ .io = undefined },
    /// The folder the export picker returned, if the user has picked one and
    /// has not exported yet. `journal.export` accepts this folder and nothing
    /// else, so the web view cannot choose where the journal lands.
    export_picked: export_mod.PickedFolder = .{},
    /// The exact paths returned by the most recent import picker. The web view
    /// gets these paths to drive the import UI, but only this core copy grants
    /// journal.readFile access.
    import_picked_paths: [native_sdk.platform.max_dialog_paths_bytes]u8 = undefined,
    import_picked_paths_len: usize = 0,

    /// Where the Touch ID copy of the data key lives in the Keychain.
    fn keychainService(self: *const App) [:0]const u8 {
        return self.keychain_service orelse self.app_id;
    }

    fn app(self: *@This()) native_sdk.App {
        return .{
            .context = self,
            .name = "Sage",
            .source = native_sdk.frontend.productionSource(.{ .dist = "frontend/dist" }),
            .source_fn = source,
            .start_fn = start,
            .stop_fn = stop,
            .event_fn = onEvent,
        };
    }

    fn source(context: *anyopaque) anyerror!native_sdk.WebViewSource {
        const self: *@This() = @ptrCast(@alignCast(context));
        return frontendSource(self.launch_mode.dev, self.env_map);
    }

    fn start(context: *anyopaque, runtime: *native_sdk.Runtime) anyerror!void {
        const self: *App = @ptrCast(@alignCast(context));
        self.services = runtime.options.platform.services;
        self.runtime = runtime;
        self.chat_relay.wake = .{ .context = self, .wake_fn = wakeAgentQueue };
        menu.install(self, .{
            .on_export = onExport,
            .on_import = onImport,
            .on_settings = onOpenSettings,
            .on_lock = onSessionLock,
        });
        update_sheet.install();
        checkForUpdatesOnceUnlocked(self);
        self.syncLockMenu();
        session_lock.install(self.io, self, .{
            .on_lock = onSessionLock,
            .on_sleep = onMacSleep,
            .on_save_wait_over = onLockSaveWaitOver,
            .idle_timeout_ms = idleTimeoutForSession,
            .idle_held = idleHeldForSession,
        });
        quit_save.install(self, .{ .ask_page = askPageToSaveBeforeQuit });
        speech_apple.configure(
            self.io,
            if (self.launch_mode.dev_paths) self.env_map.get(speech_apple.dev_library_env) else null,
        );
        self.dictation.setBackend(speech_apple.backend());
        const packaged = !self.launch_mode.dev;
        // The local AI server starts now, even while locked, so it is ready at
        // unlock. It stops on quit, not on lock.
        self.ollama_server.start(std.heap.page_allocator, self.io, self.data_dir, self.env_map, self.launch_mode.dev_paths);
        const launch_chat = packagedChatStartsAtLaunch(packaged, self.lock.unlocked, isSecuring(self));
        var memory_mode_ready = false;
        if (self.lock.unlocked and !isSecuring(self)) {
            syncMemoryFeatureMode(self) catch |err| {
                std.log.err("memory feature transition failed: {s}", .{@errorName(err)});
            };
            moveOldMemories(self);
            memory_mode_ready = self.memory_mode_ready;
        }
        self.memory_mode_ready = memory_mode_ready;
        agent_server.start(
            &self.agent,
            std.heap.page_allocator,
            self.data_dir,
            self.agent_queue,
            .{ .context = self, .wake_fn = wakeAgentQueue },
            .{
                .write_discovery = self.launch_mode.separate_agent,
                .peer_check = !self.launch_mode.separate_agent,
                .memory_enabled = build_options.memory_enabled,
                .available = memory_mode_ready,
            },
        ) catch |err| {
            std.log.err("agent server failed to start: {s}", .{@errorName(err)});
        };
        if (self.agent.started) {
            self.eve.agent = &self.agent;
            self.eve.start(
                std.heap.page_allocator,
                self.io,
                self.data_dir,
                self.env_map,
                packaged,
                launch_chat and memory_mode_ready,
            );
            if (launch_chat and !memory_mode_ready) {
                self.eve.setUnavailable("Chat is unavailable because Sage could not reset old memory sessions.");
            }
        }
    }

    fn stop(context: *anyopaque, runtime: *native_sdk.Runtime) anyerror!void {
        _ = runtime;
        const self: *App = @ptrCast(@alignCast(context));
        self.dictation.cancelAll(dictationHost(self), .quit);
        self.chat_relay.stop();
        self.eve.stop();
        self.ollama_server.stop(self.io);
    }

    fn syncLockMenu(self: *App) void {
        menu.setLockItemEnabled(self.lock.unlocked);
    }

    fn onSessionLock(context: *anyopaque) void {
        const self: *App = @ptrCast(@alignCast(context));
        sessionLock(self);
    }

    /// The Mac is going to sleep, so Sage locks without waiting for the page.
    fn onMacSleep(context: *anyopaque) void {
        const self: *App = @ptrCast(@alignCast(context));
        sleepLock(self);
    }

    /// Sage was asked to quit: from the menu, the Dock, a signal, or by closing
    /// its window. Tell the page, which saves the open entry and answers with
    /// `quit.saved`. False when no page can have anything to save, and Sage
    /// then quits at once. A locked Sage has no entry open and refuses a save.
    fn askPageToSaveBeforeQuit(context: *anyopaque) bool {
        const self: *App = @ptrCast(@alignCast(context));
        if (!self.lock.unlocked) return false;
        const runtime = self.runtime orelse return false;
        runtime.emitWindowEvent(1, "quit:pending", "{}") catch return false;
        return true;
    }

    /// The page did not answer `lock:pending` in time, so Sage locks without it.
    fn onLockSaveWaitOver(context: *anyopaque) void {
        const self: *App = @ptrCast(@alignCast(context));
        if (self.lock_waits_for_page) finishSessionLock(self);
    }

    fn idleTimeoutForSession(context: *anyopaque) i64 {
        const self: *App = @ptrCast(@alignCast(context));
        return self.lock.idle_timeout_ms;
    }

    /// The idle clock waits while the microphone is really on. A dictation that
    /// is still waiting for the macOS microphone prompt does not count, because
    /// the person may have walked away from it.
    fn idleHeldForSession(context: *anyopaque) bool {
        const self: *App = @ptrCast(@alignCast(context));
        return self.dictation.listening();
    }

    /// Fired from Sage > Settings, on the loop thread.
    fn onOpenSettings(context: *anyopaque) void {
        emitMainWindowEvent(context, "settings:open");
    }

    /// Fired from File > Import, on the loop thread.
    fn onImport(context: *anyopaque) void {
        emitMainWindowEvent(context, "journal:import");
    }

    /// Fired from File > Export, on the loop thread.
    fn onExport(context: *anyopaque) void {
        emitMainWindowEvent(context, "journal:export");
    }

    fn emitMainWindowEvent(context: *anyopaque, name: []const u8) void {
        const self: *App = @ptrCast(@alignCast(context));
        const runtime = self.runtime orelse return;
        runtime.emitWindowEvent(1, name, "{}") catch {};
    }

    fn onEvent(context: *anyopaque, runtime: *native_sdk.Runtime, event: native_sdk.Event) anyerror!void {
        const self: *App = @ptrCast(@alignCast(context));
        switch (event) {
            // An embeddings worker or the Touch ID prompt finished; complete
            // its job here, on the loop thread, where the database and
            // bridge responders live.
            .effects_wake => {
                drainEmbedJobs(self);
                drainDreamJobs(self);
                drainLockJobs(self);
                drainAgentJobs(self);
                drainSessionEnds(self);
                self.chat_relay.drain(.{ .context = self, .emit_fn = emitChatEvent });
                self.dictation.drain(dictationHost(self));
            },
            // Menu item IMPs emit window events directly; these command
            // names exist so automation can drive the same actions.
            // Use app.import / app.export here, not journal.export — that
            // name already belongs to the export-to-folder bridge command.
            .command => |command| {
                if (std.mem.eql(u8, command.name, "app.lock")) {
                    sessionLock(self);
                } else if (std.mem.eql(u8, command.name, "app.settings")) {
                    try runtime.emitWindowEvent(1, "settings:open", "{}");
                } else if (std.mem.eql(u8, command.name, "app.import")) {
                    try runtime.emitWindowEvent(1, "journal:import", "{}");
                } else if (std.mem.eql(u8, command.name, "app.export")) {
                    try runtime.emitWindowEvent(1, "journal:export", "{}");
                } else if (build_options.automation) {
                    if (parseAutomationCommand(command.name)) |automation_command| switch (automation_command) {
                        .route => |path| try emitAutomationRoute(runtime, path),
                        .appearance => |appearance| window_chrome.setAppearance(appearance),
                        .zoom => |percent| window_chrome.setPageZoom(percent),
                    };
                }
            },
            .lifecycle => |phase| {
                if (phase == .stop) {
                    self.dictation.cancelAll(dictationHost(self), .quit);
                    self.chat_relay.stop();
                    self.eve.stop();
                    self.ollama_server.stop(self.io);
                }
            },
            else => {},
        }
    }

    fn bridge(self: *@This(), dev_mode: bool) native_sdk.BridgeDispatcher {
        const commands = commandPolicy(dev_mode, &self.command_policy);
        self.handlers = .{
            .{ .name = "journal.list", .context = self, .invoke_fn = handleList },
            .{ .name = "journal.get", .context = self, .invoke_fn = handleGet },
            .{ .name = "journal.search", .context = self, .invoke_fn = handleSearch },
            .{ .name = "journal.save", .context = self, .invoke_fn = handleSave },
            .{ .name = "journal.delete", .context = self, .invoke_fn = handleDelete },
            .{ .name = "journal.readFile", .context = self, .invoke_fn = handleReadFile },
            .{ .name = "journal.importDialog", .context = self, .invoke_fn = handleImportDialog },
            .{ .name = "journal.export", .context = self, .invoke_fn = handleExport },
            .{ .name = "journal.exportDialog", .context = self, .invoke_fn = handleExportDialog },
            .{ .name = "data.counts", .context = self, .invoke_fn = handleDataCounts },
            .{ .name = "data.deleteEntries", .context = self, .invoke_fn = handleDataDeleteEntries },
            .{ .name = "data.deleteConversations", .context = self, .invoke_fn = handleDataDeleteConversations },
            .{ .name = "data.deleteEmbeddings", .context = self, .invoke_fn = handleDataDeleteEmbeddings },
            .{ .name = "data.deleteMemories", .context = self, .invoke_fn = handleDataDeleteMemories },
            .{ .name = "data.deleteAll", .context = self, .invoke_fn = handleDataDeleteAll },
            .{ .name = "embeddings.pending", .context = self, .invoke_fn = handleEmbeddingsPending },
            .{ .name = "dream.status", .context = self, .invoke_fn = handleDreamStatus },
            .{ .name = "memory.search", .context = self, .invoke_fn = handleMemorySearch },
            .{ .name = "memory.topics", .context = self, .invoke_fn = handleMemoryTopics },
            .{ .name = "memory.topic", .context = self, .invoke_fn = handleMemoryTopic },
            .{ .name = "memory.topicSave", .context = self, .invoke_fn = handleMemoryTopicSave },
            .{ .name = "memory.topicMerge", .context = self, .invoke_fn = handleMemoryTopicMerge },
            .{ .name = "memory.topicDelete", .context = self, .invoke_fn = handleMemoryTopicDelete },
            .{ .name = "features.get", .context = self, .invoke_fn = handleFeaturesGet },
            .{ .name = "window.drag", .context = self, .invoke_fn = handleWindowDrag },
            .{ .name = "window.alignTitlebar", .context = self, .invoke_fn = handleAlignTitlebar },
            .{ .name = "lock.status", .context = self, .invoke_fn = handleLockStatus },
            .{ .name = "lock.setIdleTimeout", .context = self, .invoke_fn = handleLockSetIdleTimeout },
            .{ .name = "lock.unlock", .context = self, .invoke_fn = handleLockUnlock },
            .{ .name = "lock.unlockRecoveryKey", .context = self, .invoke_fn = handleLockUnlockRecoveryKey },
            .{ .name = "lock.removePassword", .context = self, .invoke_fn = handleLockRemovePassword },
            .{ .name = "lock.saved", .context = self, .invoke_fn = handleLockSaved },
            .{ .name = "quit.saved", .context = self, .invoke_fn = handleQuitSaved },
            .{ .name = "encryption.enable", .context = self, .invoke_fn = handleEncryptionEnable },
            .{ .name = "encryption.saveRecoveryKey", .context = self, .invoke_fn = handleEncryptionSaveRecoveryKey },
            .{ .name = "encryption.scrub", .context = self, .invoke_fn = handleEncryptionScrub },
            .{ .name = "chat.list", .context = self, .invoke_fn = handleChatList },
            .{ .name = "chat.search", .context = self, .invoke_fn = handleChatSearch },
            .{ .name = "chat.get", .context = self, .invoke_fn = handleChatGet },
            .{ .name = "chat.save", .context = self, .invoke_fn = handleChatSave },
            .{ .name = "chat.savePrefs", .context = self, .invoke_fn = handleChatSavePrefs },
            .{ .name = "chat.rename", .context = self, .invoke_fn = handleChatRename },
            .{ .name = "chat.delete", .context = self, .invoke_fn = handleChatDelete },
            .{ .name = "chat.agent", .context = self, .invoke_fn = handleChatAgent },
            .{ .name = "chat.agentToken", .context = self, .invoke_fn = handleChatAgentToken },
            .{ .name = "chat.request", .context = self, .invoke_fn = handleChatRequest },
            .{ .name = "chat.requestCancel", .context = self, .invoke_fn = handleChatRequestCancel },
            .{ .name = "agent.instructions.get", .context = self, .invoke_fn = handleAgentInstructionsGet },
            .{ .name = "agent.instructions.save", .context = self, .invoke_fn = handleAgentInstructionsSave },
            .{ .name = "system.hardware", .context = self, .invoke_fn = handleSystemHardware },
            .{ .name = "ollama.pull", .context = self, .invoke_fn = handleOllamaPull },
            .{ .name = "ollama.pulls", .context = self, .invoke_fn = handleOllamaPulls },
            .{ .name = "ollama.pullCancel", .context = self, .invoke_fn = handleOllamaPullCancel },
            .{ .name = "onboarding.status", .context = self, .invoke_fn = handleOnboardingStatus },
            .{ .name = "onboarding.save", .context = self, .invoke_fn = handleOnboardingSave },
            .{ .name = "onboarding.reminderShown", .context = self, .invoke_fn = handleOnboardingReminderShown },
            .{ .name = "onboarding.remindersOff", .context = self, .invoke_fn = handleOnboardingRemindersOff },
            .{ .name = "dictation.status", .context = self, .invoke_fn = handleDictationStatus },
            .{ .name = "dictation.start", .context = self, .invoke_fn = handleDictationStart },
            .{ .name = "dictation.stop", .context = self, .invoke_fn = handleDictationStop },
            .{ .name = "dictation.openSettings", .context = self, .invoke_fn = handleDictationOpenSettings },
            .{ .name = "dictation.downloadModel", .context = self, .invoke_fn = handleDictationDownloadModel },
            .{ .name = "settings.models", .context = self, .invoke_fn = handleSettingsModels },
            .{ .name = "settings.saveModels", .context = self, .invoke_fn = handleSettingsSaveModels },
            .{ .name = "dream.stop", .context = self, .invoke_fn = handleDreamStop },
            .{ .name = "dream.switchEmbedModel", .context = self, .invoke_fn = handleDreamSwitchEmbedModel },
        };
        self.async_handlers = .{
            .{ .name = "embeddings.status", .context = self, .invoke_fn = handleEmbeddingsStatus },
            .{ .name = "embeddings.generate", .context = self, .invoke_fn = handleEmbeddingsGenerate },
            .{ .name = "dream.start", .context = self, .invoke_fn = handleDreamStart },
            .{ .name = "lock.unlockTouchId", .context = self, .invoke_fn = handleUnlockTouchId },
            .{ .name = "lock.setPassword", .context = self, .invoke_fn = handleLockSetPassword },
            .{ .name = "lock.disable", .context = self, .invoke_fn = handleLockDisable },
            .{ .name = "lock.setTouchId", .context = self, .invoke_fn = handleLockSetTouchId },
            .{ .name = "encryption.disable", .context = self, .invoke_fn = handleEncryptionDisable },
            .{ .name = "encryption.newRecoveryKey", .context = self, .invoke_fn = handleEncryptionNewRecoveryKey },
            .{ .name = "ollama.models", .context = self, .invoke_fn = handleOllamaModels },
            .{ .name = "ollama.start", .context = self, .invoke_fn = handleOllamaStart },
            .{ .name = "ollama.delete", .context = self, .invoke_fn = handleOllamaDelete },
            .{ .name = "ollama.setupStatus", .context = self, .invoke_fn = handleOllamaSetupStatus },
            .{ .name = "journal.tidy", .context = self, .invoke_fn = handleJournalTidy },
            .{ .name = "ollama.modelInfo", .context = self, .invoke_fn = handleOllamaModelInfo },
        };
        return .{
            .policy = .{
                .enabled = true,
                .commands = commands,
            },
            .registry = .{ .handlers = &self.handlers },
            .async_registry = .{ .handlers = &self.async_handlers },
        };
    }
};

/// `fdesetup` answers in milliseconds. A hang costs this much of the loop
/// thread once, and then reads as unknown.
const file_vault_timeout_ms = 2_000;
/// How long an `off` answer is trusted before `fdesetup` runs again.
const file_vault_recheck_ms = 30_000;

/// Whether a cached FileVault answer can be used as is. `on` and `unknown`
/// stay: a failed read will not read better a moment later. `off` expires, so
/// the warning goes away after FileVault is turned on in System Settings.
fn fileVaultCacheFresh(known: lock_mod.FileVault, read_ms: i64, now_ms: i64) bool {
    return known != .off or now_ms - read_ms < file_vault_recheck_ms;
}

fn fileVaultState(self: *App) lock_mod.FileVault {
    const now_ms = std.Io.Clock.Timestamp.now(self.io, .real).raw.toMilliseconds();
    if (self.file_vault) |known| {
        if (fileVaultCacheFresh(known, self.file_vault_read_ms, now_ms)) return known;
    }
    const state = readFileVault(self.store.allocator, self.io);
    self.file_vault = state;
    self.file_vault_read_ms = now_ms;
    return state;
}

/// Runs `fdesetup isactive`, which needs no privileges and prints `true` or
/// `false`. Anything else, a failure to run it, or no answer inside the
/// timeout reads as unknown.
fn readFileVault(allocator: std.mem.Allocator, io: std.Io) lock_mod.FileVault {
    if (builtin.os.tag != .macos) return .unknown;
    const result = std.process.run(allocator, io, .{
        .argv = &.{ "/usr/bin/fdesetup", "isactive" },
        .stderr_limit = .limited(256),
        .stdout_limit = .limited(64),
        .timeout = .{ .duration = .{
            .raw = std.Io.Duration.fromMilliseconds(file_vault_timeout_ms),
            .clock = .awake,
        } },
    }) catch return .unknown;
    defer allocator.free(result.stdout);
    defer allocator.free(result.stderr);
    const text = std.mem.trim(u8, result.stdout, " \t\r\n");
    if (std.mem.eql(u8, text, "true")) return .on;
    if (std.mem.eql(u8, text, "false")) return .off;
    return .unknown;
}

/// How long a lock waits for the page to save the open entry. The page
/// normally answers far sooner, so this only limits a page that cannot answer.
const lock_save_wait_seconds: f64 = 1;

/// Lock the current session. A locked Sage refuses a save, so the page saves
/// the open entry first: `lock:pending` asks it to, and `finishSessionLock`
/// runs when it answers with `lock.saved` or the wait runs out. When the Mac
/// goes to sleep, `sleepLock` runs instead.
fn sessionLock(self: *App) void {
    if (!beginLock(self)) return;
    if (!self.lock.unlocked or self.lock_waits_for_page) return;
    if (askPageToSave(self)) {
        self.lock_waits_for_page = true;
        return;
    }
    finishSessionLock(self);
}

/// Lock because the Mac is going to sleep. The Mac could be asleep before the
/// page answers, with the journal key still in memory, so this asks the page
/// nothing and ends a wait that already runs. Words typed since the last save
/// are lost.
fn sleepLock(self: *App) void {
    if (beginLock(self)) finishSessionLock(self);
}

/// What every lock request does first. False when the lock is off.
fn beginLock(self: *App) bool {
    // Sleep and the screen saver end dictation even when the lock is off, so
    // this comes before the early return. `dictation:stopped` reaches the web
    // view before `lock:pending` and `lock:changed`.
    self.dictation.cancelAll(dictationHost(self), .locked);
    // An encrypted journal locks even with no password and no Touch ID left in
    // its settings, as it does at launch.
    if (self.lock.enabled() or self.vault.enabled) return true;
    App.emitMainWindowEvent(self, "lock:unavailable");
    return false;
}

/// Tell the page a lock is coming and start the clock that ends the wait.
/// False when the app has not started or there is no clock, and Sage then
/// locks at once: it never waits without a clock. On macOS the SDK reports no
/// error for a page that is gone or has crashed, so that is true too, and the
/// clock ends the wait.
fn askPageToSave(self: *App) bool {
    const runtime = self.runtime orelse return false;
    if (!session_lock.startSaveWait(lock_save_wait_seconds)) return false;
    runtime.emitWindowEvent(1, "lock:pending", "{}") catch {
        session_lock.cancelSaveWait();
        return false;
    };
    return true;
}

/// Lock now and clear every in-memory copy of the session's keys.
fn finishSessionLock(self: *App) void {
    if (self.lock_waits_for_page) {
        self.lock_waits_for_page = false;
        session_lock.cancelSaveWait();
        // A dictation that started during the wait ends here.
        self.dictation.cancelAll(dictationHost(self), .locked);
    }
    if (!self.lock.lockSession(self.vault.enabled)) return;
    touchid.resetContext();
    self.vault.lockMemory();
    // The topic names Dream matches against are plain text in memory.
    self.store.clearTopicNames();
    // So are the chunks of an entry save or a chat save that has not finished.
    self.store.clearPendingSaves();
    wipeRecoveryCandidate(self);
    if (self.agent.started) agent_server.setAvailable(&self.agent, false);
    // A reply that is still coming in stops here. Text the page has not read
    // is dropped.
    self.chat_relay.cancelAll();
    self.eve.stop();
    self.eve.clearWorldKey();
    // A running Dream stops here, so it does not load a model for each item
    // that is left. The summary model's call in flight ends too, because its
    // watch sees the lock, and an embedding call in flight finishes and
    // unloads its model below.
    dream.abort(dreamHost(self), dream_locked_message);
    eve_sidecar.stop_sweep.store(true, .release);
    // Each generate or embed call from here on unloads its model, and the
    // detached worker below unloads the ones already loaded.
    ollama.unload_after_request.store(true, .release);
    startOllamaUnload(self.io);
    self.syncLockMenu();
    App.emitMainWindowEvent(self, "lock:changed");
}

/// What Dream reports when locking stops it. Items it already finished stay
/// saved, and the next Dream does the rest.
const dream_locked_message = "Dream stopped because Sage locked.";

/// Called on every unlock. Models load and stay loaded again from here on.
fn clearUnloadOnLock() void {
    ollama.unload_after_request.store(false, .release);
}

/// Unload every model the local AI server holds. The request runs on a
/// detached worker, so the window loop never waits on the network.
fn startOllamaUnload(io: std.Io) void {
    // A test must not reach a real server: a Sage that is open on this Mac
    // would lose its loaded models, and the detached worker would outlive the
    // test and race with tests that change `ollama.port`.
    if (builtin.is_test) return;
    const thread = std.Thread.spawn(.{}, runOllamaUnload, .{io}) catch return;
    thread.detach();
}

fn runOllamaUnload(io: std.Io) void {
    ollama.unloadAll(io, std.heap.page_allocator);
}

/// Whether `App.start` can spawn packaged Chat. A locked or securing app
/// keeps Chat down until it is unlocked and ready.
fn packagedChatStartsAtLaunch(packaged: bool, unlocked: bool, securing: bool) bool {
    return packaged and unlocked and !securing;
}

// Journal data commands refuse to run while the app lock is engaged. The
// error name is all the web view sees — no titles, bodies, or search
// results leave the process before unlock.
fn requireUnlocked(self: *App) !void {
    if (!self.lock.unlocked) return error.Locked;
}

// Data commands also wait out a pending rewrite or file rebuild so a
// vacuum never races a reader, and mixed plaintext never leaves the process.
fn requireReady(self: *App) !void {
    try requireUnlocked(self);
    if (isSecuring(self)) return error.Securing;
}

fn requireMemoryModeReady(self: *const App) !void {
    if (!self.memory_mode_ready) return error.MemoryModeUnavailable;
}

fn isSecuring(self: *const App) bool {
    return self.rewrite_pending or self.disable_pending or self.scrub_pending;
}

fn markRewritePending(self: *App, on: bool) !void {
    try self.vault.setRewritePending(on);
    self.rewrite_pending = on;
}

fn markScrubPending(self: *App, on: bool) !void {
    try self.vault.setScrubPending(on);
    self.scrub_pending = on;
}

fn syncPendingFlags(self: *App) void {
    self.rewrite_pending = self.vault.rewrite_pending;
    self.disable_pending = self.vault.disable_pending;
    self.scrub_pending = self.vault.scrub_pending;
}

/// Settle whether encryption is on before anything reads or writes a protected
/// field. The settings rows alone cannot say that it is off, because a row can
/// go missing or change while the journal stays encrypted. Sage would then show
/// ciphertext as text and store new entries in plain text.
///
/// An encrypted journal starts locked, even when the lock's own rows are gone,
/// since nothing can be read or saved before its key is in memory.
fn keepEncryptionOn(self: *App) !void {
    if (!self.vault.enabled and try storedTextIsEncrypted(self)) self.vault.keepEnabled();
    if (self.vault.enabled) self.lock.unlocked = false;
}

/// Whether the text in the file shows that encryption was never turned off,
/// for a journal whose settings rows say that it is. Turning it off decrypts
/// every field before it deletes a key slot.
///
/// - With a recovery slot, one encrypted field is enough. The recovery key
///   still opens the journal.
/// - With no slot, every field also has to start with the ciphertext prefix. A
///   journal that holds any other text opens as it always has, so nobody is
///   kept out of text they can read. Nearly every journal that is not
///   encrypted stops at that check.
/// - A walk that did not finish leaves plain text next to ciphertext, so that
///   check says nothing. One encrypted field is enough then, if Touch ID still
///   has a copy of the key to finish with.
fn storedTextIsEncrypted(self: *App) !bool {
    const has_way_in = self.vault.hasRecoverySlot() or touchIdCanFinishWalk(self);
    if (!has_way_in and try self.store.hasPlaintextProtectedFields()) return false;
    return self.store.hasEncryptedField();
}

/// Whether Sage stopped partway through encrypting or decrypting the fields, and
/// the Keychain holds a copy of the key for Touch ID. With no key slot left,
/// that copy is the last one. The launch would delete it if encryption read as
/// off. A Keychain that does not answer counts as holding one, for that reason.
fn touchIdCanFinishWalk(self: *App) bool {
    return self.vault.rewrite_pending and self.lock.touch_id_enabled and
        keychain.hasKey(self.keychainService()) != .missing;
}

fn markRewriteForPlaintext(self: *App) !void {
    if (!self.vault.enabled or self.disable_pending or self.rewrite_pending) return;
    if (!self.vault.ciphertext_checked) {
        try markRewritePending(self, true);
        return;
    }
    if (try self.store.hasPlaintextProtectedFields()) try markRewritePending(self, true);
}

fn journalAccessBlocked(self: *const App) bool {
    return !self.lock.unlocked or isSecuring(self);
}

fn wakeAgentQueue(context: *anyopaque) void {
    const self: *App = @ptrCast(@alignCast(context));
    if (self.services) |services| services.wake() catch {};
}

fn handleList(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.list(output);
}

fn handleGet(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.get(invocation.request.payload, output);
}

fn handleSearch(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.search(invocation.request.payload, output);
}

fn handleSave(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.save(invocation.request.payload, output);
}

fn handleDelete(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.delete(invocation.request.payload, output);
}

fn handleImportDialog(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    self.import_picked_paths_len = 0;
    try requireReady(self);

    const services = self.services orelse return error.UnsupportedService;
    var paths_buf: [native_sdk.platform.max_dialog_paths_bytes]u8 = undefined;
    const result = try services.showOpenDialog(.{
        .title = "Import markdown files",
        .allow_directories = false,
        .allow_multiple = true,
    }, &paths_buf);

    if (result.count == 0) {
        var writer = std.Io.Writer.fixed(output);
        try writer.writeAll("[]");
        return writer.buffered();
    }
    if (result.paths.len > self.import_picked_paths.len) return error.InvalidPath;

    const response = try import_mod.writeDialogPaths(result.paths, @intCast(result.count), output);
    @memcpy(self.import_picked_paths[0..result.paths.len], result.paths);
    self.import_picked_paths_len = result.paths.len;
    return response;
}

fn handleReadFile(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return import_mod.readFile(
        self.io,
        self.store.allocator,
        invocation.request.payload,
        self.import_picked_paths[0..self.import_picked_paths_len],
        output,
    );
}

/// Runs the folder picker for an export, on the loop thread, and remembers
/// the folder it returned. `journal.export` writes only to that folder, so
/// the answer to "where should the markdown land?" comes from the user
/// instead of from whatever the web view happens to send.
fn handleExportDialog(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    self.export_picked.forget();

    const services = self.services orelse return error.UnsupportedService;
    var paths_buf: [native_sdk.platform.max_dialog_paths_bytes]u8 = undefined;
    const result = try services.showOpenDialog(.{
        .title = "Choose a folder for the export",
        .allow_directories = true,
        .allow_multiple = false,
    }, &paths_buf);

    var writer = std.Io.Writer.fixed(output);
    if (result.count == 0) {
        try writer.writeAll("{\"path\":null}");
        return writer.buffered();
    }
    const picked = export_mod.firstPath(result.paths) orelse return error.InvalidPath;
    try self.export_picked.remember(picked);
    try writer.writeAll("{\"path\":");
    try journal.writeJsonString(&writer, picked);
    try writer.writeByte('}');
    return writer.buffered();
}

fn handleExport(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return export_mod.exportData(self.io, &self.store, invocation.request.payload, &self.export_picked, output);
}

fn handleDataCounts(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.dataCounts(output);
}

fn handleDataDeleteEntries(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    dream.abortSilent(dreamHost(self));
    return self.store.deleteEntries(output);
}

fn handleDataDeleteConversations(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    dream.abortSilent(dreamHost(self));
    self.eve.stop();
    const result = self.store.deleteConversations(output) catch |err| {
        startEveSidecar(self);
        return err;
    };
    eve_sidecar.wipeWorkflowData(self.io, self.data_dir);
    startEveSidecar(self);
    return result;
}

fn handleDataDeleteEmbeddings(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    dream.abortSilent(dreamHost(self));
    return self.store.deleteEmbeddings(output);
}

fn handleDataDeleteMemories(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    dream.abortSilent(dreamHost(self));
    return self.store.deleteMemories(output);
}

fn handleDataDeleteAll(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    dream.abortSilent(dreamHost(self));
    self.eve.stop();
    const result = self.store.deleteAllData(output) catch |err| {
        startEveSidecar(self);
        return err;
    };
    eve_sidecar.wipeWorkflowData(self.io, self.data_dir);
    startEveSidecar(self);
    return result;
}

/// The models a job uses: a `SAGE_*_MODEL` variable, then the Settings
/// choice, then the built-in default. A job keeps its own copy, so a change in
/// Settings reaches the next job.
fn currentModels(self: *const App) ollama.ModelPrefixes {
    return model_settings.resolve(self.models, self.model_settings);
}

/// Read the Settings choices and hand the store the cutoffs of the embedding
/// model that made the vectors.
fn loadModelSettings(self: *App) !void {
    self.model_settings = try model_settings.Settings.load(self.store.allocator, &self.store.db);
    syncEmbedCutoffs(self);
}

/// A failure here must not keep the journal shut, so it only leaves the id out.
fn loadJournalId(self: *App) void {
    self.journal_id = readJournalId(self) catch |err| blk: {
        std.log.err("reading the journal id failed: {s}", .{@errorName(err)});
        break :blk null;
    };
}

/// `SAGE_DATA_DIR` can name one folder in several ways, such as with a slash at
/// the end or through a symlink, so the id is made from the folder's real path.
fn readJournalId(self: *App) ![journal.page_id_len]u8 {
    // A test's journal is in memory and has no folder.
    if (self.data_dir.len == 0) return self.store.pageId("");
    var buffer: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const len = try std.Io.Dir.cwd().realPathFile(self.io, self.data_dir, &buffer);
    return self.store.pageId(buffer[0..len]);
}

fn syncEmbedCutoffs(self: *App) void {
    self.store.embed_cutoffs = ollama.cutoffsFor(currentModels(self).embed.text());
}

fn dreamHost(self: *App) dream.Host {
    return .{
        .store = &self.store,
        .io = self.io,
        .queue = self.dream_queue,
        .runner = &self.dream_runner,
        .services = self.services,
        .runtime = self.runtime,
        .models = currentModels(self),
        .memory_enabled = build_options.memory_enabled,
    };
}

fn handleChatList(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    return self.store.chatList(output);
}

fn handleChatSearch(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    return self.store.chatSearch(invocation.request.payload, output);
}

fn handleChatGet(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    return self.store.chatGet(invocation.request.payload, output);
}

fn handleChatSave(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    // Packaged Chat ends a session the chat moves off, as a delete does.
    return self.store.chatSaveEnding(invocation.request.payload, output, self.eve.packaged);
}

fn handleChatSavePrefs(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    return self.store.chatSavePrefs(invocation.request.payload, output);
}

fn handleChatRename(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    return self.store.chatRename(invocation.request.payload, output);
}

fn handleChatDelete(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    var session_id_buf: [64]u8 = undefined;
    // Packaged Chat ends the chat's eve session, so the Workflow store deletes
    // its run's data, which eve 1.0 keeps in world.db, not in files. The
    // session waits in chat_session_end until the agent answers. `make dev`
    // does not start the agent, so it keeps nothing to end.
    const result = try self.store.chatDelete(invocation.request.payload, output, &session_id_buf, self.eve.packaged);
    if (result.session_id) |session_id| {
        // Files from eve releases before 1.0, if the session is that old.
        eve_sidecar.deleteSessionData(self.io, self.data_dir, session_id);
    }
    endPendingSessions(self, true);
    return result.json;
}

/// The sessions one worker ends, and which of them the Chat server ended.
const SessionEndJob = struct {
    ids: [][]u8,
    /// Written by the worker, read on the loop thread after the wake.
    ended: []bool,
    token: [agent_server.token_hex_len]u8,
    /// The Chat server that may get the token.
    pid: i32,

    fn destroy(self: *SessionEndJob) void {
        const allocator = std.heap.page_allocator;
        std.crypto.secureZero(u8, &self.token);
        for (self.ids) |id| allocator.free(id);
        allocator.free(self.ids);
        allocator.free(self.ended);
        allocator.destroy(self);
    }
};

/// Where a session-end worker leaves its finished job for the loop thread.
const SessionEndQueue = struct {
    mutex: std.Io.Mutex = .init,
    done: ?*SessionEndJob = null,

    fn push(self: *SessionEndQueue, io: std.Io, job: *SessionEndJob) void {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        self.done = job;
    }

    fn take(self: *SessionEndQueue, io: std.Io) ?*SessionEndJob {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const job = self.done;
        self.done = null;
        return job;
    }
};

const session_end_batch: usize = 16;
const session_end_retry_ms: i64 = 10_000;

/// Start a worker that ends the sessions waiting in `chat_session_end`, when
/// packaged Chat's agent holds its port. Each request can wait up to a second,
/// so the loop thread never sends them. A session the Chat server did not
/// end stays for the next try: after a delete, or on the next health poll
/// once `session_end_retry_ms` has passed.
fn endPendingSessions(self: *App, after_delete: bool) void {
    if (self.session_end_running) return;
    if (!self.eve.packaged) return;
    const pid = self.eve.listenerPid() orelse return;
    const agent = self.eve.agent orelse return;
    const services = self.services orelse return;
    const now = std.Io.Clock.awake.now(self.io).toMilliseconds();
    if (!after_delete) {
        if (self.session_end_last_ms) |last| {
            if (now - last < session_end_retry_ms) return;
        }
    }

    const allocator = std.heap.page_allocator;
    const ids = self.store.sessionsToEnd(allocator, session_end_batch) catch return;
    if (ids.len == 0) {
        allocator.free(ids);
        return;
    }
    const ended = allocator.alloc(bool, ids.len) catch {
        for (ids) |id| allocator.free(id);
        allocator.free(ids);
        return;
    };
    @memset(ended, false);
    const job = allocator.create(SessionEndJob) catch {
        for (ids) |id| allocator.free(id);
        allocator.free(ids);
        allocator.free(ended);
        return;
    };
    job.* = .{ .ended = ended, .ids = ids, .token = agent.token_hex, .pid = pid };
    const thread = std.Thread.spawn(.{}, runSessionEnds, .{ self.io, self.session_end_queue, services, job }) catch {
        job.destroy();
        return;
    };
    thread.detach();
    self.session_end_running = true;
    self.session_end_last_ms = now;
}

fn runSessionEnds(io: std.Io, queue: *SessionEndQueue, services: native_sdk.platform.PlatformServices, job: *SessionEndJob) void {
    for (job.ids, job.ended) |id, *ended| {
        // Stop a turn that is still running, then retire the session.
        eve_sidecar.cancelSession(io, id, &job.token, job.pid);
        ended.* = eve_sidecar.endSession(io, id, &job.token, job.pid);
    }
    queue.push(io, job);
    services.wake() catch {};
}

/// Forget each session the worker ended. The rest stay for the next try.
fn drainSessionEnds(self: *App) void {
    const job = self.session_end_queue.take(self.io) orelse return;
    defer job.destroy();
    self.session_end_running = false;
    for (job.ids, job.ended) |id, ended| {
        if (ended) self.store.sessionEnded(id) catch {};
    }
}

/// Whether the Chat screen can send now, and the token in `make dev`, where the
/// page calls the agent itself. A packaged page gets no token. It sends through
/// `chat.request`, and Sage adds the token there.
fn handleChatAgentToken(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    const ready = self.memory_mode_ready and self.agent.started;
    if (self.eve.packaged) {
        const listening = ready and self.eve.listenerPid() != null;
        return std.fmt.bufPrint(output, "{{\"token\":\"\",\"listening\":{}}}", .{listening});
    }
    if (!ready) return std.fmt.bufPrint(output, "{{\"token\":\"\",\"listening\":false}}", .{});
    return std.fmt.bufPrint(output, "{{\"token\":\"{s}\",\"listening\":true}}", .{self.agent.token_hex[0..]});
}

/// Send one of the Chat screen's requests to packaged Chat. The answer comes
/// back as window events. See `chat_relay.zig`.
fn handleChatRequest(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    if (!self.eve.packaged or !self.memory_mode_ready or !self.agent.started) return error.ChatNotListening;
    const pid = self.eve.listenerPid() orelse return error.ChatNotListening;
    try self.chat_relay.start(invocation.request.payload, &self.agent.token_hex, pid, eve_sidecar.port);
    return std.fmt.bufPrint(output, "{{\"ok\":true}}", .{});
}

/// Stop one request, or with `{ "all": true }` every one. A page sends that when
/// it loads, because a reload leaves the old page's streams open. This answers
/// while Sage is locked: it only stops requests, and locking has stopped them
/// all by then.
fn handleChatRequestCancel(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    var id_buf: [64]u8 = undefined;
    var used: usize = 0;
    if (journal.jsonBool(invocation.request.payload, "all") orelse false) {
        self.chat_relay.cancelAll();
    } else {
        const id = journal.jsonString(invocation.request.payload, "id", &id_buf, &used) orelse return error.InvalidRequest;
        self.chat_relay.cancel(id);
    }
    return std.fmt.bufPrint(output, "{{\"ok\":true}}", .{});
}

fn emitChatEvent(context: *anyopaque, name: []const u8, payload: []const u8) void {
    const self: *App = @ptrCast(@alignCast(context));
    const runtime = self.runtime orelse return;
    runtime.emitWindowEvent(1, name, payload) catch {};
}

fn handleChatAgent(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    syncEveWorldKey(self);
    if (self.memory_mode_ready) {
        self.eve.ensureRunning();
        endPendingSessions(self, false);
    } else {
        self.eve.setUnavailable("Chat is unavailable because Sage could not reset old memory sessions.");
    }
    return self.eve.writeStatus(output);
}

fn handleAgentInstructionsGet(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.agentInstructionsGet(output);
}

fn handleAgentInstructionsSave(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.agentInstructionsSave(invocation.request.payload, output);
}

fn handleSystemHardware(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    const info = ollama.hardwareInfo(self.io, self.store.allocator);
    defer if (info.chip_name.len > 0) self.store.allocator.free(info.chip_name);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"chipName\":");
    try journal.writeJsonStringStreaming(&writer, info.chip_name);
    try writer.print(",\"ramGb\":{d},\"cpuCores\":{d}}}", .{ info.ram_gb, info.cpu_cores });
    return writer.buffered();
}

// --- model settings ---

/// `settings.models`: the models each Settings picker shows, where each came
/// from, and what a new chat starts with.
fn handleSettingsModels(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    var writer = std.Io.Writer.fixed(output);
    try self.model_settings.writeJson(self.models, &writer);
    return writer.buffered();
}

/// `settings.saveModels`: save what a new chat starts with, Dream's summary
/// model, or Tidy's model. Each field the payload names is saved, and null
/// goes back to the default. Answers like `settings.models`. The next job
/// uses the new choice, and so does the next item of a Dream that is going.
fn handleSettingsSaveModels(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try self.model_settings.save(self.store.allocator, &self.store.db, invocation.request.payload);
    var writer = std.Io.Writer.fixed(output);
    try self.model_settings.writeJson(self.models, &writer);
    return writer.buffered();
}

/// `dream.switchEmbedModel`: switch to `{family}`, one of the embedding models
/// Settings › Dream offers. It stops a running Dream, saves the choice, and
/// clears the old vectors in one write, as `journal.Store.switchEmbedModel`
/// says. The page then runs the stale pass, which embeds everything again.
/// Refused while `SAGE_EMBED_MODEL` names the model. Answers like
/// `settings.models`.
fn handleDreamSwitchEmbedModel(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    if (self.models.embed.source == .env) return error.EmbedModelFromEnv;
    var family_buf: [ollama.max_model_name_bytes]u8 = undefined;
    var used: usize = 0;
    const family = journal.jsonString(invocation.request.payload, "family", &family_buf, &used) orelse return error.InvalidRequest;
    var arena = std.heap.ArenaAllocator.init(self.store.allocator);
    defer arena.deinit();
    const statement = try model_settings.Settings.embedModelStatement(arena.allocator(), family);
    dream.abortSilent(dreamHost(self));
    try self.store.switchEmbedModel(statement);
    self.model_settings.setEmbedModel(family);
    syncEmbedCutoffs(self);
    var writer = std.Io.Writer.fixed(output);
    try self.model_settings.writeJson(self.models, &writer);
    return writer.buffered();
}

/// `dream.stop`: Stop Dream. The call in flight ends, its item stays pending,
/// and the run finishes with "Dream stopped." Answers `{stopped}`, false when
/// no Dream was going.
fn handleDreamStop(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    const stopped = dream.stop(dreamHost(self));
    var writer = std.Io.Writer.fixed(output);
    try writer.print("{{\"stopped\":{}}}", .{stopped});
    return writer.buffered();
}

/// `ollama.modelInfo`: every pulled model with what `/api/show` says it can
/// do, for the Settings pickers. It asks Ollama once per model, so it runs on
/// a worker thread.
fn handleOllamaModelInfo(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    startModelInfoJob(self, invocation, responder) catch {
        respondFail(responder, invocation.request.id, "Could not list local AI models.");
    };
}

fn startModelInfoJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .model_info,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runModelInfoJob, .{ self.io, allocator, self.embed_queue, services, job });
    thread.detach();
}

fn runModelInfoJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob) void {
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, status_timeout_ms);
    job.model_info = ollama.listModelInfo(io, allocator, &abort);
    ollama.finishWatchdog(&abort, watchdog);
    queue.push(io, job);
    services.wake() catch {};
}

/// `{running, models: [{name, completion, embedding, thinking, skipsThinking}]}`.
/// `skipsThinking` says the model can answer without thinking, which Tidy needs.
fn writeModelInfo(writer: *std.Io.Writer, models: ?[]ollama.PulledModel) !void {
    const list = models orelse return writer.writeAll("{\"running\":false,\"models\":[]}");
    try writer.writeAll("{\"running\":true,\"models\":[");
    for (list, 0..) |model, index| {
        if (index > 0) try writer.writeByte(',');
        try writer.writeAll("{\"name\":");
        try journal.writeJsonStringStreaming(writer, model.name);
        try writer.print(",\"completion\":{},\"embedding\":{},\"thinking\":{},\"skipsThinking\":{}}}", .{
            model.info.completion,
            model.info.embedding,
            model.info.thinking,
            ollama.canSkipThinking(model.info),
        });
    }
    try writer.writeAll("]}");
}

// --- first-launch setup ---
//
// The page asks, the core decides. Every command below waits for an unlocked,
// ready journal, because setup runs inside the app and never before unlock.

fn handleOnboardingStatus(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    // Only a missing row needs the question, so a launch that already decided
    // never reads the journal.
    if (self.onboarding.state == null) {
        try self.onboarding.settleExisting(try self.store.hasEntriesOrChats());
    }
    return self.onboarding.writeStatus(output);
}

fn handleOnboardingSave(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.onboarding.save(invocation.request.payload, output);
}

fn handleOnboardingReminderShown(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.onboarding.markReminderShown(output);
}

fn handleOnboardingRemindersOff(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.onboarding.turnRemindersOff(output);
}

fn handleOllamaPull(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    var name_buf: [160]u8 = undefined;
    var used: usize = 0;
    const name = journal.jsonString(invocation.request.payload, "name", &name_buf, &used) orelse return error.InvalidRequest;
    if (!ollama.validModelName(name)) return error.InvalidRequest;
    if (!self.pull_state.begin(self.io, name)) return error.DownloadInProgress;

    self.pull_abort = .{ .io = self.io };
    const owned = self.store.allocator.dupe(u8, name) catch {
        self.pull_state.clearActive(self.io);
        return error.OutOfMemory;
    };
    const thread = std.Thread.spawn(.{}, runPullJob, .{ self, owned }) catch {
        self.store.allocator.free(owned);
        self.pull_state.clearActive(self.io);
        return error.OutOfMemory;
    };
    thread.detach();

    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"started\":true}");
    return writer.buffered();
}

fn handleOllamaPulls(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    var model_buf: [128]u8 = undefined;
    var status_buf: [192]u8 = undefined;
    const snap = self.pull_state.snapshot(self.io, &model_buf, &status_buf);
    var writer = std.Io.Writer.fixed(output);
    if (!snap.present) {
        try writer.writeAll("{\"pull\":null}");
        return writer.buffered();
    }
    try writer.writeAll("{\"pull\":{\"model\":");
    try journal.writeJsonStringStreaming(&writer, snap.model);
    try writer.writeAll(",\"status\":");
    try journal.writeJsonStringStreaming(&writer, snap.status);
    try writer.print(
        ",\"completed\":{d},\"total\":{d},\"done\":{},\"cancelled\":{},\"failed\":{},\"active\":{}}}}}",
        .{ snap.completed, snap.total, snap.done, snap.cancelled, snap.failed, snap.active },
    );
    return writer.buffered();
}

fn handleOllamaPullCancel(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    self.pull_state.requestCancel(self.io);
    self.pull_abort.fire();
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

/// The app side of the dictation controller: where its window events go, and
/// what to do when a session ends.
fn dictationHost(self: *App) dictation_mod.Host {
    return .{
        .io = self.io,
        .services = self.services,
        .context = self,
        .emit_fn = emitDictationEvent,
        .session_ended_fn = dictationSessionEnded,
        .listening_fn = dictationListening,
    };
}

/// The display stays awake while the microphone is on, so display sleep does
/// not lock Sage in the middle of a sentence.
fn dictationListening(context: ?*anyopaque, on: bool) void {
    _ = context;
    display_awake.set(on);
}

fn emitDictationEvent(context: ?*anyopaque, name: []const u8, payload: []const u8) void {
    const self: *App = @ptrCast(@alignCast(context.?));
    const runtime = self.runtime orelse return;
    runtime.emitWindowEvent(1, name, payload) catch {};
}

/// The full idle time counts from the moment dictation ends.
fn dictationSessionEnded(context: ?*anyopaque) void {
    _ = context;
    session_lock.resetIdleClock();
}

fn handleDictationStatus(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    var writer = std.Io.Writer.fixed(output);
    try self.dictation.writeStatus(dictationHost(self), &writer);
    return writer.buffered();
}

/// Refuses while locked or securing. The other refusals are the controller's:
/// `DictationUnavailable`, `SpeechModelMissing`, `MicrophoneDenied`, and
/// `DictationBusy`.
fn handleDictationStart(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    const session = try self.dictation.start(dictationHost(self));
    var writer = std.Io.Writer.fixed(output);
    try writer.print("{{\"session\":{d}}}", .{session});
    return writer.buffered();
}

/// Never refuses, and works while locked. An unknown or ended session is a
/// no-op.
fn handleDictationStop(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    if (journal.jsonI64(invocation.request.payload, "session")) |session| {
        if (session > 0) {
            const discard = journal.jsonBool(invocation.request.payload, "discard") orelse false;
            self.dictation.stop(dictationHost(self), @intCast(session), discard);
        }
    }
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

/// Opens Privacy & Security > Microphone. The URL is fixed in
/// `microphone.zig`; the web view never picks it.
fn handleDictationOpenSettings(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    const services = self.services orelse return error.RuntimeUnavailable;
    try microphone.openSettings(services);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

/// Starts the speech model download. Progress shows in `dictation.status`.
fn handleDictationDownloadModel(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    const started = try self.dictation.downloadModel();
    var writer = std.Io.Writer.fixed(output);
    try writer.print("{{\"started\":{}}}", .{started});
    return writer.buffered();
}

fn syncEveWorldKey(self: *App) void {
    if (self.vault.enabled) {
        var data_key = self.vault.dataKey() orelse {
            self.eve.clearWorldKey();
            return;
        };
        defer std.crypto.secureZero(u8, &data_key);
        self.eve.setWorldKeyFromDataKey(&data_key);
        return;
    }
    self.eve.clearWorldKey();
}

fn syncMemoryFeatureMode(self: *App) !void {
    self.memory_mode_ready = false;
    if (self.data_dir.len == 0) {
        self.memory_mode_ready = true;
        return;
    }
    const enabled = build_options.memory_enabled;
    const previous = try memory_feature.read(self.io, self.store.allocator, self.data_dir);
    var current = previous;
    if (memory_feature.needsDisableReset(previous, enabled)) {
        try memory_feature.write(self.io, self.data_dir, .disabling);
        self.eve.stop();
        try wipeMemoryWorkflowData(self);
        try self.store.disableMemoriesAndChats();
        try memory_feature.write(self.io, self.data_dir, .disabled);
        current = .disabled;
    }
    if (memory_feature.needsEnableRefresh(current, enabled)) {
        try memory_feature.write(self.io, self.data_dir, .enabling);
        try self.store.refreshMemoryExtractions();
        current = .enabled;
    } else if (enabled) {
        current = .enabled;
    }
    if (current != previous or previous == .unknown) {
        try memory_feature.write(self.io, self.data_dir, current);
    }
    self.memory_mode_ready = true;
}

fn wipeMemoryWorkflowData(self: *App) !void {
    if (self.launch_mode.dev) {
        const workflow_dir = self.env_map.get("SAGE_DEV_EVE_WORKFLOW_DIR") orelse
            return error.DevWorkflowDirectoryUnavailable;
        return eve_sidecar.wipeWorkflowDirectoryStrict(self.io, workflow_dir);
    }
    try eve_sidecar.wipeWorkflowDataStrict(self.io, self.data_dir);
}

fn startEveSidecarAfterUnlock(self: *App) void {
    if (!self.lock.unlocked or isSecuring(self)) return;
    syncMemoryFeatureMode(self) catch |err| {
        if (self.agent.started) agent_server.setAvailable(&self.agent, false);
        std.log.err("memory feature transition failed: {s}", .{@errorName(err)});
        self.eve.setUnavailable("Chat is unavailable because Sage could not reset old memory sessions.");
        return;
    };
    moveOldMemories(self);
    if (self.agent.started) agent_server.setAvailable(&self.agent, true);
    syncEveWorldKey(self);
    self.eve.startNow();
}

/// Move the facts and events a person kept into Your notes, once, as
/// `Store.moveMemoriesIntoNotes` says. It runs on the loop thread after the
/// memory mode is settled, only in a memory build, and only while the journal is
/// unlocked and not securing, because it reads and writes encrypted rows. A
/// failure is logged and tried again at the next unlock or launch, and the old
/// rows stay until a run finishes.
fn moveOldMemories(self: *App) void {
    if (!build_options.memory_enabled) return;
    if (!self.lock.unlocked or isSecuring(self) or !self.memory_mode_ready) return;
    const moved = self.store.moveMemoriesIntoNotes() catch |err| {
        std.log.err("moving old memories into notes failed: {s}", .{@errorName(err)});
        return;
    };
    if (moved.notes > 0 or moved.deleted > 0) {
        std.log.info("moved {d} lines into {d} notes and deleted {d} old memories", .{ moved.lines, moved.notes, moved.deleted });
    }
}

/// The host would check for updates at launch, while the lock screen asks for
/// Touch ID, and its "A new version" sheet would open under that prompt. So
/// Sage runs the launch check here instead, once, as soon as it is unlocked.
/// A Sage with no lock runs it at launch.
fn checkForUpdatesOnceUnlocked(self: *App) void {
    if (!self.update_check_pending or !self.lock.unlocked) return;
    self.update_check_pending = false;
    const services = self.services orelse return;
    services.checkForUpdates(false) catch {};
}

fn stopAndWipeEveSidecar(self: *App) void {
    self.eve.stop();
    eve_sidecar.wipeWorkflowData(self.io, self.data_dir);
}

fn restartEveSidecar(self: *App) void {
    stopAndWipeEveSidecar(self);
    startEveSidecar(self);
}

fn startEveSidecar(self: *App) void {
    if (self.vault.enabled and !self.lock.unlocked) {
        self.eve.clearWorldKey();
        return;
    }
    syncEveWorldKey(self);
    self.eve.startNow();
}

fn handleEmbeddingsPending(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    return self.store.listPendingEmbeddings(invocation.request.payload, output);
}

fn handleDreamStatus(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    const last = self.store.lastDreamedAt() catch null;
    defer if (last) |text| self.store.allocator.free(text);
    // The same rows dream.start works through, so the dot matches what a Dream would do.
    const pending = self.store.countPendingDream(build_options.memory_enabled) catch 0;
    return self.dream_runner.writeStatus(if (last) |text| text else "", pending, output);
}

fn handleFeaturesGet(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoryModeReady(self);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll(if (build_options.memory_enabled) "{\"memory\":true}" else "{\"memory\":false}");
    return writer.buffered();
}

fn requireMemoriesEnabled() !void {
    if (!build_options.memory_enabled) return error.MemoryUnavailable;
}

fn handleMemorySearch(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoriesEnabled();
    return self.store.memorySearch(invocation.request.payload, output);
}

/// `memory.topics`: every topic, hidden ones too, as
/// `{ topics: [{ id, kind, name, otherNames, pinned, hidden, origin,
/// sourceCount, lastMentionedOn, hasPage, firstLine }], truncated }`.
fn handleMemoryTopics(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoriesEnabled();
    return self.store.topicsList(output);
}

/// `memory.topic`: one topic, or About you for id 0, with its lines, sources,
/// note, and page text.
fn handleMemoryTopic(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoriesEnabled();
    return self.store.topicDetail(invocation.request.payload, output);
}

/// `memory.topicSave`: every change in the payload in one write.
fn handleMemoryTopicSave(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoriesEnabled();
    return self.store.topicSave(invocation.request.payload, output);
}

fn handleMemoryTopicMerge(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoriesEnabled();
    return self.store.topicMerge(invocation.request.payload, output);
}

fn handleMemoryTopicDelete(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireReady(self);
    try requireMemoriesEnabled();
    return self.store.topicDelete(invocation.request.payload, output);
}

// --- lock ---

fn handleLockStatus(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    const securing = isSecuring(self);
    const scrubbing = self.scrub_pending and
        (self.lock.unlocked or (!self.rewrite_pending and !self.disable_pending));
    const extra: lock_mod.StatusExtra = .{
        .recovery_key_set = self.vault.enabled and self.vault.hasRecoverySlot(),
        .recovery_key_rotate = self.vault.enabled and self.vault.recovery_rotate,
        .file_vault = fileVaultState(self),
        .journal_id = if (self.journal_id) |*id| id else "",
        .password_slot_opens = passwordSlotOpens(self),
    };
    return self.lock.status(touchid.availability(), self.vault.enabled, securing, scrubbing, extra, output);
}

/// The page's answer to `lock:pending`: the open entry is saved, or cannot be.
/// It only ends a wait that `sessionLock` started, so it needs no unlock check
/// and cannot lock a Sage that nobody asked to lock.
fn handleLockSaved(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    if (self.lock_waits_for_page) finishSessionLock(self);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

/// The page's answer to `quit:pending`: the open entry is saved, or cannot be.
/// It only ends a wait that a quit started, so it needs no unlock check and
/// cannot quit a Sage that nobody asked to quit.
fn handleQuitSaved(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = context;
    _ = invocation;
    quit_save.saved();
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

fn handleLockSetIdleTimeout(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    const timeout_ms = journal.jsonI64(invocation.request.payload, "idleTimeoutMs") orelse return error.InvalidRequest;
    try self.lock.setIdleTimeout(timeout_ms);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

fn handleLockUnlock(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    // Verify first, then unwrap the data key, and only then open the lock:
    // if the stored key material cannot be opened, the app stays locked.
    var password_buf: [1024]u8 = undefined;
    var used: usize = 0;
    defer @memset(&password_buf, 0);
    const password = journal.jsonString(invocation.request.payload, "password", &password_buf, &used) orelse return error.InvalidRequest;
    if (password.len == 0) return error.InvalidRequest;
    if (passwordSlotOpens(self)) {
        try unlockWithoutHash(self, password);
    } else if (self.lock.verifyPassword(password)) {
        if (self.vault.enabled) try self.vault.unlockWithPassword(password);
    } else |err| switch (err) {
        // The stored value does not parse as a hash, so it would refuse every
        // password. A hash that parses and does not match still decides.
        error.InvalidEncoding, error.NoSpaceLeft => {
            if (!self.vault.enabled or !self.vault.hasPasswordSlot()) return err;
            try unlockWithoutHash(self, password);
        },
        else => return err,
    }
    self.lock.unlocked = true;
    restoreTouchIdCopy(self);
    clearUnloadOnLock();
    session_lock.resetIdleClock();
    self.syncLockMenu();
    startEveSidecarAfterUnlock(self);
    checkForUpdatesOnceUnlocked(self);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

/// Whether the password slot has to check the password, because the lock's own
/// hash is missing. Both are written together, so a slot on its own means that
/// the hash was lost, and the password still opens the journal.
fn passwordSlotOpens(self: *const App) bool {
    return !self.lock.unlocked and !self.lock.password_set and self.vault.enabled and self.vault.hasPasswordSlot();
}

/// Unlock with a password that has no usable hash to check it. Only the right one
/// opens the slot. A wrong guess counts and waits like any other. The hash is
/// written again, and if that fails, the next unlock comes here again.
fn unlockWithoutHash(self: *App, password: []const u8) !void {
    try self.lock.requireNoWait();
    self.vault.unlockWithPassword(password) catch |err| switch (err) {
        error.KeyUnwrapFailed => {
            self.lock.recordFailure();
            return error.WrongPassword;
        },
        else => return err,
    };
    self.lock.clearFailures();
    self.lock.saveHash(password) catch {};
}

/// After a password unlock, store the Touch ID copy of the data key again when
/// it is missing. On a new Mac the copy in the data protection keychain does
/// not come along, so this is how Touch ID works there again. A copy that is
/// there is left alone, and so is one that the Keychain cannot answer for. The
/// password already opened the journal, so a failed write changes nothing.
fn restoreTouchIdCopy(self: *App) void {
    if (!self.lock.touch_id_enabled or !self.vault.enabled) return;
    if (keychain.hasKey(self.keychainService()) != .missing) return;
    var key = self.vault.dataKey() orelse return;
    defer std.crypto.secureZero(u8, &key);
    _ = keychain.storeKey(self.keychainService(), &key);
}

// The first password on an encrypted journal gives someone a way to open the
// file offline, so it owes a fresh system prompt when Touch ID is the only
// method. An unlock with the recovery key is proof enough: the owner holds the
// key that opens everything, and may have forgotten the password.
fn handleLockSetPassword(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    var output: [64]u8 = undefined;
    // After an unlock with the recovery key, `setPassword` asks for no proof.
    const result = self.lock.setPassword(invocation.request.payload, &self.vault, &output) catch |err| switch (err) {
        error.TouchIdConfirmationRequired => {
            startLockPromptWithPayload(self, invocation, responder, .set_password, invocation.request.payload) catch |prompt_err| {
                respondErrorName(responder, invocation.request.id, prompt_err);
            };
            return;
        },
        else => {
            respondErrorName(responder, invocation.request.id, err);
            return;
        },
    };
    finishPasswordChange(self);
    responder.success(invocation.request.id, result) catch {};
}

/// A password change re-wraps the data key, so the previous wrap still sits in
/// the file until the rebuild. A failed rebuild is not a failed change: the new
/// password is already saved, so the command reports ok and the securing
/// screen retries through `encryption.scrub`.
fn finishPasswordChange(self: *App) void {
    self.syncLockMenu();
    scrubAfterKeyChange(self);
    startEveSidecarAfterUnlock(self);
}

fn scrubAfterKeyChange(self: *App) void {
    if (self.vault.scrub_pending and !self.rewrite_pending and !self.disable_pending) {
        self.scrub_pending = true;
        self.store.scrubStorage() catch return;
        markScrubPending(self, false) catch return;
    }
}

fn setPasswordAfterPrompt(self: *App, job: *LockJob) void {
    const payload = job.payload orelse {
        respondErrorName(job.responder, job.request_id, error.InvalidRequest);
        return;
    };
    var output: [64]u8 = undefined;
    const result = self.lock.setPasswordTrusted(payload, &self.vault, &output) catch |err| {
        respondErrorName(job.responder, job.request_id, err);
        return;
    };
    finishPasswordChange(self);
    job.responder.success(job.request_id, result) catch {};
}

/// Unlock with the recovery key, for a journal whose Keychain copy is gone or
/// whose owner forgot the password. The key shares the password's wrong-guess
/// count and wait, so switching between them buys a guesser nothing. Once in,
/// Sage puts the data key back in the Keychain and owes a new recovery key,
/// because the one just typed is no longer a secret.
fn handleLockUnlockRecoveryKey(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    if (!self.vault.enabled) return error.EncryptionNotEnabled;
    if (!self.vault.hasRecoverySlot()) return error.RecoveryKeyUnavailable;
    var typed_buf: [128]u8 = undefined;
    var used: usize = 0;
    defer @memset(&typed_buf, 0);
    const typed = journal.jsonString(invocation.request.payload, "recoveryKey", &typed_buf, &used) orelse return error.InvalidRequest;
    try self.lock.requireNoWait();
    self.vault.unlockWithRecovery(typed) catch |err| switch (err) {
        // A key that is not shaped like one is a typo, not a guess.
        error.WrongRecoveryKey => {
            self.lock.recordFailure();
            return err;
        },
        else => return err,
    };
    // The key is in memory now. If the rotation flag cannot be saved, stay
    // locked rather than let someone in who is never asked for a new key.
    self.vault.setRecoveryRotate(true) catch |err| {
        self.vault.lockMemory();
        return err;
    };
    self.lock.unlockRecovered();
    clearUnloadOnLock();
    // The recovery key already opened the journal, so a failed Keychain write
    // does not undo the unlock. The reply says so, and the page tells the
    // owner that Touch ID will not open the journal until a later unlock with
    // the recovery key stores the copy.
    var touch_id_key_saved = true;
    if (self.lock.touch_id_enabled) {
        var key = self.vault.dataKey() orelse return error.Locked;
        defer std.crypto.secureZero(u8, &key);
        touch_id_key_saved = keychain.storeKey(self.keychainService(), &key) != null;
    }
    session_lock.resetIdleClock();
    self.syncLockMenu();
    startEveSidecarAfterUnlock(self);
    checkForUpdatesOnceUnlocked(self);
    return recoveryUnlockReply(output, touch_id_key_saved);
}

/// `{"ok":true}`, plus `touchIdKeyMissing` when the Keychain write failed.
fn recoveryUnlockReply(output: []u8, touch_id_key_saved: bool) ![]const u8 {
    if (touch_id_key_saved) return encryptionOk(output);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true,\"touchIdKeyMissing\":true}");
    return writer.buffered();
}

/// Remove the password and leave Touch ID as the way in. Costs the current
/// password, except after an unlock with the recovery key. An encrypted
/// journal needs a recovery slot first: one already saved, or a new key that
/// Sage generated and the person typed back.
///
/// Every refusal comes before any write. The Keychain copy is replaced only
/// for a request that will go through, since a failed replace can leave Touch
/// ID with no copy at all.
fn handleLockRemovePassword(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    if (self.disable_pending) return error.Securing;
    const has_new_key = payloadHasRecoveryKey(invocation.request.payload);
    try self.lock.checkRemovePassword(invocation.request.payload, &self.vault, has_new_key);
    var bundle: ?vault_mod.Vault.WrapBundle = null;
    defer if (bundle) |*owned| owned.deinit(self.store.allocator);
    if (self.vault.enabled) {
        var data_key = self.vault.dataKey() orelse return error.Locked;
        defer std.crypto.secureZero(u8, &data_key);
        if (has_new_key) {
            var recovery_key = try takeRecoveryCandidate(self, invocation.request.payload);
            defer std.crypto.secureZero(u8, &recovery_key);
            bundle = try self.vault.wrapWithRecoveryKey(&recovery_key, &data_key);
        }
        // Touch ID is the everyday way in once the password is gone, so its
        // Keychain copy has to be there before the password is.
        if (self.lock.touch_id_enabled and keychain.storeKey(self.keychainService(), &data_key) == null) return error.KeychainFailed;
    }
    const result = try self.lock.commitRemovePassword(
        &self.vault,
        if (bundle) |*owned| owned else null,
        output,
    );
    wipeRecoveryCandidate(self);
    finishPasswordChange(self);
    return result;
}

// Turning Touch ID off and turning the lock off both weaken the lock, so both
// are async: with a password set they verify it and answer at once, and
// without one they owe a fresh system prompt. `startLockPrompt` shows that
// sheet and `drainLockJobs` applies the change on this thread when it
// succeeds. Turning Touch ID on shares the command and shows no sheet.

fn handleLockDisable(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    var output: [64]u8 = undefined;
    const result = self.lock.disable(invocation.request.payload, self.vault.enabled, &output) catch |err| switch (err) {
        // Touch ID is the only method, so the reply waits on the system sheet
        // instead of turning the lock off.
        error.TouchIdConfirmationRequired => {
            startLockPrompt(self, invocation, responder, .disable) catch |prompt_err| {
                respondLockFail(responder, invocation.request.id, prompt_err);
            };
            return;
        },
        else => {
            respondLockFail(responder, invocation.request.id, err);
            return;
        },
    };
    self.syncLockMenu();
    responder.success(invocation.request.id, result) catch {};
}

fn handleLockSetTouchId(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    const enabled = journal.jsonBool(invocation.request.payload, "enabled") orelse {
        respondFail(responder, invocation.request.id, "InvalidRequest");
        return;
    };
    if (enabled) {
        turnTouchIdOn(self, invocation.request.payload) catch |err| {
            respondLockFail(responder, invocation.request.id, err);
            return;
        };
        self.syncLockMenu();
        responder.success(invocation.request.id, "{\"ok\":true}") catch {};
        return;
    }
    keepPasswordSlot(self, invocation.request.payload) catch |err| {
        respondLockFail(responder, invocation.request.id, err);
        return;
    };
    var output: [64]u8 = undefined;
    const result = self.lock.setTouchId(invocation.request.payload, self.vault.enabled, &output) catch |err| switch (err) {
        // No password to check, so the reply waits on the system sheet.
        error.TouchIdConfirmationRequired => {
            startLockPrompt(self, invocation, responder, .clear_touch_id) catch |prompt_err| {
                respondLockFail(responder, invocation.request.id, prompt_err);
            };
            return;
        },
        else => {
            respondLockFail(responder, invocation.request.id, err);
            return;
        },
    };
    _ = keychain.deleteKey(self.keychainService());
    self.syncLockMenu();
    responder.success(invocation.request.id, result) catch {};
}

/// Before Touch ID goes off, make sure the password opens an encrypted journal.
/// The Keychain copy opens one whose password slot is missing or damaged, and
/// turning Touch ID off deletes that copy, which may be the last one of the key.
fn keepPasswordSlot(self: *App, payload: []const u8) !void {
    try requireUnlocked(self);
    if (!self.vault.enabled or !self.lock.password_set) return;
    var password_buf: [1024]u8 = undefined;
    var used: usize = 0;
    defer @memset(&password_buf, 0);
    const password = journal.jsonString(payload, "password", &password_buf, &used) orelse return error.CurrentPasswordRequired;
    if (self.vault.passwordOpensSlot(password)) return;
    try self.lock.checkCurrentPassword(payload);
    try self.vault.savePasswordSlot(password);
    scrubAfterKeyChange(self);
}

/// Turn Touch ID on. With a password set this adds a second way in, so it
/// costs the password, checked before the Keychain or the flag is written.
fn turnTouchIdOn(self: *App, payload: []const u8) !void {
    try self.lock.checkTouchIdOn(payload);
    if (!touchid.availability().prompt) return error.TouchIdUnavailable;
    // With encryption on, Touch ID needs the data key in the Keychain before
    // the flag flips, or the next biometric unlock could not unwrap.
    if (self.vault.enabled) {
        var key = self.vault.dataKey() orelse return error.Locked;
        defer std.crypto.secureZero(u8, &key);
        if (keychain.storeKey(self.keychainService(), &key) == null) return error.KeychainFailed;
    }
    try self.lock.commitTouchIdOn();
}

// --- encryption ---

// With a password set, enabling carries the password: it derives the wrapping
// key, and verifying it again proves the person at the keyboard knows it. With
// Touch ID as the only method there is no password, so the journal is wrapped
// by a recovery key that Sage generated and the person typed back, and Touch ID
// opens it day to day through the Keychain copy. The data key never leaves the
// process.

fn handleEncryptionEnable(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    if (self.disable_pending) return error.Securing;
    // The wrapping key comes from a password or from the recovery key that
    // pairs with Touch ID, so encryption needs one of the two.
    if (!self.lock.password_set and !self.lock.touch_id_enabled) return error.PasswordRequired;
    var password_buf: [1024]u8 = undefined;
    var used: usize = 0;
    defer @memset(&password_buf, 0);
    var password: ?[]const u8 = null;
    var recovery_key: ?[vault_mod.recovery_key_len]u8 = null;
    defer if (recovery_key) |*key| std.crypto.secureZero(u8, key);
    if (self.lock.password_set) {
        const typed = journal.jsonString(invocation.request.payload, "password", &password_buf, &used) orelse return error.InvalidRequest;
        try self.lock.verifyPassword(typed);
        password = typed;
    } else if (!self.vault.enabled) {
        recovery_key = try takeRecoveryCandidate(self, invocation.request.payload);
    }
    defer if (recovery_key != null) wipeRecoveryCandidate(self);
    const fresh = !self.vault.enabled;
    if (fresh) {
        if (password) |typed| {
            try self.vault.enable(typed);
        } else {
            try self.vault.enableWithRecovery(&recovery_key.?);
        }
        syncPendingFlags(self);
    }
    // With Touch ID on, the same data key goes into the Keychain so the
    // biometric prompt can unwrap it. If that write fails on a fresh
    // enable, roll the whole thing back rather than leave Touch ID unable
    // to unlock.
    if (self.lock.touch_id_enabled) {
        var key = self.vault.dataKey() orelse return error.Locked;
        defer std.crypto.secureZero(u8, &key);
        if (keychain.storeKey(self.keychainService(), &key) == null) {
            if (fresh) {
                self.store.setRowsEncrypted(false) catch {};
                self.vault.disable() catch {};
                syncPendingFlags(self);
            }
            return error.KeychainFailed;
        }
    }
    // A retry after a failed first attempt, or a launch that crashed mid-
    // rewrite, finds the vault already on: mark the rewrite unfinished and
    // let the walk below finish the job.
    try markRewritePending(self, true);
    stopAndWipeEveSidecar(self);
    try self.store.setRowsEncrypted(true);
    try self.vault.setCiphertextChecked(true);
    try markRewritePending(self, false);
    try markScrubPending(self, true);
    // Rows are encrypted. A failed rebuild is not a failed enable: return
    // ok and let the UI retry the scrub.
    self.store.scrubStorage() catch {
        return encryptionOk(output);
    };
    try markScrubPending(self, false);
    startEveSidecarAfterUnlock(self);
    return encryptionOk(output);
}

// --- recovery key

fn wipeRecoveryCandidate(self: *App) void {
    if (self.recovery_candidate) |*candidate| std.crypto.secureZero(u8, candidate);
    self.recovery_candidate = null;
}

fn payloadHasRecoveryKey(payload: []const u8) bool {
    var buf: [128]u8 = undefined;
    var used: usize = 0;
    defer @memset(&buf, 0);
    return journal.jsonString(payload, "recoveryKey", &buf, &used) != null;
}

/// Read the typed recovery key and check it against the one Sage generated.
/// The caller zeroes the returned copy, and wipes the candidate once it has
/// been used.
fn takeRecoveryCandidate(self: *App, payload: []const u8) ![vault_mod.recovery_key_len]u8 {
    var typed_buf: [128]u8 = undefined;
    var used: usize = 0;
    defer @memset(&typed_buf, 0);
    const typed = journal.jsonString(payload, "recoveryKey", &typed_buf, &used) orelse return error.InvalidRequest;
    var normalized: [vault_mod.recovery_key_len]u8 = undefined;
    defer std.crypto.secureZero(u8, &normalized);
    if (!vault_mod.normalizeRecoveryKey(typed, &normalized)) return error.InvalidRecoveryKey;
    const candidate = self.recovery_candidate orelse return error.RecoveryKeyRequired;
    if (!std.crypto.timing_safe.eql([vault_mod.recovery_key_len]u8, normalized, candidate)) return error.RecoveryKeyMismatch;
    return candidate;
}

/// Generate a recovery key, hold it as the candidate, and write it into
/// `output` for the dialog to show once.
fn issueRecoveryKey(self: *App, output: []u8) ![]const u8 {
    var key: [vault_mod.recovery_key_len]u8 = undefined;
    defer std.crypto.secureZero(u8, &key);
    try vault_mod.generateRecoveryKey(self.io, &key);
    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    defer std.crypto.secureZero(u8, &shown);
    vault_mod.formatRecoveryKey(&key, &shown);
    self.recovery_candidate = key;
    var writer = std.Io.Writer.fixed(output);
    try writer.print("{{\"recoveryKey\":\"{s}\"}}", .{shown});
    return writer.buffered();
}

fn replyWithRecoveryKey(self: *App, responder: native_sdk.bridge.AsyncResponder, id: []const u8) !void {
    var output: [128]u8 = undefined;
    defer @memset(&output, 0);
    const json = try issueRecoveryKey(self, &output);
    responder.success(id, json) catch {};
}

/// Hand out a new recovery key after proof that the owner is here: the
/// password when one is set, a fresh system prompt when Touch ID is the only
/// method, nothing extra right after an unlock with the recovery key. The key
/// only counts once it comes back through `encryption.enable` or
/// `encryption.saveRecoveryKey`.
fn handleEncryptionNewRecoveryKey(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    newRecoveryKey(self, invocation, responder) catch |err| respondErrorName(responder, invocation.request.id, err);
}

fn newRecoveryKey(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    try requireUnlocked(self);
    if (self.disable_pending) return error.Securing;
    if (!self.vault.enabled and !self.lock.password_set and !self.lock.touch_id_enabled) return error.PasswordRequired;
    switch (self.lock.proofRequired()) {
        .none => return replyWithRecoveryKey(self, responder, invocation.request.id),
        .password => {
            var password_buf: [1024]u8 = undefined;
            var used: usize = 0;
            defer @memset(&password_buf, 0);
            const password = journal.jsonString(invocation.request.payload, "password", &password_buf, &used) orelse return error.CurrentPasswordRequired;
            try self.lock.verifyPassword(password);
            return replyWithRecoveryKey(self, responder, invocation.request.id);
        },
        .prompt => return startLockPrompt(self, invocation, responder, .new_recovery_key),
    }
}

fn newRecoveryKeyAfterPrompt(self: *App, job: *LockJob) void {
    requireUnlocked(self) catch |err| {
        respondErrorName(job.responder, job.request_id, err);
        return;
    };
    replyWithRecoveryKey(self, job.responder, job.request_id) catch |err| respondErrorName(job.responder, job.request_id, err);
}

/// Replace the recovery slot with the key Sage generated and the person typed
/// back, for "Make a new recovery key" and the one owed after a recovery
/// unlock. The old wrap is scrubbed from the file.
fn handleEncryptionSaveRecoveryKey(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    try requireUnlocked(self);
    if (self.disable_pending) return error.Securing;
    if (!self.vault.enabled) return error.EncryptionNotEnabled;
    var recovery_key = try takeRecoveryCandidate(self, invocation.request.payload);
    defer std.crypto.secureZero(u8, &recovery_key);
    var data_key = self.vault.dataKey() orelse return error.Locked;
    defer std.crypto.secureZero(u8, &data_key);
    var bundle = try self.vault.wrapWithRecoveryKey(&recovery_key, &data_key);
    defer bundle.deinit(self.store.allocator);
    try self.vault.saveRecoverySlot(&bundle);
    wipeRecoveryCandidate(self);
    syncPendingFlags(self);
    scrubAfterKeyChange(self);
    startEveSidecarAfterUnlock(self);
    return encryptionOk(output);
}

fn handleEncryptionScrub(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = invocation;
    const self: *App = @ptrCast(@alignCast(context));
    var encryption_kept = false;
    if (self.disable_pending) {
        try requireUnlocked(self);
        if (self.vault.disableRequested()) {
            if (finishEncryptionDisable(self)) {
                return encryptionOk(output);
            } else |err| switch (err) {
                // A field is damaged, and trying again would stop at it again.
                // Encryption stays on, and the walk below encrypts the damaged
                // text as it is, so every other field opens.
                error.CorruptField => encryption_kept = true,
                else => return err,
            }
        } else if (self.vault.enabled) {
            // Nothing shows that an unlocked Sage asked for this, so encryption
            // stays on, and the walk below encrypts the rows that are plain.
            // Nothing a wrong key encrypts could be read later, so the key has
            // to open the journal by the rules for a Keychain copy.
            var key = self.vault.dataKey() orelse return error.Locked;
            defer std.crypto.secureZero(u8, &key);
            if (!keychainKeyOpensJournal(self, &key)) return error.KeyNotChecked;
        }
        try self.vault.dropDisableRequest();
        syncPendingFlags(self);
    }
    if (self.rewrite_pending) {
        try requireUnlocked(self);
        stopAndWipeEveSidecar(self);
        try self.store.setRowsEncrypted(true);
        try self.vault.setCiphertextChecked(true);
        try markRewritePending(self, false);
        try markScrubPending(self, true);
    }
    if (self.scrub_pending) {
        try self.store.scrubStorage();
        try markScrubPending(self, false);
    }
    startEveSidecarAfterUnlock(self);
    if (!encryption_kept) return encryptionOk(output);
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true,\"encryptionKept\":true}");
    return writer.buffered();
}

fn encryptionOk(output: []u8) ![]const u8 {
    var writer = std.Io.Writer.fixed(output);
    try writer.writeAll("{\"ok\":true}");
    return writer.buffered();
}

/// Remove encryption. With a password, that password is the proof. With Touch
/// ID as the only method, a fresh system prompt is, and an unlock with the
/// recovery key counts as proof for the rest of that session.
fn handleEncryptionDisable(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    encryptionDisable(self, invocation, responder) catch |err| respondErrorName(responder, invocation.request.id, err);
}

fn encryptionDisable(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    try requireUnlocked(self);
    if (!self.vault.enabled) return error.EncryptionNotEnabled;
    switch (self.lock.proofRequired()) {
        .none => {},
        .prompt => return startLockPrompt(self, invocation, responder, .disable_encryption),
        .password => {
            var password_buf: [1024]u8 = undefined;
            var used: usize = 0;
            defer @memset(&password_buf, 0);
            const password = journal.jsonString(invocation.request.payload, "password", &password_buf, &used) orelse return error.InvalidRequest;
            try self.lock.verifyPassword(password);
        },
    }
    try disableEncryptionNow(self);
    responder.success(invocation.request.id, "{\"ok\":true}") catch {};
}

fn disableEncryptionNow(self: *App) !void {
    try requireUnlocked(self);
    try self.vault.beginDisable();
    syncPendingFlags(self);
    try finishEncryptionDisable(self);
}

fn disableEncryptionAfterPrompt(self: *App, job: *LockJob) void {
    disableEncryptionNow(self) catch |err| {
        respondErrorName(job.responder, job.request_id, err);
        return;
    };
    job.responder.success(job.request_id, "{\"ok\":true}") catch {};
}

fn finishEncryptionDisable(self: *App) !void {
    try requireUnlocked(self);
    if (!self.disable_pending) return error.DisableNotPending;

    stopAndWipeEveSidecar(self);
    // Keep the key and setup rows until every protected field decrypts.
    try self.store.setRowsEncrypted(false);
    try self.vault.disable();
    syncPendingFlags(self);
    _ = keychain.deleteKey(self.keychainService());

    // The database is now plaintext and no longer needs the data key. Persist
    // the rebuild separately so a failed or interrupted vacuum can retry.
    try markScrubPending(self, true);
    try self.store.scrubStorage();
    try markScrubPending(self, false);
    startEveSidecarAfterUnlock(self);
}

// --- embeddings (async bridge commands) ---

// Embedding work blocks on a local HTTP server, so it must not run on the
// event loop: the async handler starts a job on a worker thread, the worker
// pushes the finished job to the embed queue and nudges the loop with
// `services.wake()`, and the `.effects_wake` event drains the queue on the
// loop thread. The database and bridge responders are only touched on the
// loop thread. Errors never escape the async handlers — an error that
// escapes bridge dispatch terminates the app — they become failure responses.

/// A wedged Ollama answers the status check slowly or never; fail fast.
const status_timeout_ms = ollama.status_timeout_ms;
/// Model load plus inference on a long entry can legitimately take a while.
const generate_timeout_ms = 120_000;
/// A recall waits this long for its query to be embedded. Chat holds the turn
/// until the recall answers, so a slow embedding costs the turn its sources and
/// no more.
const recall_embed_timeout_ms = 10_000;
/// An entry's chunks go to Ollama this many at a time.
const embed_chunks_per_call = 32;
/// Tidy can wait behind a Dream request for the same model, then generate.
const tidy_timeout_ms = 180_000;

const EmbedQueue = struct {
    mutex: std.Io.Mutex = .init,
    jobs: std.ArrayList(*EmbedJob) = .empty,

    fn push(self: *EmbedQueue, io: std.Io, job: *EmbedJob) void {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        // On allocation failure the job is dropped and the frontend promise
        // never settles; the process is out of memory either way.
        self.jobs.append(std.heap.page_allocator, job) catch {};
    }

    fn takeAll(self: *EmbedQueue, io: std.Io) []*EmbedJob {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const done = std.heap.page_allocator.dupe(*EmbedJob, self.jobs.items) catch return &.{};
        self.jobs.clearRetainingCapacity();
        return done;
    }
};

const EmbedJob = struct {
    kind: Kind,
    responder: native_sdk.bridge.AsyncResponder,
    request_id: []u8,
    entry_id: i64 = 0,
    chunks: [][]const u8 = &.{},
    // Written by the worker thread, read by the loop thread after the wake.
    status: ollama.Status = .{ .running = false, .model_pulled = false },
    model_name: []const u8 = "",
    vectors: [][]f32 = &.{},
    chat_models: ollama.ChatModels = .{ .running = false },
    delete_name: []const u8 = "",
    /// Written by the setup status worker.
    setup_installed: bool = false,
    setup_running: bool = false,
    err: ?anyerror = null,
    /// Snapshot of `Store.data_generation` when the job started.
    generation: u64 = 0,
    chat_id: i64 = 0,
    /// A `generate_summary` job's summary: when it was written, so the write
    /// can tell that Dream has not replaced it since. A `generate` job keeps the
    /// entry's `updated_at` here, and a `generate_line` job the line's, for the
    /// same check.
    summarized_at: []u8 = &.{},
    /// A `generate_line` job's line.
    line_id: i64 = 0,
    /// Written by the `model_info` worker. Null when Ollama is not running.
    model_info: ?[]ollama.PulledModel = null,
    /// The chat messages a `generate_chat` job embeds, read on the loop thread.
    chat_batch: journal.ChatIndexBatch = .{},
    /// A `tidy` job's text and its cleaned reply.
    tidy_text: []u8 = &.{},
    tidy_result: []u8 = &.{},

    const Kind = enum { status, generate, generate_chat, generate_summary, generate_line, models, model_info, start, delete, setup_status, tidy };
};

fn handleEmbeddingsStatus(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    startStatusJob(self, invocation, responder) catch {
        respondFail(responder, invocation.request.id, "Could not check local AI.");
    };
}

fn handleEmbeddingsGenerate(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    if (!self.lock.unlocked) {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    }
    if (isSecuring(self)) {
        respondFail(responder, invocation.request.id, "Sage is securing your journal.");
        return;
    }
    if (journal.jsonHas(invocation.request.payload, "summaryId")) {
        startGenerateSummaryJob(self, invocation, responder) catch |err| {
            const message = switch (err) {
                error.InvalidRequest => "Missing entry id.",
                error.NotFound => "Summary not found.",
                else => "Could not start embedding.",
            };
            respondFail(responder, invocation.request.id, message);
        };
        return;
    }
    if (journal.jsonHas(invocation.request.payload, "lineId")) {
        startGenerateLineJob(self, invocation, responder) catch |err| {
            const message = switch (err) {
                error.InvalidRequest => "Missing line id.",
                else => "Could not start embedding.",
            };
            respondFail(responder, invocation.request.id, message);
        };
        return;
    }
    if (journal.jsonHas(invocation.request.payload, "chatId")) {
        startGenerateChatJob(self, invocation, responder) catch |err| {
            const message = switch (err) {
                error.InvalidRequest => "Missing chat id.",
                error.NotFound => "Chat not found.",
                else => "Could not start embedding.",
            };
            respondFail(responder, invocation.request.id, message);
        };
        return;
    }
    startGenerateJob(self, invocation, responder) catch |err| {
        const message = switch (err) {
            error.InvalidRequest => "Missing entry id.",
            error.NotFound => "Entry not found.",
            else => "Could not start embedding.",
        };
        respondFail(responder, invocation.request.id, message);
    };
}

/// Tidy spoken text with the Tidy model. The web view sends the text it
/// selected and gets the cleaned text back. Every refusal is a message, and no
/// error leaves this handler.
fn handleJournalTidy(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    startTidyJob(self, invocation, responder) catch |err| {
        const message = switch (err) {
            error.TidyTooLong => "Select less text to tidy.",
            else => "Could not tidy the text.",
        };
        respondFail(responder, invocation.request.id, message);
    };
}

fn startTidyJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const payload = invocation.request.payload;
    // The decoded text is never longer than its JSON form.
    const decoded = try allocator.alloc(u8, payload.len);
    defer allocator.free(decoded);
    var used: usize = 0;
    const text = journal.jsonString(payload, "text", decoded, &used) orelse return error.InvalidRequest;
    const trimmed = std.mem.trim(u8, text, " \t\r\n");
    if (trimmed.len > ollama.max_tidy_input_bytes) return error.TidyTooLong;
    if (trimmed.len == 0) {
        // Nothing to clean: hand the text back as it came.
        var body = std.Io.Writer.Allocating.init(allocator);
        defer body.deinit();
        try writeTidyBody(&body.writer, text);
        try responder.success(invocation.request.id, body.written());
        return;
    }

    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .tidy,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .tidy_text = try allocator.dupe(u8, text),
    };
    errdefer allocator.free(job.request_id);
    errdefer allocator.free(job.tidy_text);
    const thread = try std.Thread.spawn(.{}, runTidyJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self) });
    thread.detach();
}

fn writeTidyBody(writer: *std.Io.Writer, text: []const u8) !void {
    try writer.writeAll("{\"text\":");
    try journal.writeJsonStringStreaming(writer, text);
    try writer.writeByte('}');
}

fn handleOllamaModels(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    startModelsJob(self, invocation, responder) catch {
        respondFail(responder, invocation.request.id, "Could not list local AI models.");
    };
}

fn handleOllamaStart(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    startOllamaStartJob(self, invocation, responder) catch {
        respondFail(responder, invocation.request.id, "Could not start local AI.");
    };
}

/// Whether Ollama is installed and running, and the two model names Sage
/// looks for. Setup picks its screen from this. The probe touches the network
/// and the disk, so it runs on a worker thread.
fn handleOllamaSetupStatus(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    startSetupStatusJob(self, invocation, responder) catch {
        respondFail(responder, invocation.request.id, "Could not check local AI.");
    };
}

fn handleOllamaDelete(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    requireUnlocked(self) catch {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    };
    var name_buf: [160]u8 = undefined;
    var used: usize = 0;
    const name = journal.jsonString(invocation.request.payload, "name", &name_buf, &used);
    if (name == null or !ollama.validModelName(name.?)) {
        respondFail(responder, invocation.request.id, "Missing model name.");
        return;
    }
    if (self.pull_state.matchesActive(self.io, name.?)) {
        respondFail(responder, invocation.request.id, "A download of this model is in progress.");
        return;
    }
    startDeleteJob(self, invocation, responder, name.?) catch {
        respondFail(responder, invocation.request.id, "Could not delete the model.");
    };
}

fn handleDreamStart(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    if (!self.lock.unlocked) {
        respondFail(responder, invocation.request.id, "Sage is locked.");
        return;
    }
    if (isSecuring(self)) {
        respondFail(responder, invocation.request.id, "Sage is securing your journal.");
        return;
    }
    dream.start(dreamHost(self), responder, invocation.request.id) catch |err| {
        const message = switch (err) {
            error.DreamInProgress => "Sage is already dreaming.",
            else => "Could not start dreaming.",
        };
        respondFail(responder, invocation.request.id, message);
    };
}

fn respondFail(responder: native_sdk.bridge.AsyncResponder, id: []const u8, message: []const u8) void {
    responder.fail(id, .handler_failed, message) catch {};
}

fn startStatusJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .status,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runStatusJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self), &self.ollama_server });
    thread.detach();
}

fn startModelsJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .models,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runModelsJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self) });
    thread.detach();
}

/// The start can wait up to `start_timeout_ms` for the server to answer, so it
/// runs on a worker thread, not inside the bridge call.
fn startOllamaStartJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .start,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runStartJob, .{ self.io, allocator, self.embed_queue, services, job, &self.ollama_server });
    thread.detach();
}

fn startSetupStatusJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .setup_status,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runSetupStatusJob, .{ self.io, allocator, self.embed_queue, services, job, &self.ollama_server });
    thread.detach();
}

fn startDeleteJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder, name: []const u8) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .delete,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .delete_name = try allocator.dupe(u8, name),
    };
    errdefer allocator.free(job.request_id);
    errdefer allocator.free(job.delete_name);
    const thread = try std.Thread.spawn(.{}, runDeleteJob, .{ self.io, allocator, self.embed_queue, services, job });
    thread.detach();
}

fn startGenerateJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const id = journal.jsonI64(invocation.request.payload, "id") orelse return error.InvalidRequest;

    // The body read and chunking are fast and keep the database on the loop
    // thread; only the Ollama round-trip moves to a worker.
    const updated_at = try self.store.sourceUpdatedAt(.entry, id);
    var updated_at_owned = true;
    defer if (updated_at_owned) allocator.free(updated_at);
    const loaded = try self.store.loadBody(id);
    defer {
        allocator.free(loaded.body);
        allocator.free(loaded.format);
    }
    const text = try ollama.extractPlainText(allocator, loaded.body, loaded.format);
    defer allocator.free(text);
    if (std.mem.trim(u8, text, " \t\r\n").len == 0) {
        try self.store.clearEntryIndex(id);
        try responder.success(invocation.request.id, "{\"chunks\":0,\"dimensions\":0,\"model\":\"\"}");
        return;
    }
    const chunks = try ollama.chunkText(allocator, text);
    var chunks_owned = true;
    defer if (chunks_owned) {
        for (chunks) |chunk| allocator.free(chunk);
        allocator.free(chunks);
    };

    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .generate,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .entry_id = id,
        .chunks = chunks,
        .summarized_at = updated_at,
        .generation = self.store.data_generation,
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runGenerateJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self) });
    thread.detach();
    chunks_owned = false;
    updated_at_owned = false;
}

/// Embed an entry's stored summary again, with no summary model: the text
/// stays and only the vector changes. This is for a summary whose vector was
/// made by an older recipe (`journal.summary_embed_version`). The answer's
/// `updated` is false when there was nothing to do, or when Dream wrote a
/// newer summary while this one was being embedded.
fn startGenerateSummaryJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const id = journal.jsonI64(invocation.request.payload, "summaryId") orelse return error.InvalidRequest;

    // Reading and decrypting the summary keeps the database on the loop
    // thread; only the Ollama round-trip moves to a worker.
    const stored = (try self.store.summaryToReembed(id)) orelse {
        try responder.success(invocation.request.id, "{\"chunks\":0,\"dimensions\":0,\"model\":\"\",\"updated\":false}");
        return;
    };
    var stored_owned = true;
    defer if (stored_owned) stored.deinit(allocator);

    const chunks = try allocator.alloc([]const u8, 1);
    errdefer allocator.free(chunks);
    chunks[0] = stored.text;

    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .generate_summary,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .entry_id = id,
        .chunks = chunks,
        .summarized_at = stored.summarized_at,
        .generation = self.store.data_generation,
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runGenerateJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self) });
    thread.detach();
    // The job owns the text and the time now.
    stored_owned = false;
}

/// Embed a line of Dream's again, from its wording, after the embedding model
/// changed. `updated` is false when the line had a vector already or changed
/// while it was being embedded.
fn startGenerateLineJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const id = journal.jsonI64(invocation.request.payload, "lineId") orelse return error.InvalidRequest;

    // Reading and decrypting the line keeps the database on the loop thread;
    // only the Ollama round-trip moves to a worker.
    const stored = (try self.store.lineToReembed(id)) orelse {
        try responder.success(invocation.request.id, "{\"chunks\":0,\"dimensions\":0,\"model\":\"\",\"updated\":false}");
        return;
    };
    var stored_owned = true;
    defer if (stored_owned) stored.deinit(allocator);

    const chunks = try allocator.alloc([]const u8, 1);
    errdefer allocator.free(chunks);
    chunks[0] = stored.text;

    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .generate_line,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .line_id = id,
        .chunks = chunks,
        .summarized_at = stored.updated_at,
        .generation = self.store.data_generation,
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runGenerateJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self) });
    thread.detach();
    // The job owns the text and the time now.
    stored_owned = false;
}

/// Index the next chat messages that have no row, up to one batch. The
/// answer's `more` asks the caller to call again: the chat has more messages
/// to index, or it was saved while this batch was being embedded.
fn startGenerateChatJob(self: *App, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) !void {
    const services = self.services orelse return error.RuntimeUnavailable;
    const allocator = self.store.allocator;
    const chat_id = journal.jsonI64(invocation.request.payload, "chatId") orelse return error.InvalidRequest;

    // Decrypting the new messages keeps the database on the loop thread; only
    // the Ollama round-trip moves to a worker.
    var batch = try self.store.chatMessagesToIndex(chat_id, journal.chat_index_batch_messages);
    var batch_owned = true;
    defer if (batch_owned) batch.deinit(allocator);

    if (batch.messages.len == 0) {
        _ = try self.store.addChatMessageEmbeddings(chat_id, batch, &.{}, "");
        try responder.success(invocation.request.id, "{\"chunks\":0,\"dimensions\":0,\"model\":\"\",\"more\":false}");
        return;
    }

    const job = try allocator.create(EmbedJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .kind = .generate_chat,
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .chat_id = chat_id,
        .chat_batch = batch,
        .generation = self.store.data_generation,
    };
    errdefer allocator.free(job.request_id);
    const thread = try std.Thread.spawn(.{}, runGenerateChatJob, .{ self.io, allocator, self.embed_queue, services, job, currentModels(self) });
    thread.detach();
    batch_owned = false;
}

fn runStatusJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, models: ollama.ModelPrefixes, server: *ollama_server.Server) void {
    // A crashed server comes back on this poll, at most once per retry interval.
    server.ensureRunning(io);
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, status_timeout_ms);
    job.status = ollama.checkStatus(io, allocator, &abort, models);
    job.model_name = job.status.model_name;
    ollama.finishWatchdog(&abort, watchdog);
    queue.push(io, job);
    services.wake() catch {};
}

fn runGenerateJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, models: ollama.ModelPrefixes) void {
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, generate_timeout_ms);
    const status = ollama.checkStatus(io, allocator, &abort, models);
    ollama.finishWatchdog(&abort, watchdog);
    if (!status.running) {
        job.err = error.OllamaNotRunning;
    } else if (!status.model_pulled or status.model_name.len == 0) {
        job.err = error.ModelNotPulled;
    } else {
        job.model_name = status.model_name;
        // A long entry has many chunks, so they go out a batch at a time,
        // each under its own time limit.
        if (ollama.embedInBatches(io, allocator, job.chunks, job.model_name, .document, embed_chunks_per_call, generate_timeout_ms)) |vectors| {
            job.vectors = vectors;
        } else |err| {
            job.err = err;
        }
    }
    queue.push(io, job);
    services.wake() catch {};
}

fn runGenerateChatJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, models: ollama.ModelPrefixes) void {
    defer {
        queue.push(io, job);
        services.wake() catch {};
    }
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, status_timeout_ms);
    const status = ollama.checkStatus(io, allocator, &abort, models);
    ollama.finishWatchdog(&abort, watchdog);
    job.model_name = status.model_name;
    if (!status.running) {
        job.err = error.OllamaNotRunning;
        return;
    }
    if (!status.model_pulled or status.model_name.len == 0) {
        job.err = error.ModelNotPulled;
        return;
    }
    const texts = job.chat_batch.texts(allocator) catch |err| {
        job.err = err;
        return;
    };
    defer allocator.free(texts);
    job.vectors = ollama.embedInBatches(io, allocator, texts, job.model_name, .document, journal.chat_index_batch_messages, generate_timeout_ms) catch |err| {
        job.err = err;
        return;
    };
}

fn runModelsJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, models: ollama.ModelPrefixes) void {
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, status_timeout_ms);
    job.chat_models = ollama.listChatModels(io, allocator, &abort, models);
    ollama.finishWatchdog(&abort, watchdog);
    queue.push(io, job);
    services.wake() catch {};
}

fn runStartJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, server: *ollama_server.Server) void {
    ollama.startServer(io, allocator, server) catch |err| {
        job.err = err;
    };
    queue.push(io, job);
    services.wake() catch {};
}

fn runSetupStatusJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, server: *ollama_server.Server) void {
    // Setup polls this one instead of `embeddings.status`, so a server that
    // failed to start comes back here too, at most once per retry interval.
    server.ensureRunning(io);
    const status = ollama.setupStatus(io, allocator, server);
    job.setup_installed = status.installed;
    job.setup_running = status.running;
    queue.push(io, job);
    services.wake() catch {};
}

fn runDeleteJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob) void {
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, status_timeout_ms);
    ollama.deleteModel(io, allocator, job.delete_name, &abort) catch |err| {
        job.err = err;
    };
    ollama.finishWatchdog(&abort, watchdog);
    queue.push(io, job);
    services.wake() catch {};
}

/// Checks the summary model, then asks it to tidy the text. Ollama answers
/// requests for one model in turn, so this waits behind Dream.
fn runTidyJob(io: std.Io, allocator: std.mem.Allocator, queue: *EmbedQueue, services: native_sdk.platform.PlatformServices, job: *EmbedJob, models: ollama.ModelPrefixes) void {
    defer {
        queue.push(io, job);
        services.wake() catch {};
    }
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, tidy_timeout_ms);
    defer ollama.finishWatchdog(&abort, watchdog);
    const status = ollama.checkModel(io, allocator, &abort, &models.tidy);
    defer if (status.name.len > 0) allocator.free(status.name);
    if (!status.running) {
        job.err = error.OllamaNotRunning;
        return;
    }
    if (status.name.len == 0) {
        job.err = error.TidyModelNotPulled;
        return;
    }
    // Tidy never thinks. A model `/api/show` cannot read gets no `think` field.
    const think: ollama.Think = if (ollama.showModel(io, allocator, status.name, &abort)) |info| ollama.tidyThink(info) else |_| .model_default;
    job.tidy_result = ollama.tidy(io, allocator, job.tidy_text, status.name, think, &abort) catch |err| {
        job.err = err;
        return;
    };
}

fn runPullJob(self: *App, name: []u8) void {
    const allocator = self.store.allocator;
    defer allocator.free(name);
    const watchdog = ollama.startWatchdog(&self.pull_abort, ollama.pull_timeout_ms);
    const result = ollama.pullModel(self.io, allocator, name, &self.pull_state, &self.pull_abort);
    ollama.finishWatchdog(&self.pull_abort, watchdog);
    self.pull_state.finish(self.io, result);
    if (self.services) |services| services.wake() catch {};
}

/// `{ installed, running, embedModel, summaryModel }`. The names are the ones
/// Sage looks for: the default, or the one `SAGE_EMBED_MODEL` and
/// `SAGE_SUMMARY_MODEL` set.
fn writeSetupStatus(writer: *std.Io.Writer, status: ollama.SetupStatus, models: ollama.ModelPrefixes) !void {
    try writer.print("{{\"installed\":{},\"running\":{},\"embedModel\":", .{ status.installed, status.running });
    try journal.writeJsonStringStreaming(writer, models.embed.text());
    try writer.writeAll(",\"summaryModel\":");
    try journal.writeJsonStringStreaming(writer, models.summary.text());
    try writer.writeByte('}');
}

/// The text a failed start shows. Port busy and timeout end with the server's
/// last log line when there is one, so the reason shows without opening the log.
fn startFailureMessage(buf: []u8, self: *App, err: anyerror) []const u8 {
    var line_buf: [512]u8 = undefined;
    const last = self.ollama_server.lastLogLine(self.io, &line_buf);
    return switch (err) {
        error.OllamaMissing => "Sage's local AI files are missing. Reinstall Sage.",
        error.OllamaPortBusy => withLogLine(buf, "Port {d} is in use by another app.", .{ollama.port}, last),
        error.OllamaStartTimeout => withLogLine(buf, "Local AI did not start in time.", .{}, last),
        else => "Could not start local AI.",
    };
}

fn withLogLine(buf: []u8, comptime fmt: []const u8, args: anytype, last: []const u8) []const u8 {
    const lead = std.fmt.bufPrint(buf, fmt, args) catch return "Could not start local AI.";
    if (last.len == 0) return lead;
    const tail = std.fmt.bufPrint(buf[lead.len..], " {s}", .{last}) catch return lead;
    return buf[0 .. lead.len + tail.len];
}

fn drainEmbedJobs(self: *App) void {
    const jobs = self.embed_queue.takeAll(self.io);
    defer if (jobs.len > 0) std.heap.page_allocator.free(jobs);
    for (jobs) |job| completeEmbedJob(self, job);
}

fn completeEmbedJob(self: *App, job: *EmbedJob) void {
    const allocator = self.store.allocator;
    defer {
        allocator.free(job.request_id);
        for (job.chunks) |chunk| allocator.free(chunk);
        if (job.chunks.len > 0) allocator.free(job.chunks);
        for (job.vectors) |vec| allocator.free(vec);
        if (job.vectors.len > 0) allocator.free(job.vectors);
        if (job.model_name.len > 0) allocator.free(job.model_name);
        if (job.delete_name.len > 0) allocator.free(job.delete_name);
        if (job.summarized_at.len > 0) allocator.free(job.summarized_at);
        if (job.tidy_text.len > 0) allocator.free(job.tidy_text);
        if (job.tidy_result.len > 0) allocator.free(job.tidy_result);
        job.chat_batch.deinit(allocator);
        for (job.chat_models.names) |name| allocator.free(name);
        if (job.chat_models.names.len > 0) allocator.free(job.chat_models.names);
        if (job.model_info) |models| ollama.freePulledModels(allocator, models);
        allocator.destroy(job);
    }
    switch (job.kind) {
        .model_info => {
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            writeModelInfo(&body.writer, job.model_info) catch return;
            job.responder.success(job.request_id, body.written()) catch {};
        },
        .generate_line => {
            if (job.err) |err| {
                var pulled_buf: [256]u8 = undefined;
                const models = currentModels(self);
                const message = switch (err) {
                    error.OllamaNotRunning => "Local AI is not running.",
                    error.ModelNotPulled => ollama.embedNotPulledMessage(&pulled_buf, &models.embed),
                    error.OllamaTimeout => "Local AI did not answer in time.",
                    else => "Embedding failed.",
                };
                respondFail(job.responder, job.request_id, message);
                return;
            }
            if (job.generation != self.store.data_generation) {
                respondFail(job.responder, job.request_id, "Journal data was deleted.");
                return;
            }
            if (job.vectors.len != 1) {
                respondFail(job.responder, job.request_id, "Embedding failed.");
                return;
            }
            const updated = self.store.setLineEmbedding(job.line_id, job.summarized_at, job.vectors[0]) catch {
                respondFail(job.responder, job.request_id, "Could not store the embeddings.");
                return;
            };
            var buffer: [256]u8 = undefined;
            var writer = std.Io.Writer.fixed(&buffer);
            writer.print("{{\"chunks\":1,\"dimensions\":{d},\"model\":", .{job.vectors[0].len}) catch return;
            writeJsonStringToWriter(&writer, job.model_name) catch return;
            writer.print(",\"updated\":{}}}", .{updated}) catch return;
            job.responder.success(job.request_id, writer.buffered()) catch {};
        },
        .status => {
            var buffer: [128]u8 = undefined;
            const body = std.fmt.bufPrint(&buffer, "{{\"running\":{},\"modelPulled\":{}}}", .{ job.status.running, job.status.model_pulled }) catch return;
            job.responder.success(job.request_id, body) catch {};
        },
        .models => {
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            body.writer.writeAll("{\"models\":[") catch return;
            for (job.chat_models.names, 0..) |name, index| {
                if (index > 0) body.writer.writeByte(',') catch return;
                journal.writeJsonStringStreaming(&body.writer, name) catch return;
            }
            body.writer.writeAll("]}") catch return;
            job.responder.success(job.request_id, body.written()) catch {};
        },
        .generate => {
            if (job.err) |err| {
                var pulled_buf: [256]u8 = undefined;
                const message = switch (err) {
                    error.OllamaNotRunning => "Local AI is not running.",
                    error.ModelNotPulled => ollama.embedNotPulledMessage(&pulled_buf, &currentModels(self).embed),
                    error.OllamaTimeout => "Local AI did not answer in time.",
                    else => "Embedding failed.",
                };
                respondFail(job.responder, job.request_id, message);
                return;
            }
            if (job.generation != self.store.data_generation) {
                respondFail(job.responder, job.request_id, "Journal data was deleted.");
                return;
            }
            // A save while the model worked may have removed text these chunks
            // hold. Write none, so the entry stays due and its new text is
            // embedded next.
            const changed = self.store.sourceChangedSince(.entry, job.entry_id, job.summarized_at) catch {
                respondFail(job.responder, job.request_id, "Could not store the embeddings.");
                return;
            };
            if (!changed) {
                self.store.replaceEmbeddings(job.entry_id, job.chunks, job.vectors, job.model_name) catch {
                    respondFail(job.responder, job.request_id, "Could not store the embeddings.");
                    return;
                };
            }
            const dimensions = if (job.vectors.len > 0) job.vectors[0].len else 0;
            var buffer: [256]u8 = undefined;
            var writer = std.Io.Writer.fixed(&buffer);
            writer.writeAll("{\"chunks\":") catch return;
            writer.print("{d}", .{if (changed) 0 else job.chunks.len}) catch return;
            writer.writeAll(",\"dimensions\":") catch return;
            writer.print("{d}", .{dimensions}) catch return;
            writer.writeAll(",\"model\":") catch return;
            writeJsonStringToWriter(&writer, job.model_name) catch return;
            writer.writeAll("}") catch return;
            job.responder.success(job.request_id, writer.buffered()) catch {};
        },
        .generate_summary => {
            if (job.err) |err| {
                var pulled_buf: [256]u8 = undefined;
                const message = switch (err) {
                    error.OllamaNotRunning => "Local AI is not running.",
                    error.ModelNotPulled => ollama.embedNotPulledMessage(&pulled_buf, &currentModels(self).embed),
                    error.OllamaTimeout => "Local AI did not answer in time.",
                    else => "Embedding failed.",
                };
                respondFail(job.responder, job.request_id, message);
                return;
            }
            if (job.generation != self.store.data_generation) {
                respondFail(job.responder, job.request_id, "Journal data was deleted.");
                return;
            }
            if (job.vectors.len != 1) {
                respondFail(job.responder, job.request_id, "Embedding failed.");
                return;
            }
            const updated = self.store.updateSummaryEmbedding(job.entry_id, job.summarized_at, job.vectors[0], job.model_name) catch {
                respondFail(job.responder, job.request_id, "Could not store the embeddings.");
                return;
            };
            var buffer: [256]u8 = undefined;
            var writer = std.Io.Writer.fixed(&buffer);
            writer.print("{{\"chunks\":1,\"dimensions\":{d},\"model\":", .{job.vectors[0].len}) catch return;
            writeJsonStringToWriter(&writer, job.model_name) catch return;
            writer.print(",\"updated\":{}}}", .{updated}) catch return;
            job.responder.success(job.request_id, writer.buffered()) catch {};
        },
        .generate_chat => {
            if (job.err) |err| {
                var pulled_buf: [256]u8 = undefined;
                const message = switch (err) {
                    error.OllamaNotRunning => "Local AI is not running.",
                    error.ModelNotPulled => ollama.embedNotPulledMessage(&pulled_buf, &currentModels(self).embed),
                    error.OllamaTimeout => "Local AI did not answer in time.",
                    else => "Embedding failed.",
                };
                respondFail(job.responder, job.request_id, message);
                return;
            }
            if (job.generation != self.store.data_generation) {
                respondFail(job.responder, job.request_id, "Journal data was deleted.");
                return;
            }
            const written = self.store.addChatMessageEmbeddings(job.chat_id, job.chat_batch, job.vectors, job.model_name) catch {
                respondFail(job.responder, job.request_id, "Could not store the embeddings.");
                return;
            };
            const dimensions = if (job.vectors.len > 0) job.vectors[0].len else 0;
            var buffer: [256]u8 = undefined;
            var writer = std.Io.Writer.fixed(&buffer);
            writer.print("{{\"chunks\":{d},\"dimensions\":{d},\"model\":", .{ if (written) job.chat_batch.messages.len else 0, dimensions }) catch return;
            writeJsonStringToWriter(&writer, job.model_name) catch return;
            writer.print(",\"more\":{}}}", .{!written or !job.chat_batch.last}) catch return;
            job.responder.success(job.request_id, writer.buffered()) catch {};
        },
        .delete => {
            if (job.err) |err| {
                const message = switch (err) {
                    error.OllamaNotRunning => "Local AI is not running.",
                    error.OllamaTimeout => "Local AI did not answer in time.",
                    else => "Could not delete the model.",
                };
                respondFail(job.responder, job.request_id, message);
                return;
            }
            job.responder.success(job.request_id, "{\"ok\":true}") catch {};
        },
        .tidy => {
            // The lock may have engaged while the model worked.
            if (!self.lock.unlocked) {
                respondFail(job.responder, job.request_id, "Sage is locked.");
                return;
            }
            if (job.err) |err| {
                var pulled_buf: [256]u8 = undefined;
                const message = switch (err) {
                    error.OllamaNotRunning => "Local AI is not running.",
                    error.TidyModelNotPulled => ollama.tidyNotPulledMessage(&pulled_buf, &currentModels(self).tidy),
                    error.TidyChangedWords => "Tidy would have changed your words, so Sage left them as they were.",
                    error.OllamaTimeout => "Local AI did not answer in time.",
                    else => "Could not tidy the text.",
                };
                respondFail(job.responder, job.request_id, message);
                return;
            }
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            writeTidyBody(&body.writer, job.tidy_result) catch {
                respondFail(job.responder, job.request_id, "Could not tidy the text.");
                return;
            };
            job.responder.success(job.request_id, body.written()) catch {};
        },
        .setup_status => {
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            writeSetupStatus(&body.writer, .{ .installed = job.setup_installed, .running = job.setup_running }, currentModels(self)) catch return;
            job.responder.success(job.request_id, body.written()) catch {};
        },
        .start => {
            if (job.err) |err| {
                var message_buf: [600]u8 = undefined;
                const message = startFailureMessage(&message_buf, self, err);
                respondFail(job.responder, job.request_id, message);
                return;
            }
            job.responder.success(job.request_id, "{\"ok\":true}") catch {};
        },
    }
}

fn drainDreamJobs(self: *App) void {
    dream.drain(dreamHost(self));
}

fn drainAgentJobs(self: *App) void {
    const jobs = self.agent_queue.takeAll();
    defer if (jobs.len > 0) std.heap.page_allocator.free(jobs);
    for (jobs) |job| completeAgentJob(self, job);
}

fn completeAgentJob(self: *App, job: *agent_server.Job) void {
    const allocator = self.store.allocator;
    const io = self.agent.io;
    switch (job.kind) {
        .search => {
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                agent_server.closeJob(allocator, io, job);
                return;
            }
            if (!build_options.memory_enabled and job.target.needsMemory()) {
                agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                agent_server.closeJob(allocator, io, job);
                return;
            }
            startSearchEmbed(self, job);
        },
        .search_ready => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            if (!build_options.memory_enabled and job.target.needsMemory()) {
                agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                return;
            }
            // A search of entries or chats that could not embed its query
            // still answers, by the words of the query alone, and says so.
            const vector: ?[]const f32 = if (job.err == null and job.vectors.len > 0) job.vectors[0] else null;
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            const found = switch (job.target) {
                .journal => self.store.searchEntries(.{
                    .text = job.query,
                    .vector = vector,
                    .range = job.range,
                    .limit = job.limit,
                }, &body.writer),
                .chats => self.store.searchChats(.{
                    .text = job.query,
                    .vector = vector,
                    .range = job.chat_range,
                    .exclude = job.exclude,
                    .limit = job.limit,
                }, &body.writer),
                // A topic is found by its name when the query could not be
                // embedded, and the answer says so.
                .topics => self.store.searchTopics(job.query, vector, job.limit, &body.writer),
            };
            found catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
        .journal_range => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            const range = job.range orelse {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            self.store.listEntriesInRange(range, job.limit, &body.writer) catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
        .chat_range => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            const range = job.chat_range orelse {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            self.store.listChatsInRange(range, job.exclude, job.limit, &body.writer) catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
        .get_chat => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            self.store.chatWindow(job.chat_id, job.message, &body.writer) catch |err| switch (err) {
                error.NotFound => {
                    agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                    return;
                },
                // The chat is there, and the message number is not one of its
                // messages. Chat tells the model which of the two happened.
                error.MessageNotFound => {
                    agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"message_not_found\"}");
                    return;
                },
                else => {
                    agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                    return;
                },
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
        .get_entry => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            self.store.writeEntryJson(job.entry_id, &body.writer) catch |err| switch (err) {
                error.NotFound => {
                    agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                    return;
                },
                else => {
                    agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                    return;
                },
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
        .memory_about => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            if (!build_options.memory_enabled) {
                agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                return;
            }
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            self.store.writeAboutJson(&body.writer) catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
        .memory_recall => {
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                agent_server.closeJob(allocator, io, job);
                return;
            }
            if (!build_options.memory_enabled) {
                agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                agent_server.closeJob(allocator, io, job);
                return;
            }
            const request = job.recall orelse {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                agent_server.closeJob(allocator, io, job);
                return;
            };
            const needs_sources = self.store.recallNeedsSources(request) catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                agent_server.closeJob(allocator, io, job);
                return;
            };
            if (!needs_sources) {
                finishRecall(self, job, .skipped);
                return;
            }
            // The newest message is embedded like the query of a search of entries.
            // The worker hands the job back as `memory_recall_ready`.
            job.query = allocator.dupe(u8, request.query()) catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                agent_server.closeJob(allocator, io, job);
                return;
            };
            startSearchEmbed(self, job);
        },
        .memory_recall_ready => {
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                agent_server.closeJob(allocator, io, job);
                return;
            }
            if (!build_options.memory_enabled) {
                agent_server.replyJson(io, job.stream, 404, "Not Found", "{\"error\":\"not_found\"}");
                agent_server.closeJob(allocator, io, job);
                return;
            }
            // A query that could not be embedded is not an error. The answer has
            // no sources and says so.
            const sources: journal.RecallSources = if (job.err == null and job.vectors.len > 0)
                .{ .vector = job.vectors[0] }
            else
                .failed;
            finishRecall(self, job, sources);
        },
        .agent_instructions => {
            defer agent_server.closeJob(allocator, io, job);
            if (journalAccessBlocked(self)) {
                agent_server.replyLocked(io, job.stream);
                return;
            }
            var body = std.Io.Writer.Allocating.init(allocator);
            defer body.deinit();
            self.store.writeAgentUserInstructionsJson(&body.writer) catch {
                agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
                return;
            };
            agent_server.replyJson(io, job.stream, 200, "OK", body.written());
        },
    }
}

/// Answer a recall request and close its job. `sources` says whether the newest
/// message needed a search of sources, and how its query went.
fn finishRecall(self: *App, job: *agent_server.Job, sources: journal.RecallSources) void {
    const allocator = self.store.allocator;
    const io = self.agent.io;
    defer agent_server.closeJob(allocator, io, job);
    const request = job.recall orelse {
        agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
        return;
    };
    var body = std.Io.Writer.Allocating.init(allocator);
    defer body.deinit();
    self.store.recall(request, job.range, job.chat_range, sources, &body.writer) catch {
        agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
        return;
    };
    agent_server.replyJson(io, job.stream, 200, "OK", body.written());
}

fn startSearchEmbed(self: *App, job: *agent_server.Job) void {
    const io = self.agent.io;
    const services = self.services orelse {
        agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
        agent_server.closeJob(self.store.allocator, io, job);
        return;
    };
    const thread = std.Thread.spawn(.{}, runSearchEmbed, .{ self.io, self.store.allocator, self.agent_queue, services, job, currentModels(self) }) catch {
        agent_server.replyJson(io, job.stream, 500, "Internal Server Error", "{\"error\":\"internal\"}");
        agent_server.closeJob(self.store.allocator, io, job);
        return;
    };
    thread.detach();
}

/// What an embedding worker hands its job back as: a recall goes on to its own
/// answer, and a search to the search.
fn embeddedKind(kind: agent_server.Job.Kind) agent_server.Job.Kind {
    return if (kind == .memory_recall) .memory_recall_ready else .search_ready;
}

fn runSearchEmbed(
    io: std.Io,
    allocator: std.mem.Allocator,
    queue: *agent_server.Queue,
    services: native_sdk.platform.PlatformServices,
    job: *agent_server.Job,
    models: ollama.ModelPrefixes,
) void {
    var abort: ollama.Abort = .{ .io = io };
    const watchdog = ollama.startWatchdog(&abort, if (job.kind == .memory_recall) recall_embed_timeout_ms else generate_timeout_ms);
    const status = ollama.checkStatus(io, allocator, &abort, models);
    if (!status.running) {
        job.err = error.OllamaNotRunning;
        if (status.model_name.len > 0) allocator.free(status.model_name);
    } else if (!status.model_pulled or status.model_name.len == 0) {
        job.err = error.ModelNotPulled;
        if (status.model_name.len > 0) allocator.free(status.model_name);
    } else {
        job.model_name = status.model_name;
        const chunks = [_][]const u8{job.query};
        // A search for entries, chats, or topics is a query, and the model reads
        // it as one, and so is a recall's newest message. A topic's lines are
        // stored as passages.
        if (ollama.embed(io, allocator, &chunks, job.model_name, .query, &abort)) |vectors| {
            job.vectors = vectors;
        } else |err| {
            job.err = err;
        }
    }
    ollama.finishWatchdog(&abort, watchdog);
    job.kind = embeddedKind(job.kind);
    queue.push(job);
    services.wake() catch {};
}

// --- LocalAuthentication prompts (async bridge commands) ---

// The LocalAuthentication reply block runs on a private Apple queue thread.
// It records the outcome on the job, pushes the job to the lock queue, and
// nudges the loop with `services.wake()` — the same shape as the embeddings
// workers. The job is completed by drainLockJobs on the loop thread, where
// the lock state and bridge responders live. At most one prompt is in
// flight; a second request fails fast instead of stacking system sheets.

/// What the sheet is asking for. The reply only says whether the user
/// succeeded; the purpose says which change a success applies.
const LockPurpose = enum { unlock, clear_touch_id, disable, set_password, disable_encryption, new_recovery_key };

const LockJob = struct {
    responder: native_sdk.bridge.AsyncResponder,
    request_id: []u8,
    purpose: LockPurpose,
    /// The request's payload when the change it asks for waits on the sheet,
    /// like the new password. Zeroed before it is freed.
    payload: ?[]u8 = null,
    // Written by the reply thread, read by the loop thread after the wake.
    success: bool = false,
};

const LockQueue = struct {
    mutex: std.Io.Mutex = .init,
    jobs: std.ArrayList(*LockJob) = .empty,

    fn push(self: *LockQueue, io: std.Io, job: *LockJob) void {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        // On allocation failure the job is dropped and the frontend promise
        // never settles; the process is out of memory either way.
        self.jobs.append(std.heap.page_allocator, job) catch {};
    }

    fn takeAll(self: *LockQueue, io: std.Io) []*LockJob {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const done = std.heap.page_allocator.dupe(*LockJob, self.jobs.items) catch return &.{};
        self.jobs.clearRetainingCapacity();
        return done;
    }
};

/// Answer an async lock command with the name of the error, so the settings
/// error mapping keeps matching them the way it matches the sync handlers.
fn respondLockFail(responder: native_sdk.bridge.AsyncResponder, id: []const u8, err: anyerror) void {
    const message = switch (err) {
        error.Locked => "Sage is locked.",
        error.InvalidRequest => "InvalidRequest",
        error.CurrentPasswordRequired => "CurrentPasswordRequired",
        error.WrongPassword => "WrongPassword",
        error.EncryptionEnabled => "EncryptionEnabled",
        error.LastUnlockMethod => "LastUnlockMethod",
        error.TouchIdUnavailable => "TouchIdUnavailable",
        error.KeychainFailed => "KeychainFailed",
        error.PromptInFlight => "A Touch ID prompt is already showing.",
        else => "Could not update the lock.",
    };
    respondFail(responder, id, message);
}

/// Answer an async command with the name of the error, which is how a failed
/// sync handler reads in the web view, so the settings error mapping matches
/// both the same way.
fn respondErrorName(responder: native_sdk.bridge.AsyncResponder, id: []const u8, err: anyerror) void {
    const message = switch (err) {
        error.PromptInFlight => "A Touch ID prompt is already showing.",
        else => @errorName(err),
    };
    respondFail(responder, id, message);
}

fn handleUnlockTouchId(context: *anyopaque, invocation: native_sdk.bridge.Invocation, responder: native_sdk.bridge.AsyncResponder) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    if (!self.lock.touch_id_enabled) {
        respondFail(responder, invocation.request.id, "Touch ID is not turned on.");
        return;
    }
    if (self.lock.unlocked) {
        responder.success(invocation.request.id, "{\"ok\":true}") catch {};
        return;
    }
    startLockPrompt(self, invocation, responder, .unlock) catch |err| {
        const message = switch (err) {
            error.PromptInFlight => "A Touch ID prompt is already showing.",
            else => "Touch ID is not available on this Mac.",
        };
        respondFail(responder, invocation.request.id, message);
    };
}

fn startLockPrompt(
    self: *App,
    invocation: native_sdk.bridge.Invocation,
    responder: native_sdk.bridge.AsyncResponder,
    purpose: LockPurpose,
) !void {
    return startLockPromptWithPayload(self, invocation, responder, purpose, null);
}

fn startLockPromptWithPayload(
    self: *App,
    invocation: native_sdk.bridge.Invocation,
    responder: native_sdk.bridge.AsyncResponder,
    purpose: LockPurpose,
    payload: ?[]const u8,
) !void {
    if (self.lock_job != null) return error.PromptInFlight;
    if (!touchid.availability().prompt) return error.TouchIdUnavailable;

    // A confirmation prompt evaluates a fresh context: the unlock the owner
    // just finished must not be the proof that turns the lock off. The unlock
    // prompt keeps the shared one, so the Keychain read right after can reuse
    // it instead of asking twice.
    const reason: [:0]const u8 = switch (purpose) {
        .unlock => "Unlock Sage",
        .clear_touch_id => "Turn off Touch ID",
        .disable => "Turn off the lock",
        .set_password => "Set a password for Sage",
        .disable_encryption => "Remove Sage's encryption",
        .new_recovery_key => "Make a Sage recovery key",
    };
    if (purpose != .unlock) touchid.resetContext();

    const allocator = self.store.allocator;
    const job = try allocator.create(LockJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .responder = responder,
        .request_id = try allocator.dupe(u8, invocation.request.id),
        .purpose = purpose,
    };
    errdefer allocator.free(job.request_id);
    if (payload) |copy| job.payload = try allocator.dupe(u8, copy);
    errdefer if (job.payload) |held| {
        @memset(held, 0);
        allocator.free(held);
    };

    // Written before the prompt starts; the reply block cannot run before
    // evaluatePolicy is called, so the LA thread sees this store.
    self.lock_job = job;
    if (!touchid.prompt(reason, self, touchIdComplete)) {
        self.lock_job = null;
        return error.TouchIdUnavailable;
    }
}

/// Runs on LocalAuthentication's reply thread.
fn touchIdComplete(context: *anyopaque, success: bool) void {
    const self: *App = @ptrCast(@alignCast(context));
    const job = self.lock_job orelse return;
    job.success = success;
    self.lock_queue.push(self.io, job);
    if (self.services) |services| services.wake() catch {};
}

fn drainLockJobs(self: *App) void {
    const jobs = self.lock_queue.takeAll(self.io);
    defer if (jobs.len > 0) std.heap.page_allocator.free(jobs);
    for (jobs) |job| {
        const allocator = self.store.allocator;
        defer {
            if (job.payload) |held| {
                @memset(held, 0);
                allocator.free(held);
            }
            allocator.free(job.request_id);
            allocator.destroy(job);
        }
        self.lock_job = null;
        if (!job.success) {
            respondFail(job.responder, job.request_id, "Touch ID did not succeed.");
            continue;
        }
        switch (job.purpose) {
            .unlock => unlockAfterPrompt(self, job),
            .clear_touch_id => clearTouchIdAfterPrompt(self, job),
            .disable => disableAfterPrompt(self, job),
            .set_password => setPasswordAfterPrompt(self, job),
            .disable_encryption => disableEncryptionAfterPrompt(self, job),
            .new_recovery_key => newRecoveryKeyAfterPrompt(self, job),
        }
    }
}

fn unlockAfterPrompt(self: *App, job: *LockJob) void {
    // With encryption on, the Keychain holds the data key. The stronger copy
    // sits behind the same user-presence check, and the just-finished prompt's
    // LAContext is reused so the user is not asked twice.
    if (!self.vault.enabled) {
        self.lock.unlockTouchId();
        clearUnloadOnLock();
        session_lock.resetIdleClock();
        self.syncLockMenu();
        startEveSidecarAfterUnlock(self);
        checkForUpdatesOnceUnlocked(self);
        job.responder.success(job.request_id, "{\"ok\":true}") catch {};
        return;
    }
    var key: [vault_mod.data_key_len]u8 = undefined;
    defer std.crypto.secureZero(u8, &key);
    // A copy that does not open this journal is deleted, so the next unlock
    // with the password or the recovery key stores a good one.
    const judge: keychain.Judge = .{ .context = self, .opens = keychainKeyOpensJournal };
    const location = keychain.readKey(self.keychainService(), touchid.authenticationContext(), judge, &key) orelse {
        respondKeychainKeyMissing(self, job);
        return;
    };
    self.vault.setKey(key);
    // A login-keychain copy moves to the stronger keychain in a build whose
    // provisioning profile allows it. Any failure keeps the login copy.
    if (location == .login) _ = keychain.moveToDataProtection(self.keychainService(), &key, touchid.authenticationContext());
    self.lock.unlockTouchId();
    clearUnloadOnLock();
    session_lock.resetIdleClock();
    self.syncLockMenu();
    startEveSidecarAfterUnlock(self);
    checkForUpdatesOnceUnlocked(self);
    job.responder.success(job.request_id, "{\"ok\":true}") catch {};
}

/// Decide whether a key read from the Keychain opens this journal, before Sage
/// uses it. New rows written with a wrong key could never be read with the
/// right one. A key that opens the key check opens the journal. Otherwise Sage
/// tries the key on a few stored fields of every kind, because the right key
/// does not open a damaged one, and a refused copy is deleted, which may be the
/// last copy of the key:
///
/// - With no key check yet, a key that opens one field opens the journal, and
///   the check is written for it.
/// - A key that fails the check has to open more than half of the fields, or
///   half when no key slot is left to open the journal another way. The check
///   itself can be damaged, or left behind for an earlier key by an older Sage,
///   which knows nothing of it. The check is replaced only when the key opened
///   every field, so a good one is never lost to a key that opens some.
///
/// With no stored field to go on, a key that fails the check is refused, and one
/// is let through when there is no check yet, as before the check existed. But
/// while a request to turn encryption off waits, Sage goes on to decrypt or
/// encrypt every field, so the key has to open that request. An older Sage did
/// not seal its request, so then only the password or the recovery key will do.
fn keychainKeyOpensJournal(context: ?*anyopaque, key: *const [vault_mod.data_key_len]u8) bool {
    const self: *App = @ptrCast(@alignCast(context.?));
    const check = self.vault.checkKey(key);
    if (check == .match) return true;
    var tried: usize = 0;
    var opened: usize = 0;
    for (0..journal.encrypted_kinds.len) |kind| {
        // A kind that cannot be read leaves the decision to the others.
        var samples = self.store.sampleEncryptedFields(kind) catch continue;
        defer samples.deinit();
        for (samples.rows.items) |sample| {
            tried += 1;
            if (self.vault.keyOpensField(key, sample.key, sample.value)) opened += 1;
        }
    }
    if (tried == 0) {
        if (self.vault.disable_pending) return self.vault.keyOpensDisableRequest(key);
        return check == .unknown;
    }
    const has_slot = self.vault.hasPasswordSlot() or self.vault.hasRecoverySlot();
    const opens = if (check == .unknown)
        opened > 0
    else
        opened * 2 > tried or (!has_slot and opened * 2 == tried);
    if (opens and (check == .unknown or opened == tried)) self.vault.writeKeyCheck(key);
    return opens;
}

/// A Touch ID copy should exist only while Touch ID and encryption are both
/// on, so each launch deletes any other. An older Sage, or a build without a
/// provisioning profile, cannot reach a copy in the data protection keychain
/// when Touch ID goes off there. A copy left behind could open the journal
/// again if `lock.touch_id` were turned back on in the file.
fn dropUnusedTouchIdCopy(self: *App) void {
    if (self.lock.touch_id_enabled and self.vault.enabled) return;
    _ = keychain.deleteKey(self.keychainService());
}

/// Delete the session files that eve releases before 1.0 left and no chat
/// points to. Hundreds of chats can take minutes, so a detached worker does it
/// and the window opens at once.
fn startChatSessionSweep(self: *App) void {
    const allocator = std.heap.page_allocator;
    const session_ids = chatSessionsToKeep(self, allocator) orelse return;
    const thread = std.Thread.spawn(.{}, runChatSessionSweep, .{ self.io, allocator, self.data_dir, session_ids }) catch {
        freeSessionIds(allocator, session_ids);
        return;
    };
    thread.detach();
}

fn runChatSessionSweep(io: std.Io, allocator: std.mem.Allocator, data_dir: []const u8, session_ids: []const []const u8) void {
    defer freeSessionIds(allocator, session_ids);
    eve_sidecar.sweepOrphanedSessions(io, data_dir, session_ids);
}

/// The sessions that chats still point to, or null when Sage must keep every
/// session file. The update to eve 1.0 forgot each chat's session id, so the
/// files of a chat that still waits for its conversion look unused. Sage keeps
/// all of them until no chat waits, and a later launch deletes them.
fn chatSessionsToKeep(self: *App, allocator: std.mem.Allocator) ?[]const []const u8 {
    const waiting = self.store.hasUnconvertedChats() catch return null;
    if (waiting) return null;
    return self.store.chatSessionIds(allocator) catch null;
}

fn freeSessionIds(allocator: std.mem.Allocator, session_ids: []const []const u8) void {
    for (session_ids) |id| allocator.free(id);
    if (session_ids.len > 0) allocator.free(session_ids);
}

fn respondKeychainKeyMissing(self: *App, job: *LockJob) void {
    // The password helps only while its slot is there. Then the recovery key is
    // the way back in.
    respondFail(job.responder, job.request_id, if (self.vault.hasPasswordSlot())
        "Could not read the journal key. Use your password."
    else if (self.vault.hasRecoverySlot())
        "Could not read the journal key. Use your recovery key."
    else
        "Could not read the journal key. Restore your journal from a backup.");
}

fn clearTouchIdAfterPrompt(self: *App, job: *LockJob) void {
    // The lock can move while the sheet is up — a password may have been set
    // or removed — so the rules are checked again here.
    self.lock.clearTouchId(self.vault.enabled) catch |err| {
        respondLockFail(job.responder, job.request_id, err);
        return;
    };
    _ = keychain.deleteKey(self.keychainService());
    self.syncLockMenu();
    job.responder.success(job.request_id, "{\"ok\":true}") catch {};
}

fn disableAfterPrompt(self: *App, job: *LockJob) void {
    self.lock.completeDisable(self.vault.enabled) catch |err| {
        respondLockFail(job.responder, job.request_id, err);
        return;
    };
    self.syncLockMenu();
    job.responder.success(job.request_id, "{\"ok\":true}") catch {};
}

fn handleWindowDrag(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = context;
    _ = invocation;
    return window_chrome.drag(output);
}

fn handleAlignTitlebar(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    _ = context;
    return window_chrome.alignTitlebar(invocation.request.payload, output);
}

/// Write a JSON-escaped string value to a fixed writer.
fn writeJsonStringToWriter(writer: *std.Io.Writer, value: []const u8) !void {
    var scratch: [256]u8 = undefined;
    const quoted = native_sdk.bridge.writeJsonStringValue(&scratch, value);
    if (quoted.len == 0) return error.TooLarge;
    try writer.writeAll(quoted);
}

/// `SAGE_DATA_DIR` sends the journal and the discovery file to a throwaway
/// directory. The Unix socket name is hashed from that path. Empty values
/// fall back to the platform app data dir.
fn resolveAppDataDir(
    environ_map: *std.process.Environ.Map,
    app_id: [:0]const u8,
    buffer: []u8,
) ![]const u8 {
    if (environ_map.get("SAGE_DATA_DIR")) |override| {
        if (override.len > 0) return override;
    }
    return native_sdk.app_dirs.resolveOne(
        .{ .name = app_id },
        native_sdk.app_dirs.currentPlatform(),
        native_sdk.debug.envFromMap(environ_map),
        .data,
        buffer,
    );
}

const keychain_service_hash_bytes = 8;

/// A journal in `SAGE_DATA_DIR` keeps its Touch ID key under a Keychain
/// service of its own: the app id, `.data-`, and a hash of the folder. So a
/// throwaway journal (`make eval`, `make screenshots`) never reads, replaces,
/// or deletes the key your own journal keeps under the app id. Returns null
/// when `SAGE_DATA_DIR` is unset or empty.
fn dataDirKeychainService(
    allocator: std.mem.Allocator,
    environ_map: *std.process.Environ.Map,
    app_id: []const u8,
) !?[:0]u8 {
    const data_dir = environ_map.get("SAGE_DATA_DIR") orelse return null;
    if (data_dir.len == 0) return null;
    var digest: [std.crypto.hash.sha2.Sha256.digest_length]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(data_dir, &digest, .{});
    const infix = ".data-";
    const service = try allocator.allocSentinel(u8, app_id.len + infix.len + keychain_service_hash_bytes * 2, 0);
    @memcpy(service[0..app_id.len], app_id);
    @memcpy(service[app_id.len..][0..infix.len], infix);
    const hex = service[app_id.len + infix.len ..];
    const digits = "0123456789abcdef";
    for (digest[0..keychain_service_hash_bytes], 0..) |byte, index| {
        hex[index * 2] = digits[byte >> 4];
        hex[index * 2 + 1] = digits[byte & 0x0f];
    }
    return service;
}

test "a journal in SAGE_DATA_DIR keeps its Keychain item apart" {
    const allocator = std.testing.allocator;
    var env = std.process.Environ.Map.init(allocator);
    defer env.deinit();
    try std.testing.expect(try dataDirKeychainService(allocator, &env, "com.wasimxyz.sage") == null);
    try env.put("SAGE_DATA_DIR", "");
    try std.testing.expect(try dataDirKeychainService(allocator, &env, "com.wasimxyz.sage") == null);

    try env.put("SAGE_DATA_DIR", "/tmp/sage-a/data");
    const first = (try dataDirKeychainService(allocator, &env, "com.wasimxyz.sage")).?;
    defer allocator.free(first);
    try std.testing.expect(std.mem.startsWith(u8, first, "com.wasimxyz.sage.data-"));
    try std.testing.expectEqual("com.wasimxyz.sage.data-".len + keychain_service_hash_bytes * 2, first.len);
    for (first["com.wasimxyz.sage.data-".len..]) |char| {
        try std.testing.expect(std.ascii.isDigit(char) or (char >= 'a' and char <= 'f'));
    }
    const again = (try dataDirKeychainService(allocator, &env, "com.wasimxyz.sage")).?;
    defer allocator.free(again);
    try std.testing.expectEqualStrings(first, again);

    try env.put("SAGE_DATA_DIR", "/tmp/sage-b/data");
    const other = (try dataDirKeychainService(allocator, &env, "com.wasimxyz.sage")).?;
    defer allocator.free(other);
    try std.testing.expect(!std.mem.eql(u8, first, other));
}

/// The app id picks the journal folder, the Keychain item, the logs, and the
/// window state. A dev launch wins, so `make dev` keeps its own folder even
/// from a build made with `-Dlocal=true`. Sage Local has an id of its own, so
/// it never opens the journal of the Sage you installed.
fn appId(dev_mode: bool, local: bool) [:0]const u8 {
    if (dev_mode) return "com.wasimxyz.sage-dev";
    if (local) return "com.wasimxyz.sage-local";
    return "com.wasimxyz.sage";
}

/// The name the menu bar, About, Hide, and Quit show. The window title stays
/// "Sage".
fn displayName(local: bool) []const u8 {
    return if (local) "Sage Local" else "Sage";
}

test "appId gives each build its own journal folder and Keychain service" {
    try std.testing.expectEqualStrings("com.wasimxyz.sage", appId(false, false));
    try std.testing.expectEqualStrings("com.wasimxyz.sage-local", appId(false, true));
    try std.testing.expectEqualStrings("com.wasimxyz.sage-dev", appId(true, false));
    try std.testing.expectEqualStrings("com.wasimxyz.sage-dev", appId(true, true));
}

test "displayName says Sage Local only for Sage Local" {
    try std.testing.expectEqualStrings("Sage", displayName(false));
    try std.testing.expectEqualStrings("Sage Local", displayName(true));
}

pub fn main(init: std.process.Init) !void {
    // Set before any thread starts. The mode follows where the executable sits,
    // as it does for Chat and Node: a bundled app runs its own Ollama on 11435
    // (11437 in Sage Local), and a development build runs the one that
    // `SAGE_OLLAMA_PATH` names on 11436.
    const ollama_bundled = ollama_server.runsFromBundle(init.io);
    const launch_mode = try launch.mode(development_build, ollama_bundled, init.environ_map);
    const dev_mode = launch_mode.dev;
    ollama.port = ollama.portForMode(ollama_bundled, build_options.local);
    // An eval run with a cloud model points Sage at the runner's stand-in.
    // Only a build compiled with -Dautomation=true reads
    // SAGE_EVAL_OLLAMA_PORT, as with SAGE_EVAL_DREAM_PROMPTS below.
    if (ollama.evalPort(build_options.automation, init.environ_map)) |eval_port| {
        ollama.port = eval_port;
        ollama.listener = .eval_runner;
    }
    // Also set before any thread starts. Only a build compiled with
    // -Dautomation=true reads SAGE_EVAL_DREAM_PROMPTS, the same flag that adds
    // `zero://inline`. In every other build `resolveDreamPrompts` compiles to
    // the built-in prompts, so a packaged Sage never looks at the variable.
    ollama.dream_prompts = ollama.resolveDreamPrompts(
        build_options.automation,
        init.io,
        std.heap.page_allocator,
        init.environ_map,
    );
    const app_id = appId(dev_mode, build_options.local);

    var data_dir_buffer: [512]u8 = undefined;
    const app_data_dir = resolveAppDataDir(init.environ_map, app_id, &data_dir_buffer) catch
        return error.SqliteDataDirUnavailable;
    try std.Io.Dir.cwd().createDirPath(init.io, app_data_dir);
    const data_dir = try std.heap.page_allocator.dupe(u8, app_data_dir);
    const keychain_service = try dataDirKeychainService(std.heap.page_allocator, init.environ_map, app_id);

    const open_result = try native_sdk.RelationalStore.openMigrated(
        std.heap.page_allocator,
        app_data_dir,
        &journal.migrations,
    );
    const db = switch (open_result.outcome) {
        .ok => open_result.database.?,
        .migrate_failed => return error.SqliteMigrationFailed,
        .version_unknown => return error.SqliteVersionUnknown,
    };

    // Process-lifetime by design: a detached worker may push a finished job
    // while the process is exiting, after main's stack frame is gone.
    const embed_queue = try std.heap.page_allocator.create(EmbedQueue);
    embed_queue.* = .{};
    const dream_queue = try std.heap.page_allocator.create(dream.Queue);
    dream_queue.* = .{};
    const lock_queue = try std.heap.page_allocator.create(LockQueue);
    lock_queue.* = .{};
    const agent_queue = try std.heap.page_allocator.create(agent_server.Queue);
    agent_queue.* = .{};
    const session_end_queue = try std.heap.page_allocator.create(SessionEndQueue);
    session_end_queue.* = .{};

    var app = App{
        .env_map = init.environ_map,
        .launch_mode = launch_mode,
        .io = init.io,
        .app_id = app_id,
        .keychain_service = keychain_service,
        .store = journal.Store.init(std.heap.page_allocator, db),
        .lock = undefined,
        .vault = undefined,
        .onboarding = undefined,
        .lock_queue = lock_queue,
        .embed_queue = embed_queue,
        .dream_queue = dream_queue,
        .agent_queue = agent_queue,
        .session_end_queue = session_end_queue,
        .data_dir = data_dir,
        .models = ollama.ModelPrefixes.fromEnv(init.environ_map),
        .pull_abort = .{ .io = init.io },
        .chat_relay = .{ .io = init.io },
        .update_check_pending = runner.checksForUpdatesAtLaunch(),
    };
    // Local AI calls go only to the Ollama this app starts.
    if (ollama.listener == .none) ollama.listener = .{ .child = &app.ollama_server };
    // The vault and the lock read their rows from the same database; both
    // borrow the store's connection, so the app must not move after this
    // point.
    app.vault = try vault_mod.Vault.init(std.heap.page_allocator, init.io, &app.store.db);
    app.store.vault = &app.vault;
    app.lock = try lock_mod.Lock.init(std.heap.page_allocator, init.io, &app.store.db);
    app.onboarding = try onboarding_mod.Onboarding.init(std.heap.page_allocator, init.io, &app.store.db);
    try loadModelSettings(&app);
    loadJournalId(&app);
    try app.store.setSecureDelete(true);
    try keepEncryptionOn(&app);
    syncPendingFlags(&app);
    dropUnusedTouchIdCopy(&app);
    try markRewriteForPlaintext(&app);
    // A conversion the last run stopped partway left its rows here. The chat
    // still has its saved events, and Chat converts it again.
    app.store.clearStagedConversions() catch |err| {
        std.log.err("clearing staged chat conversions failed: {s}", .{@errorName(err)});
    };
    startChatSessionSweep(&app);
    defer app.onboarding.deinit();
    defer app.lock.deinit();
    defer app.vault.deinit();
    defer app.store.deinit();
    // Stop the accept thread before the store goes away so a late request
    // cannot touch a closed database.
    defer agent_server.stop(&app.agent);
    defer app.eve.stop();
    defer app.chat_relay.stop();
    defer app.ollama_server.stop(init.io);

    var builtin_bridge_commands = [_]native_sdk.BridgeCommandPolicy{
        .{ .name = "native-sdk.dialog.openFile", .origins = bridgeOrigins(dev_mode) },
    };
    try runner.runWithOptions(app.app(), .{
        .app_name = "Sage",
        .display_name = displayName(build_options.local),
        .window_title = if (dev_mode) "Sage (dev)" else "Sage",
        .bundle_id = app_id,
        .data_dir = data_dir,
        // An eval run starts Sage with no window on screen and no Dock icon.
        // Only a build compiled with -Dautomation=true reads
        // SAGE_EVAL_HIDE_WINDOW, as with SAGE_EVAL_OLLAMA_PORT above.
        .hidden = window_chrome.evalHidesWindow(build_options.automation, init.environ_map),
        .icon_path = "assets/AppIcon.icns",
        .bridge = app.bridge(dev_mode),
        .builtin_bridge = .{
            .enabled = true,
            .commands = &builtin_bridge_commands,
        },
        // The journal above is the only app.db this process opens, and it
        // already honors SAGE_DATA_DIR. Handing the runner that same database
        // keeps it from opening a second one under the platform data dir.
        .relational_store = app.store.db.binding(),
        .security = .{
            .navigation = .{
                .allowed_origins = navigationOrigins(dev_mode),
                .external_links = .{
                    .action = .open_system_browser,
                    .allowed_urls = &external_link_urls,
                },
            },
        },
    }, init);
}

test {
    _ = journal;
    _ = keychain;
    _ = launch;
    _ = lock_mod;
    _ = onboarding_mod;
    _ = model_settings;
    _ = menu;
    _ = update_sheet;
    _ = session_lock;
    _ = quit_save;
    _ = touchid;
    _ = vault_mod;
    _ = window_chrome;
    _ = import_mod;
    _ = export_mod;
    _ = @import("ollama.zig");
    _ = @import("agent_server.zig");
    _ = @import("eve_sidecar.zig");
    _ = @import("chat_relay.zig");
    _ = @import("dream.zig");
    _ = @import("search.zig");
    _ = @import("topics.zig");
    _ = @import("recall.zig");
    _ = dictation_mod;
    _ = display_awake;
    _ = microphone;
    _ = speech_apple;
}

// --- async bridge tests ---
//
// These drive the real worker-queue-drain path with a fake platform wake and
// a capturing responder. Ollama may or may not be running where tests run;
// both outcomes must produce a well-formed bridge response.

const WakeProbe = struct {
    wakes: std.atomic.Value(u32) = .init(0),

    fn wake(context: ?*anyopaque) anyerror!void {
        const self: *WakeProbe = @ptrCast(@alignCast(context.?));
        _ = self.wakes.fetchAdd(1, .monotonic);
    }
};

const ResponseCapture = struct {
    done: std.atomic.Value(bool) = .init(false),
    buffer: [2048]u8 = undefined,
    len: usize = 0,

    fn respond(context: *anyopaque, source: native_sdk.bridge.Source, response: []const u8) anyerror!void {
        _ = source;
        const self: *ResponseCapture = @ptrCast(@alignCast(context));
        if (response.len <= self.buffer.len) {
            @memcpy(self.buffer[0..response.len], response);
            self.len = response.len;
        }
        self.done.store(true, .release);
    }

    fn body(self: *const ResponseCapture) []const u8 {
        return self.buffer[0..self.len];
    }
};

fn expectOkResponse(response: []const u8) !void {
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":true,\"result\":{\"ok\":true}") != null);
}

/// A bridge failure carries the error's name as its message.
fn expectFailedResponse(response: []const u8, name: []const u8) !void {
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    var needle_buf: [96]u8 = undefined;
    const needle = try std.fmt.bufPrint(&needle_buf, "\"message\":\"{s}\"", .{name});
    try std.testing.expect(std.mem.indexOf(u8, response, needle) != null);
}

/// The app id the test rig runs as, which also names the Keychain item that
/// holds its Touch ID key. The app tests run in several processes at once
/// (see src/test_runner.zig), so each shard gets its own id and two tests
/// never share one Keychain item.
fn testRigAppId() [:0]const u8 {
    const base = "com.wasimxyz.sage-test";
    const shard = std.testing.environ.getPosix("SAGE_TEST_SHARD") orelse return base;
    // The test runner has already checked that the value is i/n.
    const slash = std.mem.indexOfScalar(u8, shard, '/') orelse return base;
    const Static = struct {
        var buf: [base.len + 12]u8 = undefined;
    };
    return std.fmt.bufPrintZ(&Static.buf, base ++ "-{s}", .{shard[0..slash]}) catch base;
}

const EmbedTestRig = struct {
    app: App,
    /// `App.env_map` points here: handlers read PATH from it.
    env: std.process.Environ.Map,
    queue: EmbedQueue = .{},
    dream_queue: dream.Queue = .{},
    lock_queue: LockQueue = .{},
    agent_queue: agent_server.Queue = .{},
    session_end_queue: SessionEndQueue = .{},
    capture: ResponseCapture = .{},
    // Heap-allocated: a detached worker's final wake may land after the test
    // frame has unwound.
    probe: *WakeProbe,

    /// Initializes in place: `app.embed_queue` points at `self.queue` and
    /// `app.lock` borrows the store's database, so the rig must not move
    /// after init.
    fn init(self: *EmbedTestRig) !void {
        try self.initWith(true);
    }

    /// A new install: migrated and empty, with no entries in it.
    fn initEmpty(self: *EmbedTestRig) !void {
        try self.initWith(false);
    }

    fn initWith(self: *EmbedTestRig, fixture_entries: bool) !void {
        const open_result = try native_sdk.RelationalStore.openMemoryMigrated(std.testing.allocator, &journal.migrations);
        var db = switch (open_result.outcome) {
            .ok => open_result.database.?,
            else => return error.SqliteMigrationFailed,
        };
        // Many tests were written against the three entries a new journal once
        // had, so they get them back as fixtures.
        if (fixture_entries) try journal.insertFixtureEntries(&db);
        const probe = try std.heap.page_allocator.create(WakeProbe);
        probe.* = .{};
        self.* = .{
            .app = .{
                .env_map = undefined,
                .io = std.testing.io,
                .app_id = testRigAppId(),
                .store = journal.Store.init(std.testing.allocator, db),
                .lock = undefined,
                .vault = undefined,
                .onboarding = undefined,
                .lock_queue = undefined,
                .embed_queue = undefined,
                .dream_queue = undefined,
                .agent_queue = undefined,
                .session_end_queue = undefined,
                .memory_mode_ready = true,
                .file_vault = .unknown,
                // Never read again: a test must not run `fdesetup`.
                .file_vault_read_ms = std.math.maxInt(i64),
                .handlers = undefined,
                .async_handlers = undefined,
            },
            .env = std.process.Environ.Map.init(std.testing.allocator),
            .probe = probe,
        };
        self.app.env_map = &self.env;
        self.app.embed_queue = &self.queue;
        self.app.dream_queue = &self.dream_queue;
        self.app.lock_queue = &self.lock_queue;
        self.app.agent_queue = &self.agent_queue;
        self.app.session_end_queue = &self.session_end_queue;
        self.app.vault = try vault_mod.Vault.init(std.testing.allocator, std.testing.io, &self.app.store.db);
        self.app.store.vault = &self.app.vault;
        self.app.lock = try lock_mod.Lock.init(std.testing.allocator, std.testing.io, &self.app.store.db);
        self.app.onboarding = try onboarding_mod.Onboarding.init(std.testing.allocator, std.testing.io, &self.app.store.db);
        try loadModelSettings(&self.app);
        loadJournalId(&self.app);
        self.app.services = .{ .context = probe, .wake_fn = WakeProbe.wake };
        self.app.pull_abort = .{ .io = std.testing.io };
        self.app.chat_relay = .{ .io = std.testing.io };
        try keepEncryptionOn(&self.app);
        syncPendingFlags(&self.app);
        dropUnusedTouchIdCopy(&self.app);
    }

    /// Simulate a fresh process: reload lock and vault rows, copy the pending
    /// flags, drop a Touch ID copy the settings rule out, forget the
    /// in-memory recovery candidate, and leave the lock in whatever state
    /// `Lock.init` chose. A new `Lock` starts with no recovered session, the
    /// way a new process does.
    fn relaunch(self: *EmbedTestRig) !void {
        wipeRecoveryCandidate(&self.app);
        self.app.lock.deinit();
        self.app.lock = try lock_mod.Lock.init(std.testing.allocator, std.testing.io, &self.app.store.db);
        self.app.vault.deinit();
        self.app.vault = try vault_mod.Vault.init(std.testing.allocator, std.testing.io, &self.app.store.db);
        self.app.store.vault = &self.app.vault;
        self.app.onboarding.deinit();
        self.app.onboarding = try onboarding_mod.Onboarding.init(std.testing.allocator, std.testing.io, &self.app.store.db);
        try loadModelSettings(&self.app);
        loadJournalId(&self.app);
        try keepEncryptionOn(&self.app);
        syncPendingFlags(&self.app);
        dropUnusedTouchIdCopy(&self.app);
    }

    fn deinit(self: *EmbedTestRig) void {
        self.app.chat_relay.stop();
        dream.abort(dreamHost(&self.app), "test ended.");
        self.queue.jobs.deinit(std.heap.page_allocator);
        self.dream_queue.jobs.deinit(std.heap.page_allocator);
        self.lock_queue.jobs.deinit(std.heap.page_allocator);
        self.agent_queue.jobs.deinit(std.heap.page_allocator);
        self.app.onboarding.deinit();
        self.app.lock.deinit();
        self.app.vault.deinit();
        self.app.store.deinit();
        self.env.deinit();
    }

    fn responder(self: *EmbedTestRig) native_sdk.bridge.AsyncResponder {
        return .{ .context = &self.capture, .source = .{}, .respond_fn = ResponseCapture.respond };
    }

    /// Call an async handler that answers inside the call, the way the lock
    /// commands do when a password is the proof and no system sheet shows.
    /// Returns the response envelope.
    fn callNow(self: *EmbedTestRig, handler: anytype, invocation: native_sdk.bridge.Invocation) ![]const u8 {
        self.capture.done.store(false, .release);
        self.capture.len = 0;
        try handler(@ptrCast(&self.app), invocation, self.responder());
        try std.testing.expect(self.capture.done.load(.acquire));
        return self.capture.body();
    }

    /// Simulate the event loop: drain the queue until the responder fires.
    fn pump(self: *EmbedTestRig) !void {
        try self.pumpUntil(130_000);
    }

    fn pumpUntil(self: *EmbedTestRig, timeout_ms: i64) !void {
        var waited_ms: i64 = 0;
        while (!self.capture.done.load(.acquire) and waited_ms < timeout_ms) {
            std.Io.sleep(std.testing.io, .fromMilliseconds(10), .awake) catch {};
            drainEmbedJobs(&self.app);
            drainDreamJobs(&self.app);
            waited_ms += 10;
        }
        try std.testing.expect(self.capture.done.load(.acquire));
    }
};

test "embeddings.status answers through the worker queue" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "embeddings.status", .payload = "{}" },
        .source = .{},
    };
    try handleEmbeddingsStatus(@ptrCast(&rig.app), invocation, rig.responder());
    try rig.pump();

    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"id\":\"t-status\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "\"running\":") != null);
    try std.testing.expect(rig.probe.wakes.load(.acquire) >= 1);
}

test "system.hardware reports chip and memory" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-hw", .command = "system.hardware", .payload = "{}" },
        .source = .{},
    };
    var output: [512]u8 = undefined;
    const json = try handleSystemHardware(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"chipName\":") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"ramGb\":") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"cpuCores\":") != null);
}

test "ollama.setupStatus answers through the worker queue" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-setup", .command = "ollama.setupStatus", .payload = "{}" },
        .source = .{},
    };
    try handleOllamaSetupStatus(@ptrCast(&rig.app), invocation, rig.responder());
    try rig.pump();

    // The local AI server may or may not be running where the tests run, so only the
    // shape is checked: all four keys, with the default model names.
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"id\":\"t-setup\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "\"installed\":") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "\"running\":") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "\"embedModel\":\"nomic-embed-text\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "\"summaryModel\":\"qwen3.5:9b\"") != null);
    try std.testing.expect(rig.probe.wakes.load(.acquire) >= 1);
}

test "ollama.setupStatus names the models from the environment" {
    var buffer: [256]u8 = undefined;
    var writer = std.Io.Writer.fixed(&buffer);
    try writeSetupStatus(&writer, .{ .installed = true, .running = false }, .{
        .embed = ollama.ModelName.init("custom-embed", .prefix, .env),
        .summary = ollama.ModelName.init("qwen3:4b", .prefix, .env),
    });
    try std.testing.expectEqualStrings(
        "{\"installed\":true,\"running\":false,\"embedModel\":\"custom-embed\",\"summaryModel\":\"qwen3:4b\"}",
        writer.buffered(),
    );
}

test "ollama.start failures name the reason in plain words" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var buf: [600]u8 = undefined;
    try std.testing.expectEqualStrings(
        "Sage's local AI files are missing. Reinstall Sage.",
        startFailureMessage(&buf, &rig.app, error.OllamaMissing),
    );
    var busy_buf: [64]u8 = undefined;
    const busy = try std.fmt.bufPrint(&busy_buf, "Port {d} is in use by another app.", .{ollama.port});
    try std.testing.expectEqualStrings(busy, startFailureMessage(&buf, &rig.app, error.OllamaPortBusy));
    try std.testing.expectEqualStrings(
        "Local AI did not start in time.",
        startFailureMessage(&buf, &rig.app, error.OllamaStartTimeout),
    );
    try std.testing.expectEqualStrings(
        "Could not start local AI.",
        startFailureMessage(&buf, &rig.app, error.OllamaSpawnFailed),
    );
}

test "withLogLine adds the server's last line only when there is one" {
    var buf: [200]u8 = undefined;
    try std.testing.expectEqualStrings(
        "Local AI did not start in time. boom: bad",
        withLogLine(&buf, "Local AI did not start in time.", .{}, "boom: bad"),
    );
    try std.testing.expectEqualStrings(
        "Local AI did not start in time.",
        withLogLine(&buf, "Local AI did not start in time.", .{}, ""),
    );
}

test "ollama.setupStatus refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-setup-locked", .command = "ollama.setupStatus", .payload = "{}" },
        .source = .{},
    };
    const response = try rig.callNow(handleOllamaSetupStatus, invocation);
    try expectFailedResponse(response, "Sage is locked.");
}

test "onboarding commands refuse while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.initEmpty();
    defer rig.deinit();
    rig.app.lock.unlocked = false;

    var output: [1024]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);
    const status = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-status", .command = "onboarding.status", .payload = "{}" },
        .source = .{},
    };
    const save = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-save", .command = "onboarding.save", .payload = "{\"state\":\"active\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleOnboardingStatus(context, status, &output));
    try std.testing.expectError(error.Locked, handleOnboardingSave(context, save, &output));
    try std.testing.expectError(error.Locked, handleOnboardingReminderShown(context, status, &output));
    try std.testing.expectError(error.Locked, handleOnboardingRemindersOff(context, status, &output));
    // Nothing was written behind the refusal.
    try std.testing.expect(rig.app.onboarding.state == null);
}

test "onboarding.status leaves a new user for setup" {
    var rig: EmbedTestRig = undefined;
    try rig.initEmpty();
    defer rig.deinit();

    var output: [1024]u8 = undefined;
    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-new", .command = "onboarding.status", .payload = "{}" },
        .source = .{},
    };
    const json = try handleOnboardingStatus(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"state\":null") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"step\":\"welcome\"") != null);
}

test "onboarding.status settles an existing user with entries to done" {
    var rig: EmbedTestRig = undefined;
    try rig.initEmpty();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.store.save(
        "{\"id\":null,\"title\":\"Before setup\",\"date\":\"2026-09-13\",\"wordCount\":2,\"format\":\"plain\",\"offset\":0,\"chunk\":\"Old entry.\",\"done\":true}",
        &output,
    );
    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-entries", .command = "onboarding.status", .payload = "{}" },
        .source = .{},
    };
    const json = try handleOnboardingStatus(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"state\":\"done\"") != null);
    // Settling is not running setup, so this launch may still show a reminder.
    try std.testing.expect(std.mem.indexOf(u8, json, "\"ranSetupThisLaunch\":false") != null);

    // The decision is stored, so the next launch does not decide again.
    try rig.relaunch();
    try std.testing.expectEqual(onboarding_mod.State.done, rig.app.onboarding.state.?);
}

test "onboarding.status settles an existing user with only chats to done" {
    var rig: EmbedTestRig = undefined;
    try rig.initEmpty();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.store.chatSave(
        "{\"id\":null,\"title\":\"A chat\",\"eveSessionId\":\"sess-1\",\"streamIndex\":1,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":16384,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[{\\\"type\\\":\\\"x\\\"}]\",\"done\":true}",
        &output,
    );
    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-chats", .command = "onboarding.status", .payload = "{}" },
        .source = .{},
    };
    const json = try handleOnboardingStatus(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"state\":\"done\"") != null);
}

test "setup progress and reminder rows survive a relaunch" {
    var rig: EmbedTestRig = undefined;
    try rig.initEmpty();
    defer rig.deinit();

    var output: [1024]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);
    const save = native_sdk.bridge.Invocation{
        .request = .{
            .id = "t-ob-progress",
            .command = "onboarding.save",
            .payload = "{\"state\":\"active\",\"step\":\"local_ai\",\"downloads\":[\"qwen3.5:9b\"]}",
        },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleOnboardingSave(context, save, &output));

    try rig.relaunch();
    const status = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-after", .command = "onboarding.status", .payload = "{}" },
        .source = .{},
    };
    const resumed = try handleOnboardingStatus(context, status, &output);
    try std.testing.expect(std.mem.indexOf(u8, resumed, "\"state\":\"active\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, resumed, "\"step\":\"local_ai\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, resumed, "\"downloads\":[\"qwen3.5:9b\"]") != null);
    // A new process has not run setup and has shown no reminder yet.
    try std.testing.expect(std.mem.indexOf(u8, resumed, "\"ranSetupThisLaunch\":false") != null);

    const done = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-done", .command = "onboarding.save", .payload = "{\"state\":\"skipped\"}" },
        .source = .{},
    };
    _ = try handleOnboardingSave(context, done, &output);
    const reminder = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-reminder", .command = "onboarding.reminderShown", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleOnboardingReminderShown(context, reminder, &output));
    try std.testing.expectError(error.ReminderAlreadyShown, handleOnboardingReminderShown(context, reminder, &output));

    try rig.relaunch();
    const after = try handleOnboardingStatus(context, status, &output);
    try std.testing.expect(std.mem.indexOf(u8, after, "\"state\":\"skipped\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, after, "\"remindersShown\":1") != null);
    try std.testing.expect(std.mem.indexOf(u8, after, "\"reminderShownThisLaunch\":false") != null);

    const off = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-ob-off", .command = "onboarding.remindersOff", .payload = "{}" },
        .source = .{},
    };
    _ = try handleOnboardingRemindersOff(context, off, &output);
    try rig.relaunch();
    try std.testing.expect(rig.app.onboarding.reminders_off);
}

test "ollama.pulls is idle with no pull" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pulls", .command = "ollama.pulls", .payload = "{}" },
        .source = .{},
    };
    var output: [256]u8 = undefined;
    const json = try handleOllamaPulls(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expectEqualStrings("{\"pull\":null}", json);
}

test "ollama.pulls serializes an active pull" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try std.testing.expect(rig.app.pull_state.begin(std.testing.io, "qwen3:0.6b"));

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pulls-active", .command = "ollama.pulls", .payload = "{}" },
        .source = .{},
    };
    var output: [512]u8 = undefined;
    const json = try handleOllamaPulls(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"model\":\"qwen3:0.6b\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"active\":true") != null);
}

test "ollama.pull refuses a second download" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try std.testing.expect(rig.app.pull_state.begin(std.testing.io, "qwen3:0.6b"));

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pull-busy", .command = "ollama.pull", .payload = "{\"name\":\"qwen3:8b\"}" },
        .source = .{},
    };
    var output: [128]u8 = undefined;
    try std.testing.expectError(
        error.DownloadInProgress,
        handleOllamaPull(@ptrCast(&rig.app), invocation, &output),
    );
}

test "ollama.delete refuses a missing name" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-del-missing", .command = "ollama.delete", .payload = "{}" },
        .source = .{},
    };
    try handleOllamaDelete(@ptrCast(&rig.app), invocation, rig.responder());
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Missing model name.") != null);
}

test "ollama.delete refuses a model that is pulling" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try std.testing.expect(rig.app.pull_state.begin(std.testing.io, "qwen3:8b"));

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-del-busy", .command = "ollama.delete", .payload = "{\"name\":\"qwen3:8b\"}" },
        .source = .{},
    };
    try handleOllamaDelete(@ptrCast(&rig.app), invocation, rig.responder());
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "A download of this model is in progress.") != null);
}

test "embeddings.generate completes through the worker queue" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-gen", .command = "embeddings.generate", .payload = "{\"id\":1}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), invocation, rig.responder());
    try rig.pump();

    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"id\":\"t-gen\"") != null);
    if (std.mem.indexOf(u8, response, "\"ok\":true") != null) {
        // Ollama is running: one short entry embeds as a single chunk.
        try std.testing.expect(std.mem.indexOf(u8, response, "\"chunks\":1") != null);
        try std.testing.expect(std.mem.indexOf(u8, response, "\"dimensions\":") != null);
    } else {
        // No Ollama here: the failure must still be a well-formed response.
        try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    }
    try std.testing.expect(rig.probe.wakes.load(.acquire) >= 1);
}

test "embeddings.generate reports a missing entry" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-missing", .command = "embeddings.generate", .payload = "{\"id\":999}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), invocation, rig.responder());

    // The load fails on the calling thread — no worker, no wake.
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Entry not found.") != null);
}

test "dream.status reports idle" {
    var rig: EmbedTestRig = undefined;
    try rig.initEmpty();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dream-status", .command = "dream.status", .payload = "{}" },
        .source = .{},
    };
    var output: [160]u8 = undefined;
    const json = try handleDreamStatus(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expectEqualStrings(
        "{\"running\":false,\"done\":0,\"total\":0,\"lastDreamedAt\":null,\"pending\":0}",
        json,
    );
}

test "dream.status counts pending Dream work" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dream-pending", .command = "dream.status", .payload = "{}" },
        .source = .{},
    };
    var output: [192]u8 = undefined;
    const json = try handleDreamStatus(@ptrCast(&rig.app), invocation, &output);
    // Fixture entries have never been dreamed, so Dream has work to do.
    try std.testing.expect(std.mem.indexOf(u8, json, "\"pending\":0") == null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"pending\":") != null);
}

// The page asks before it restores the deletes an earlier launch left waiting,
// and it runs only those made in this journal.
test "lock.status names the open journal, locked or not" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const status = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "lock.status", .payload = "{}" },
        .source = .{},
    };
    var output: [8192]u8 = undefined;
    const id = rig.app.journal_id orelse return error.TestUnexpectedResult;
    const expected = "\"journalId\":\"" ++ id ++ "\"";
    try std.testing.expect(std.mem.indexOf(u8, try handleLockStatus(@ptrCast(&rig.app), status, &output), expected) != null);

    // The next launch of the same journal answers the same id, and it does so
    // before the unlock.
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(std.mem.indexOf(u8, try handleLockStatus(@ptrCast(&rig.app), status, &output), expected) != null);

    rig.app.journal_id = null;
    try std.testing.expect(std.mem.indexOf(u8, try handleLockStatus(@ptrCast(&rig.app), status, &output), "\"journalId\":\"\"") != null);
}

test "every way to name a journal's folder gives the same journal id" {
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const io = std.testing.io;
    try tmp.dir.createDirPath(io, "journal");
    try tmp.dir.createDirPath(io, "copy");
    try tmp.dir.symLink(io, "journal", "link", .{ .is_directory = true });
    var root_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const root = root_buf[0..try tmp.dir.realPath(io, &root_buf)];

    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    rig.app.data_dir = try std.fmt.bufPrint(&path_buf, "{s}/journal", .{root});
    loadJournalId(&rig.app);
    const id = rig.app.journal_id orelse return error.TestUnexpectedResult;

    for ([_][]const u8{ "journal/", "./journal", "copy/../journal", "link" }) |name| {
        rig.app.data_dir = try std.fmt.bufPrint(&path_buf, "{s}/{s}", .{ root, name });
        loadJournalId(&rig.app);
        try std.testing.expectEqualStrings(&id, &(rig.app.journal_id orelse return error.TestUnexpectedResult));
    }
    rig.app.data_dir = try std.fmt.bufPrint(&path_buf, "{s}/copy", .{root});
    loadJournalId(&rig.app);
    try std.testing.expect(!std.mem.eql(u8, &id, &(rig.app.journal_id orelse return error.TestUnexpectedResult)));
}

test "features.get reports build mode and memory bridge reads are gated" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.memory_mode_ready = false;

    const features = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-features", .command = "features.get", .payload = "{}" },
        .source = .{},
    };
    var output: [4096]u8 = undefined;
    try std.testing.expectError(error.MemoryModeUnavailable, handleFeaturesGet(@ptrCast(&rig.app), features, &output));
    rig.app.memory_mode_ready = true;
    const expected = if (build_options.memory_enabled) "{\"memory\":true}" else "{\"memory\":false}";
    try std.testing.expectEqualStrings(expected, try handleFeaturesGet(@ptrCast(&rig.app), features, &output));

    const search = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-memory-search", .command = "memory.search", .payload = "{\"query\":\"Priya\"}" },
        .source = .{},
    };
    if (build_options.memory_enabled) {
        try std.testing.expectEqualStrings("{\"hits\":[]}", try handleMemorySearch(@ptrCast(&rig.app), search, &output));
    } else {
        try std.testing.expectError(error.MemoryUnavailable, handleMemorySearch(@ptrCast(&rig.app), search, &output));
    }
}

test "memory.search refuses while Sage is locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;
    const search = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-memory-search-locked", .command = "memory.search", .payload = "{\"query\":\"Priya\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleMemorySearch(@ptrCast(&rig.app), search, &output));
}

// The old Memories screen read and wrote facts, events, and profile lines. The
// topic commands replaced `memory.list`, `memory.save`, and `memory.delete`, and
// `memory.search` now looks in topics.
test "the old Memories screen's bridge commands are gone" {
    const raw = try std.Io.Dir.cwd().readFileAlloc(
        std.testing.io,
        "app.json",
        std.testing.allocator,
        .limited(64 * 1024),
    );
    defer std.testing.allocator.free(raw);
    const parsed = try std.json.parseFromSlice(
        std.json.Value,
        std.testing.allocator,
        raw,
        .{ .allocate = .alloc_always },
    );
    defer parsed.deinit();

    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    _ = rig.app.bridge(false);

    const removed = [_][]const u8{ "memory.list", "memory.save", "memory.delete" };
    const commands = parsed.value.object.get("bridge").?.object.get("commands").?;
    try std.testing.expect(commands == .array);
    for (removed) |gone| {
        for (commands.array.items) |command| {
            try std.testing.expect(!std.mem.eql(u8, gone, command.object.get("name").?.string));
        }
        for (command_names) |name| try std.testing.expect(!std.mem.eql(u8, gone, name));
        for (rig.app.handlers) |handler| try std.testing.expect(!std.mem.eql(u8, gone, handler.name));
        for (rig.app.async_handlers) |handler| try std.testing.expect(!std.mem.eql(u8, gone, handler.name));
    }
    // The command that stays is listed, and has a handler.
    var found = false;
    for (rig.app.handlers) |handler| found = found or std.mem.eql(u8, handler.name, "memory.search");
    try std.testing.expect(found);
}

test "memory mode startup transition is destructive only when disabling" {
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var data_dir_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    try tmp.dir.writeFile(std.testing.io, .{ .sub_path = ".keep", .data = "" });
    const keep_len = try tmp.dir.realPathFile(std.testing.io, ".keep", &data_dir_buf);
    const data_dir = std.fs.path.dirname(data_dir_buf[0..keep_len]) orelse return error.InvalidPath;
    try tmp.dir.createDirPath(std.testing.io, "eve/.eve/.workflow-data");
    try tmp.dir.writeFile(std.testing.io, .{ .sub_path = "eve/.eve/.workflow-data/old-run", .data = "old" });

    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.data_dir = data_dir;
    try memory_feature.write(
        std.testing.io,
        data_dir,
        if (build_options.memory_enabled) .disabled else .enabled,
    );

    const insert_old_chat = rig.app.store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (?1, ?2, ?3);",
        .params = &.{ .{ .integer = 44 }, .{ .text = "Old chat" }, .{ .text = "" } },
    }});
    try std.testing.expect(insert_old_chat == .ok);
    try std.testing.expect(rig.app.store.db.exec(&.{.{
        .sql = "INSERT INTO semantic_fact (kind, subject, fact, source_type, source_id, model, pinned) VALUES ('profile', 'user', 'Old profile memory', 'user', 0, 'm', 1);",
    }}) == .ok);

    try syncMemoryFeatureMode(&rig.app);
    try std.testing.expect(rig.app.memory_mode_ready);
    const old_facts = try rig.app.store.countDataRows("SELECT count(*) AS n FROM semantic_fact;");
    var chats_out: [4096]u8 = undefined;
    const chats = try rig.app.store.chatList(&chats_out);
    const workflow = try std.fmt.allocPrint(std.testing.allocator, "{s}/eve/.eve/.workflow-data", .{data_dir});
    defer std.testing.allocator.free(workflow);
    const workflow_exists = blk: {
        std.Io.Dir.accessAbsolute(std.testing.io, workflow, .{}) catch break :blk false;
        break :blk true;
    };

    if (build_options.memory_enabled) {
        try std.testing.expectEqual(@as(i64, 1), old_facts);
        try std.testing.expect(std.mem.indexOf(u8, chats, "Old chat") != null);
        try std.testing.expect(workflow_exists);
    } else {
        try std.testing.expectEqual(@as(i64, 0), old_facts);
        try std.testing.expect(std.mem.indexOf(u8, chats, "Old chat") == null);
        try std.testing.expect(!workflow_exists);
    }

    const insert_new_chat = rig.app.store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (id, title, events) VALUES (?1, ?2, ?3);",
        .params = &.{ .{ .integer = 45 }, .{ .text = "New chat" }, .{ .text = "" } },
    }});
    try std.testing.expect(insert_new_chat == .ok);
    try syncMemoryFeatureMode(&rig.app);
    const after_second_sync = try rig.app.store.chatList(&chats_out);
    try std.testing.expect(std.mem.indexOf(u8, after_second_sync, "New chat") != null);
}

test "only dev mode deletes the folder SAGE_DEV_EVE_WORKFLOW_DIR names" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const own = "data/eve/.eve/.workflow-data";
    const named = "agent/.workflow-data";
    try tmp.dir.createDirPath(io, own);
    try tmp.dir.createDirPath(io, named);
    try tmp.dir.writeFile(io, .{ .sub_path = own ++ "/run", .data = "own" });
    try tmp.dir.writeFile(io, .{ .sub_path = named ++ "/run", .data = "named" });
    var path_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const named_len = try tmp.dir.realPathFile(io, named, &path_buf);
    const named_path = path_buf[0..named_len];
    var data_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const data_len = try tmp.dir.realPathFile(io, "data", &data_buf);

    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.data_dir = data_buf[0..data_len];
    try rig.env.put("SAGE_DEV_EVE_WORKFLOW_DIR", named_path);

    // A build Sage ships, started with the variable set.
    try wipeMemoryWorkflowData(&rig.app);
    try std.testing.expectError(error.FileNotFound, tmp.dir.access(io, own, .{}));
    try tmp.dir.access(io, named ++ "/run", .{});

    rig.app.launch_mode = .{ .dev = true };
    try wipeMemoryWorkflowData(&rig.app);
    try std.testing.expectError(error.FileNotFound, tmp.dir.access(io, named, .{}));
}

test "failed memory disable scrub stays pending and retries before Chat is ready" {
    if (build_options.memory_enabled) return;

    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var data_dir_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    try tmp.dir.writeFile(std.testing.io, .{ .sub_path = ".keep", .data = "" });
    const keep_len = try tmp.dir.realPathFile(std.testing.io, ".keep", &data_dir_buf);
    const data_dir = std.fs.path.dirname(data_dir_buf[0..keep_len]) orelse return error.InvalidPath;

    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.data_dir = data_dir;
    try memory_feature.write(std.testing.io, data_dir, .enabled);
    rig.app.store.fail_next_scrub = true;

    try std.testing.expectError(error.Busy, syncMemoryFeatureMode(&rig.app));
    try std.testing.expect(!rig.app.memory_mode_ready);
    try std.testing.expectEqual(.disabling, try memory_feature.read(std.testing.io, std.testing.allocator, data_dir));

    try syncMemoryFeatureMode(&rig.app);
    try std.testing.expect(rig.app.memory_mode_ready);
    try std.testing.expectEqual(.disabled, try memory_feature.read(std.testing.io, std.testing.allocator, data_dir));
}

test "dream.status includes lastDreamedAt after markDreamed" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try rig.app.store.markDreamed(.entry, 1);

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dream-last", .command = "dream.status", .payload = "{}" },
        .source = .{},
    };
    var output: [192]u8 = undefined;
    const json = try handleDreamStatus(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"lastDreamedAt\":\"20") != null);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"running\":false") != null);
}

test "dream.start answers after the Ollama check" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.store.deleteAllData(&output);

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dream", .command = "dream.start", .payload = "{}" },
        .source = .{},
    };
    try handleDreamStart(@ptrCast(&rig.app), invocation, rig.responder());
    try rig.pump();

    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"id\":\"t-dream\"") != null);
    if (std.mem.indexOf(u8, response, "\"ok\":true") != null) {
        try std.testing.expect(std.mem.indexOf(u8, response, "\"total\":0") != null);
    } else {
        try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    }
    try std.testing.expect(rig.probe.wakes.load(.acquire) >= 1);
}

test "dream.start refuses when already running" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    rig.app.dream_runner.running = true;
    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dream-busy", .command = "dream.start", .payload = "{}" },
        .source = .{},
    };
    try handleDreamStart(@ptrCast(&rig.app), invocation, rig.responder());
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is already dreaming.") != null);
}

test "lock.setIdleTimeout requires unlock and validates its value" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try std.testing.expect(rig.app.lock.lockSession(rig.app.vault.enabled));

    const set_timeout = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-idle-timeout", .command = "lock.setIdleTimeout", .payload = "{\"idleTimeoutMs\":900000}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleLockSetIdleTimeout(@ptrCast(&rig.app), set_timeout, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-idle-unlock", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockSetIdleTimeout(@ptrCast(&rig.app), set_timeout, &output));
    try std.testing.expectEqual(@as(i64, 900_000), rig.app.lock.idle_timeout_ms);

    const invalid = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-idle-invalid", .command = "lock.setIdleTimeout", .payload = "{\"idleTimeoutMs\":120000}" },
        .source = .{},
    };
    try std.testing.expectError(error.InvalidIdleTimeout, handleLockSetIdleTimeout(@ptrCast(&rig.app), invalid, &output));
}

test "journal commands refuse while locked and answer after unlock" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    // Simulate a fresh launch: the lock row exists and the process is locked.
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-locked", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleList(@ptrCast(&rig.app), invocation, &output));
    const export_invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-export-locked", .command = "journal.export", .payload = "{\"destDir\":\"/tmp\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleExport(@ptrCast(&rig.app), export_invocation, &output));

    _ = try rig.app.lock.unlockPassword("{\"password\":\"correct horse\"}", &output);
    const json = try handleList(@ptrCast(&rig.app), invocation, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Morning walk") != null);
}

test "data.deleteAll refuses while locked and wipes content after unlock" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const insert_chat = rig.app.store.db.exec(&.{.{
        .sql = "INSERT INTO chat_conversation (title, eve_session_id, stream_index, events) VALUES (?1, NULL, 0, ?2);",
        .params = &.{ .{ .text = "To wipe" }, .{ .text = "[]" } },
    }});
    try std.testing.expect(insert_chat == .ok);
    rig.app.lock.unlocked = false;

    const wipe = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-wipe", .command = "data.deleteAll", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleDataDeleteAll(@ptrCast(&rig.app), wipe, &output));

    _ = try rig.app.lock.unlockPassword("{\"password\":\"correct horse\"}", &output);
    const wiped = try handleDataDeleteAll(@ptrCast(&rig.app), wipe, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", wiped);

    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-list", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"entries\":[]}", try handleList(@ptrCast(&rig.app), list, &output));
    try std.testing.expectEqualStrings("{\"conversations\":[],\"unconverted\":[]}", try handleChatList(@ptrCast(&rig.app), list, &output));

    const status = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"passwordSet\":true") != null);
}

test "data.deleteEntries refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;
    const wipe = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-delete-entries", .command = "data.deleteEntries", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleDataDeleteEntries(@ptrCast(&rig.app), wipe, &output));

    _ = try rig.app.lock.unlockPassword("{\"password\":\"correct horse\"}", &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleDataDeleteEntries(@ptrCast(&rig.app), wipe, &output));
    try std.testing.expectEqualStrings("{\"entries\":[]}", try handleList(@ptrCast(&rig.app), wipe, &output));
}

test "conversation wipe keeps workflow files when the database delete fails" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const io = std.testing.io;
    var data_dir_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const data_dir = try std.fmt.bufPrint(
        &data_dir_buf,
        "/tmp/sage-data-wipe-failure-{d}",
        .{std.Io.Clock.awake.now(io).toMilliseconds()},
    );
    var workflow_dir_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const workflow_dir = try std.fmt.bufPrint(
        &workflow_dir_buf,
        "{s}/eve/.eve/.workflow-data/events",
        .{data_dir},
    );
    try std.Io.Dir.cwd().createDirPath(io, workflow_dir);
    var workflow_file_buf: [std.Io.Dir.max_path_bytes]u8 = undefined;
    const workflow_file = try std.fmt.bufPrint(&workflow_file_buf, "{s}/saved.json", .{workflow_dir});
    var file = try std.Io.Dir.createFileAbsolute(io, workflow_file, .{});
    try file.writeStreamingAll(io, "preserved workflow");
    file.close(io);
    rig.app.data_dir = data_dir;

    const drop = rig.app.store.db.exec(&.{.{
        .sql = "DROP TABLE chat_event;",
        .params = &.{},
    }});
    try std.testing.expect(drop == .ok);
    const wipe = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-delete-conversations-fail", .command = "data.deleteConversations", .payload = "{}" },
        .source = .{},
    };
    var output: [8192]u8 = undefined;
    try std.testing.expectError(error.SqliteWriteFailed, handleDataDeleteConversations(@ptrCast(&rig.app), wipe, &output));
    try std.Io.Dir.accessAbsolute(io, workflow_file, .{});

    var tmp_parent = try std.Io.Dir.openDirAbsolute(io, "/tmp", .{});
    defer tmp_parent.close(io);
    tmp_parent.deleteTree(io, std.fs.path.basename(data_dir)) catch {};
}

fn saveChatWithSession(rig: *EmbedTestRig, title: []const u8) !void {
    var payload_buf: [512]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":null,\"title\":\"{s}\",\"eveSessionId\":\"wrun_01AAAAAAAAAAAAAAAAAAAAAAAA\",\"streamIndex\":4,\"model\":\"llama3.2\",\"thinking\":false,\"contextLength\":32768,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[]\",\"done\":true}}", .{title});
    var out: [256]u8 = undefined;
    _ = try rig.app.store.chatSave(payload, &out);
}

fn deleteChatOne(rig: *EmbedTestRig) !void {
    const delete = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-chat-delete", .command = "chat.delete", .payload = "{\"id\":1}" },
        .source = .{},
    };
    var out: [512]u8 = undefined;
    _ = try handleChatDelete(@ptrCast(&rig.app), delete, &out);
}

fn countSessionsToEnd(rig: *EmbedTestRig) !usize {
    const ids = try rig.app.store.sessionsToEnd(std.testing.allocator, session_end_batch);
    defer {
        for (ids) |id| std.testing.allocator.free(id);
        std.testing.allocator.free(ids);
    }
    return ids.len;
}

test "a chat deleted while Chat's agent is not running keeps its session to end later" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    // Packaged, with the agent not started yet, as right after unlock.
    rig.app.eve.packaged = true;
    try saveChatWithSession(&rig, "Gone");
    try deleteChatOne(&rig);
    try std.testing.expect(!rig.app.session_end_running);
    try std.testing.expectEqual(@as(usize, 1), try countSessionsToEnd(&rig));
    // A health poll while the agent is still down starts no worker either.
    endPendingSessions(&rig.app, false);
    try std.testing.expect(!rig.app.session_end_running);
}

test "make dev keeps no session to end, because Sage does not run its agent" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try saveChatWithSession(&rig, "Gone");
    try deleteChatOne(&rig);
    try std.testing.expectEqual(@as(usize, 0), try countSessionsToEnd(&rig));
}

test "a finished session-end worker forgets only the sessions the agent ended" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try std.testing.expect(rig.app.store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_session_end (session_id) VALUES ('wrun_01AAAAAAAAAAAAAAAAAAAAAAAA'), ('wrun_01BBBBBBBBBBBBBBBBBBBBBBBB');" },
    }) == .ok);
    const allocator = std.heap.page_allocator;
    const ids = try allocator.alloc([]u8, 2);
    ids[0] = try allocator.dupe(u8, "wrun_01AAAAAAAAAAAAAAAAAAAAAAAA");
    ids[1] = try allocator.dupe(u8, "wrun_01BBBBBBBBBBBBBBBBBBBBBBBB");
    const ended = try allocator.alloc(bool, 2);
    ended[0] = true;
    ended[1] = false;
    const job = try allocator.create(SessionEndJob);
    job.* = .{ .ended = ended, .ids = ids, .token = @splat('a'), .pid = 0 };
    rig.app.session_end_running = true;
    rig.app.session_end_queue.push(std.testing.io, job);

    drainSessionEnds(&rig.app);
    try std.testing.expect(!rig.app.session_end_running);
    const left = try rig.app.store.sessionsToEnd(std.testing.allocator, session_end_batch);
    defer {
        for (left) |id| std.testing.allocator.free(id);
        std.testing.allocator.free(left);
    }
    try std.testing.expectEqual(@as(usize, 1), left.len);
    try std.testing.expectEqualStrings("wrun_01BBBBBBBBBBBBBBBBBBBBBBBB", left[0]);
}

test "stale embed jobs do not write after deleteAllData" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const stale_generation = rig.app.store.data_generation;
    var output: [8192]u8 = undefined;
    _ = try rig.app.store.deleteAllData(&output);
    // The new entry takes id 4, not an id the wipe freed. The stale job below
    // still names deleted entry 1, and must not bring its text back.
    const saved = try rig.app.store.save(
        "{\"id\":null,\"title\":\"After wipe\",\"date\":\"2026-09-13\",\"wordCount\":2,\"format\":\"plain\",\"offset\":0,\"chunk\":\"Fresh entry.\",\"done\":true}",
        &output,
    );
    try std.testing.expect(std.mem.startsWith(u8, saved, "{\"id\":4,"));

    const allocator = rig.app.store.allocator;
    const stale_embed = try allocator.create(EmbedJob);
    const stale_chunk = try allocator.dupe(u8, "revived deleted text");
    const stale_chunks = try allocator.alloc([]const u8, 1);
    stale_chunks[0] = stale_chunk;
    const stale_vec = try allocator.alloc(f32, 3);
    stale_vec[0] = 0.1;
    stale_vec[1] = 0.2;
    stale_vec[2] = 0.3;
    const stale_vectors = try allocator.alloc([]f32, 1);
    stale_vectors[0] = stale_vec;
    stale_embed.* = .{
        .kind = .generate,
        .responder = rig.responder(),
        .request_id = try allocator.dupe(u8, "t-stale-embed"),
        .entry_id = 1,
        .chunks = stale_chunks,
        .vectors = stale_vectors,
        .model_name = try allocator.dupe(u8, "nomic-embed-text:v1.5"),
        .generation = stale_generation,
    };
    completeEmbedJob(&rig.app, stale_embed);
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "Journal data was deleted.") != null);
    try std.testing.expectEqualStrings("{\"ids\":[4],\"chatIds\":[],\"summaryIds\":[],\"lineIds\":[],\"moreEntries\":false,\"moreSummaries\":false,\"moreLines\":false}", try rig.app.store.listPendingEmbeddings("{}", &output));

    rig.capture = .{};
    const fresh_embed = try allocator.create(EmbedJob);
    const fresh_chunk = try allocator.dupe(u8, "fresh chunk");
    const fresh_chunks = try allocator.alloc([]const u8, 1);
    fresh_chunks[0] = fresh_chunk;
    const fresh_vec = try allocator.alloc(f32, 3);
    fresh_vec[0] = 0.4;
    fresh_vec[1] = 0.5;
    fresh_vec[2] = 0.6;
    const fresh_vectors = try allocator.alloc([]f32, 1);
    fresh_vectors[0] = fresh_vec;
    fresh_embed.* = .{
        .kind = .generate,
        .responder = rig.responder(),
        .request_id = try allocator.dupe(u8, "t-fresh-embed"),
        .entry_id = 4,
        .chunks = fresh_chunks,
        .vectors = fresh_vectors,
        .model_name = try allocator.dupe(u8, "nomic-embed-text:v1.5"),
        .summarized_at = try rig.app.store.sourceUpdatedAt(.entry, 4),
        .generation = rig.app.store.data_generation,
    };
    completeEmbedJob(&rig.app, fresh_embed);
    try std.testing.expectEqualStrings("{\"ids\":[],\"chatIds\":[],\"summaryIds\":[],\"lineIds\":[],\"moreEntries\":false,\"moreSummaries\":false,\"moreLines\":false}", try rig.app.store.listPendingEmbeddings("{}", &output));
}

test "journal.export refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-export-locked", .command = "journal.export", .payload = "{\"destDir\":\"/tmp\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleExport(@ptrCast(&rig.app), invocation, &output));
}

test "journal.export refuses while a rewrite is pending" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try markRewritePending(&rig.app, true);

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-export-securing", .command = "journal.export", .payload = "{\"destDir\":\"/tmp\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Securing, handleExport(@ptrCast(&rig.app), invocation, &output));
}

test "embeddings.generate refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-gen-locked", .command = "embeddings.generate", .payload = "{\"id\":1}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), invocation, rig.responder());

    // The refusal is immediate — no worker, no wake.
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is locked.") != null);
}

test "dream.start refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dream-locked", .command = "dream.start", .payload = "{}" },
        .source = .{},
    };
    try handleDreamStart(@ptrCast(&rig.app), invocation, rig.responder());

    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is locked.") != null);
}

test "encryption.enable refuses while locked and without a password" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };

    // No password set: encryption has nothing to derive the wrapping key from.
    try std.testing.expectError(error.PasswordRequired, handleEncryptionEnable(@ptrCast(&rig.app), invocation, &output));

    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;
    try std.testing.expectError(error.Locked, handleEncryptionEnable(@ptrCast(&rig.app), invocation, &output));
}

test "encryption round-trips through a simulated relaunch" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(rig.app.vault.enabled);

    // A wrong password is rejected before anything unlocks.
    const wrong = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-wrong", .command = "lock.unlock", .payload = "{\"password\":\"nope\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.WrongPassword, handleLockUnlock(@ptrCast(&rig.app), wrong, &output));

    // Simulate a relaunch: fresh lock and vault state read from the database.
    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() == null);

    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-list", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleList(@ptrCast(&rig.app), list, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-unlock", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expect(rig.app.vault.dataKey() != null);
    const json = try handleList(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, json, "Morning walk") != null);

    // Status reports the encrypted flag to the frontend.
    const status = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"encrypted\":true") != null);

    // Disabling encryption returns the rows to plaintext and drops the key.
    const disable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-off", .command = "encryption.disable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    try expectOkResponse(try rig.callNow(handleEncryptionDisable, disable));
    try std.testing.expect(!rig.app.vault.enabled);
    const status_after = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, status_after, "\"encrypted\":false") != null);
}

test "session lock clears the key and gates journal and Chat until unlock" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-session-enc", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() != null);

    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expect(rig.app.eve.world_key_hex == null);
    try std.testing.expect(ollama.unload_after_request.load(.acquire));

    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-session-list", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleList(@ptrCast(&rig.app), list, &output));
    const token = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-session-token", .command = "chat.agentToken", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleChatAgentToken(@ptrCast(&rig.app), token, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-session-unlock", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expect(rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.dataKey() != null);
    try std.testing.expect(!ollama.unload_after_request.load(.acquire));
    try std.testing.expect(rig.app.eve.world_key_hex != null);
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Morning walk") != null);
    try std.testing.expectEqualStrings("{\"token\":\"\",\"listening\":false}", try handleChatAgentToken(@ptrCast(&rig.app), token, &output));
}

test "session lock stops a running session sweep" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    // Both flags are global, so start and end with them clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);
    eve_sidecar.stop_sweep.store(false, .release);
    defer eve_sidecar.stop_sweep.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    sessionLock(&rig.app);
    try std.testing.expect(eve_sidecar.stop_sweep.load(.acquire));
}

test "session files stay while a chat from before eve 1.0 waits for its conversion" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const session = "wrun_01AAAAAAAAAAAAAAAAAAAAAAAA";

    // Migration 24 forgot the session id of the waiting chat.
    try std.testing.expect(rig.app.store.db.exec(&.{
        .{ .sql = "INSERT INTO chat_conversation (id, title, events, event_format) VALUES (1, 'Waiting', '', 26);" },
        .{ .sql = "INSERT INTO chat_conversation (id, title, events, eve_session_id) VALUES (2, 'New', '', '" ++ session ++ "');" },
    }) == .ok);
    try std.testing.expect(chatSessionsToKeep(&rig.app, std.testing.allocator) == null);

    try std.testing.expect(rig.app.store.db.exec(&.{
        .{ .sql = "UPDATE chat_conversation SET event_format = 27 WHERE id = 1;" },
    }) == .ok);
    const ids = chatSessionsToKeep(&rig.app, std.testing.allocator) orelse return error.TestUnexpectedResult;
    defer freeSessionIds(std.testing.allocator, ids);
    try std.testing.expectEqual(@as(usize, 1), ids.len);
    try std.testing.expectEqualStrings(session, ids[0]);
}

test "a lock that waits for the page takes its save, then locks on lock.saved" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    // With encryption on, the save needs the data key, which the wait keeps.
    const enable = testInvocation("t-wait-enc", "encryption.enable", "{\"password\":\"correct horse\"}");
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(rig.app.vault.dataKey() != null);
    const save = testInvocation(
        "t-wait-save",
        "journal.save",
        "{\"id\":null,\"title\":\"Typed late\",\"date\":\"2026-12-25\",\"wordCount\":2,\"format\":\"markdown\",\"offset\":0,\"chunk\":\"Last words.\",\"done\":true}",
    );
    const saved = testInvocation("t-wait-saved", "lock.saved", "{}");

    // The rig has no page, so `sessionLock` cannot start the wait itself.
    rig.app.lock_waits_for_page = true;
    // A second lock request during the wait changes nothing.
    sessionLock(&rig.app);
    try std.testing.expect(rig.app.lock.unlocked);
    try std.testing.expect(rig.app.lock_waits_for_page);
    try std.testing.expect(rig.app.vault.dataKey() != null);

    _ = try handleSave(@ptrCast(&rig.app), save, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockSaved(@ptrCast(&rig.app), saved, &output));
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.lock_waits_for_page);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expectError(error.Locked, handleSave(@ptrCast(&rig.app), save, &output));

    const unlock = testInvocation("t-wait-unlock", "lock.unlock", "{\"password\":\"correct horse\"}");
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    const list = testInvocation("t-wait-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Typed late") != null);
}

test "lock.saved locks nothing when no lock waits" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const saved = testInvocation("t-saved-idle", "lock.saved", "{}");
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockSaved(@ptrCast(&rig.app), saved, &output));
    try std.testing.expect(rig.app.lock.unlocked);

    // It answers while locked too, and changes nothing.
    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockSaved(@ptrCast(&rig.app), saved, &output));
    try std.testing.expect(!rig.app.lock.unlocked);
}

test "a lock locks without the page when the wait runs out or there is no page" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    // The wait ran out with nothing waiting: nothing locks.
    App.onLockSaveWaitOver(@ptrCast(&rig.app));
    try std.testing.expect(rig.app.lock.unlocked);

    rig.app.lock_waits_for_page = true;
    App.onLockSaveWaitOver(@ptrCast(&rig.app));
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.lock_waits_for_page);

    // With no page to ask, a lock never waits.
    const unlock = testInvocation("t-nowait-unlock", "lock.unlock", "{\"password\":\"correct horse\"}");
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expect(rig.app.runtime == null);
    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.lock_waits_for_page);
}

test "the Mac going to sleep locks at once and ends a wait for the page" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    // With the lock off there is nothing to lock.
    App.onMacSleep(@ptrCast(&rig.app));
    try std.testing.expect(rig.app.lock.unlocked);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = testInvocation("t-sleep-enc", "encryption.enable", "{\"password\":\"correct horse\"}");
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);

    // The display went to sleep first, so Sage already waits for the page.
    // Another lock request leaves that wait alone, and sleep ends it.
    rig.app.lock_waits_for_page = true;
    App.onSessionLock(@ptrCast(&rig.app));
    try std.testing.expect(rig.app.lock.unlocked);
    App.onMacSleep(@ptrCast(&rig.app));
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.lock_waits_for_page);
    try std.testing.expect(rig.app.vault.dataKey() == null);

    // The page's answer comes after the lock and changes nothing.
    const saved = testInvocation("t-sleep-saved", "lock.saved", "{}");
    _ = try handleLockSaved(@ptrCast(&rig.app), saved, &output);
    try std.testing.expect(!rig.app.lock.unlocked);

    // With no wait running, sleep locks without starting one.
    const unlock = testInvocation("t-sleep-unlock", "lock.unlock", "{\"password\":\"correct horse\"}");
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    App.onMacSleep(@ptrCast(&rig.app));
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.lock_waits_for_page);
}

test "quit.saved answers at any time and quits nothing when no quit waits" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    const saved = testInvocation("t-quit-saved", "quit.saved", "{}");
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleQuitSaved(@ptrCast(&rig.app), saved, &output));
    try std.testing.expect(!quit_save.waiting());
    try std.testing.expect(rig.app.lock.unlocked);

    // It answers while locked too, and changes nothing.
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleQuitSaved(@ptrCast(&rig.app), saved, &output));
    try std.testing.expect(!quit_save.waiting());
    try std.testing.expect(!rig.app.lock.unlocked);
}

test "a quit does not wait when there is no page or Sage is locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    // The rig has no page to ask.
    try std.testing.expect(rig.app.runtime == null);
    try std.testing.expect(rig.app.lock.unlocked);
    try std.testing.expect(!App.askPageToSaveBeforeQuit(@ptrCast(&rig.app)));

    // A locked Sage has no entry open, so it is not asked either.
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!App.askPageToSaveBeforeQuit(@ptrCast(&rig.app)));
}

test "session lock stops a running Dream" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.dream_runner.running = true;
    const epoch = rig.app.dream_runner.epoch;

    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.dream_runner.busy());
    // A new epoch makes the item that was in flight drop its result.
    try std.testing.expect(rig.app.dream_runner.epoch > epoch);
}

test "encryption.enable retries finish the row rewrite" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(rig.app.vault.enabled);

    // A second call — the retry after a first attempt failed mid-rewrite —
    // succeeds instead of failing with AlreadyEnabled.
    const retry = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-retry", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    const json = try handleEncryptionEnable(@ptrCast(&rig.app), retry, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", json);
    try std.testing.expect(rig.app.vault.enabled);

    // A retry with the wrong password is still refused before any work.
    const wrong = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-wrong", .command = "encryption.enable", .payload = "{\"password\":\"nope\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.WrongPassword, handleEncryptionEnable(@ptrCast(&rig.app), wrong, &output));
}

test "encryption.scrub clears a pending file scrub" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.scrub_pending);

    // Simulate a launch (or a failed enable scrub) that still needs the file rebuilt.
    try markScrubPending(&rig.app, true);
    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "lock.status", .payload = "{}" },
        .source = .{},
    };
    const status = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"securing\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"scrubbing\":true") != null);

    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-scrub", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    const json = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", json);
    try std.testing.expect(!rig.app.scrub_pending);

    const again = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", again);
    try std.testing.expect(!rig.app.scrub_pending);

    const status_after = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, status_after, "\"securing\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, status_after, "\"scrubbing\":false") != null);
}

test "a crash mid-rewrite waits for unlock before scrubbing" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try rig.app.vault.enable("correct horse");
    syncPendingFlags(&rig.app);
    try std.testing.expect(rig.app.rewrite_pending);

    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.rewrite_pending);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() == null);

    const status_inv = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "lock.status", .payload = "{}" },
        .source = .{},
    };
    const status = try handleLockStatus(@ptrCast(&rig.app), status_inv, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"securing\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"scrubbing\":false") != null);

    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-scrub", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output));
    try std.testing.expect(rig.app.rewrite_pending);

    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-list", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleList(@ptrCast(&rig.app), list, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-unlock", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expectError(error.Securing, handleList(@ptrCast(&rig.app), list, &output));

    const status_unlocked = try handleLockStatus(@ptrCast(&rig.app), status_inv, &output);
    try std.testing.expect(std.mem.indexOf(u8, status_unlocked, "\"securing\":true") != null);

    const json = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", json);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.scrub_pending);
    try std.testing.expect(!(try rig.app.store.hasPlaintextProtectedFields()));
    const listed = try handleList(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, listed, "Morning walk") != null);
}

test "a crashed disable finishes turning encryption off after unlock" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const prefix_looking_body = "sage:v1:my plain journal text";
    const seed_body = rig.app.store.db.exec(&.{.{
        .sql = "UPDATE journal_entry SET body = ?1 WHERE id = 1;",
        .params = &.{.{ .text = prefix_looking_body }},
    }});
    try std.testing.expect(seed_body == .ok);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);

    // The process stops after decrypting rows but before dropping the key.
    try rig.app.vault.beginDisable();
    syncPendingFlags(&rig.app);
    try rig.app.store.setRowsEncrypted(false);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.disable_pending);
    try std.testing.expect(rig.app.rewrite_pending);

    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expect(rig.app.disable_pending);
    try std.testing.expect(rig.app.rewrite_pending);

    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-disable-resume", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-unlock", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);

    try std.testing.expect(!rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.kdf_json.len == 0);
    try std.testing.expect(rig.app.vault.wrapped_key.len == 0);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expect(!rig.app.disable_pending);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.scrub_pending);

    var raw = journal.KvRows.init(std.testing.allocator);
    defer raw.deinit();
    const outcome = rig.app.store.db.query(
        "SELECT 'body' AS key, body AS value FROM journal_entry WHERE id = 1;",
        &.{},
        &raw,
        journal.KvRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expect(!raw.failed);
    try std.testing.expect(raw.rows.items.len == 1);
    try std.testing.expectEqualStrings(prefix_looking_body, raw.rows.items[0].value);
}

test "a failed disable decrypt keeps the vault and key" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);

    var corrupted_value = try rig.app.vault.encryptField(
        std.testing.allocator,
        vault_mod.aad_entry_body,
        "damaged ciphertext",
    );
    defer std.testing.allocator.free(corrupted_value);
    const tamper_at = vault_mod.field_prefix.len + 4;
    corrupted_value[tamper_at] = if (corrupted_value[tamper_at] == 'A') 'B' else 'A';
    const corrupted = rig.app.store.db.exec(&.{.{
        .sql = "UPDATE journal_entry SET body = ?1 WHERE id = 1;",
        .params = &.{.{ .text = corrupted_value }},
    }});
    try std.testing.expect(corrupted == .ok);

    const disable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-disable-corrupt", .command = "encryption.disable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    try expectFailedResponse(try rig.callNow(handleEncryptionDisable, disable), "CorruptField");
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() != null);
    try std.testing.expect(rig.app.vault.kdf_json.len > 0);
    try std.testing.expect(rig.app.vault.wrapped_key.len > 0);
    try std.testing.expect(rig.app.disable_pending);
    try std.testing.expect(rig.app.rewrite_pending);
}

test "a password change does not scrub before a pending disable" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);

    try rig.app.vault.beginDisable();
    syncPendingFlags(&rig.app);
    try markScrubPending(&rig.app, true);
    rig.app.store.fail_next_scrub = true;

    const change = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pw-pending-disable", .command = "lock.setPassword", .payload = "{\"current\":\"correct horse\",\"next\":\"another horse\"}" },
        .source = .{},
    };
    try expectOkResponse(try rig.callNow(handleLockSetPassword, change));
    try std.testing.expect(rig.app.store.fail_next_scrub);
    try std.testing.expect(rig.app.disable_pending);
    try std.testing.expect(rig.app.rewrite_pending);
    try std.testing.expect(rig.app.scrub_pending);
}

test "startup marks plaintext protected fields for re-encryption" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);

    const plaintext = rig.app.store.db.exec(&.{.{
        .sql = "UPDATE journal_entry SET body = ?1 WHERE id = 1;",
        .params = &.{.{ .text = "legacy plaintext body" }},
    }});
    try std.testing.expect(plaintext == .ok);
    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.disable_pending);
    try std.testing.expect(!rig.app.scrub_pending);

    try markRewriteForPlaintext(&rig.app);
    try std.testing.expect(rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.disable_pending);
    try std.testing.expect(!rig.app.scrub_pending);
    try std.testing.expect(rig.app.vault.rewrite_pending);

    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-reencrypt", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-unlock", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);

    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.disable_pending);
    try std.testing.expect(!rig.app.scrub_pending);
    try std.testing.expect(!(try rig.app.store.hasPlaintextProtectedFields()));
}

test "an older vault re-encrypts plaintext that begins with the ciphertext prefix" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);

    const legacy_body = "sage:v1:legacy plaintext body";
    const plaintext = rig.app.store.db.exec(&.{.{
        .sql = "UPDATE journal_entry SET body = ?1 WHERE id = 1;",
        .params = &.{.{ .text = legacy_body }},
    }});
    try std.testing.expect(plaintext == .ok);
    const old_vault = rig.app.store.db.exec(&.{.{
        .sql = "DELETE FROM app_setting WHERE key = ?1;",
        .params = &.{.{ .text = "enc.ciphertext_checked" }},
    }});
    try std.testing.expect(old_vault == .ok);

    try rig.relaunch();
    try markRewriteForPlaintext(&rig.app);
    try std.testing.expect(rig.app.rewrite_pending);

    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-rewrite-prefix-collision", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output));

    const unlock = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-unlock-prefix-collision", .command = "lock.unlock", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-list-prefix-collision", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Securing, handleList(@ptrCast(&rig.app), list, &output));
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);

    try std.testing.expect(rig.app.vault.ciphertext_checked);
    try std.testing.expect(!rig.app.rewrite_pending);
    var raw = journal.KvRows.init(std.testing.allocator);
    defer raw.deinit();
    const outcome = rig.app.store.db.query(
        "SELECT 'body' AS key, body AS value FROM journal_entry WHERE id = 1;",
        &.{},
        &raw,
        journal.KvRows.collect,
    );
    try std.testing.expect(outcome == .ok);
    try std.testing.expect(!raw.failed);
    try std.testing.expectEqual(@as(usize, 1), raw.rows.items.len);
    try std.testing.expect(vault_mod.Vault.isEncryptedField(raw.rows.items[0].value));
    try std.testing.expect(std.mem.indexOf(u8, raw.rows.items[0].value, "legacy plaintext body") == null);
    const opened = try rig.app.vault.decryptField(
        std.testing.allocator,
        vault_mod.aad_entry_body,
        raw.rows.items[0].value,
    );
    defer std.testing.allocator.free(opened);
    try std.testing.expectEqualStrings(legacy_body, opened);
}

/// Turn the lock and encryption on with the password the tests use.
fn encryptWithPassword(rig: *EmbedTestRig) !void {
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);
}

fn runSql(rig: *EmbedTestRig, sql: []const u8) !void {
    if (rig.app.store.db.exec(&.{.{ .sql = sql }}) != .ok) return error.SqliteWriteFailed;
}

const unlock_with_password = testInvocation("t-unlock", "lock.unlock", "{\"password\":\"correct horse\"}");
const list_entries = testInvocation("t-list", "journal.list", "{}");
const save_entry = testInvocation("t-save", "journal.save", "{\"id\":null,\"date\":\"2026-12-25\",\"title\":\"Second walk\",\"format\":\"markdown\",\"wordCount\":2,\"chunk\":\"New words\",\"offset\":0,\"done\":true}");

test "a changed or missing on flag does not turn encryption off" {
    for ([_][]const u8{
        "UPDATE app_setting SET value = 'false' WHERE key = 'enc.enabled';",
        "DELETE FROM app_setting WHERE key = 'enc.enabled';",
    }) |edit| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        try encryptWithPassword(&rig);

        try runSql(&rig, edit);
        try rig.relaunch();
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expect(!rig.app.lock.unlocked);

        // The password opens it as before, and new text is encrypted.
        var output: [8192]u8 = undefined;
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
        _ = try handleSave(@ptrCast(&rig.app), save_entry, &output);
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
        try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM app_setting WHERE key = 'enc.enabled' AND value = 'true';"));
    }
}

test "plain text saved while the on flag was wrong is encrypted after the next unlock" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    try encryptWithPassword(&rig);
    try runSql(&rig, "UPDATE app_setting SET value = 'false' WHERE key = 'enc.enabled';");
    try runSql(&rig, "UPDATE journal_entry SET title = 'Plain title' WHERE id = 1;");

    try rig.relaunch();
    try markRewriteForPlaintext(&rig.app);
    var output: [8192]u8 = undefined;
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), testInvocation("t-scrub", "encryption.scrub", "{}"), &output);
    try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Plain title") != null);
}

test "an encrypted journal with no key slot left stays locked" {
    for ([_][]const u8{
        "DELETE FROM app_setting WHERE key = 'enc.wrapped_key';",
        "UPDATE app_setting SET value = '' WHERE key = 'enc.kdf';",
        "DELETE FROM app_setting WHERE key LIKE 'enc.%';",
    }) |edit| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        try encryptWithPassword(&rig);
        try runSql(&rig, edit);
        try rig.relaunch();
        try std.testing.expect(rig.app.vault.enabled);

        // The password is right, and there is no key for it to open.
        var output: [8192]u8 = undefined;
        try std.testing.expectError(error.CorruptKeyMaterial, handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output));
        try std.testing.expect(!rig.app.lock.unlocked);
        try std.testing.expectError(error.Locked, handleSave(@ptrCast(&rig.app), save_entry, &output));
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
    }
}

test "an encrypted journal stays locked when the lock's own rows are gone" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try encryptWithPassword(&rig);
    try runSql(&rig, "DELETE FROM app_setting;");
    try rig.relaunch();
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(!rig.app.lock.enabled());
    try std.testing.expect(!rig.app.lock.unlocked);
    var output: [8192]u8 = undefined;
    try std.testing.expectError(error.Locked, handleSave(@ptrCast(&rig.app), save_entry, &output));
}

test "a journal with encryption off opens as it is" {
    const Case = struct { edits: []const []const u8 = &.{}, encrypt_first: bool = false };
    // A field with the shape of ciphertext, as if someone pasted one.
    const paste = "UPDATE journal_entry SET body = 'sage:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' WHERE id = 1;";
    for ([_]Case{
        .{},
        .{ .encrypt_first = true },
        .{ .edits = &.{paste} },
        .{ .edits = &.{paste}, .encrypt_first = true },
        // An empty journal.
        .{ .edits = &.{"DELETE FROM journal_entry;"} },
        // The only text starts with the prefix and is not ciphertext.
        .{ .edits = &.{ "DELETE FROM journal_entry WHERE id > 1;", "UPDATE journal_entry SET title = '', body = 'sage:v1:my own words';" } },
        // A Sage from before recovery keys turned encryption off and left
        // the recovery slot and the key check behind.
        .{ .edits = &.{"INSERT INTO app_setting (key, value) VALUES ('enc.recovery_kdf', '{}'), ('enc.recovery_wrapped_key', 'abc'), ('enc.key_check', 'abc');"}, .encrypt_first = true },
        // The flag with no key slot, over text anyone can read.
        .{ .edits = &.{"INSERT INTO app_setting (key, value) VALUES ('enc.enabled', 'true');"} },
    }) |case| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        if (case.encrypt_first) {
            try encryptWithPassword(&rig);
            try disableEncryptionNow(&rig.app);
        }
        for (case.edits) |edit| try runSql(&rig, edit);
        try rig.relaunch();
        try std.testing.expect(!rig.app.vault.enabled);
        try std.testing.expectEqual(!case.encrypt_first, rig.app.lock.unlocked);
        var output: [8192]u8 = undefined;
        if (case.encrypt_first) _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        _ = try handleSave(@ptrCast(&rig.app), save_entry, &output);
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Second walk") != null);
    }
}

test "only a request sealed with the data key turns encryption off after a relaunch" {
    // What an older Sage wrote, and a value of the right length.
    for ([_][]const u8{ "true", "A" ** 56 }) |value| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        try encryptWithPassword(&rig);
        try setSettingRow(&rig, "enc.disable_pending", value);

        try rig.relaunch();
        var output: [8192]u8 = undefined;
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        _ = try handleEncryptionScrub(@ptrCast(&rig.app), testInvocation("t-scrub", "encryption.scrub", "{}"), &output);
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expect(!isSecuring(&rig.app));
        try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows("SELECT count(*) AS n FROM app_setting WHERE key = 'enc.disable_pending';"));
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
    }
}

test "a disable that an older Sage left half done ends with encryption on" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    try encryptWithPassword(&rig);
    try rig.app.store.setRowsEncrypted(false);
    try setSettingRow(&rig, "enc.disable_pending", "true");
    try setSettingRow(&rig, "enc.rewrite_pending", "true");

    try rig.relaunch();
    var output: [8192]u8 = undefined;
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), testInvocation("t-scrub", "encryption.scrub", "{}"), &output);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
}

/// Make a recovery key and save its slot, the way the dialog in Settings does.
fn addRecoveryKey(rig: *EmbedTestRig, shown: *[vault_mod.recovery_key_display_len]u8) !void {
    var output: [8192]u8 = undefined;
    try shownKeyFrom(try issueRecoveryKey(&rig.app, &output), shown);
    var buf: [128]u8 = undefined;
    _ = try handleEncryptionSaveRecoveryKey(@ptrCast(&rig.app), testInvocation("t-key", "encryption.saveRecoveryKey", try recoveryPayload(&buf, shown)), &output);
}

const finish_securing = testInvocation("t-scrub", "encryption.scrub", "{}");
const first_entry = "WHERE id = (SELECT min(id) FROM journal_entry);";
/// Changes one character inside a stored body. It still looks like ciphertext,
/// and no key opens it.
const damage_first_body = "UPDATE journal_entry SET body = substr(body, 1, 40) || CASE substr(body, 41, 1) WHEN 'A' THEN 'B' ELSE 'A' END || substr(body, 42) " ++ first_entry;
const drop_password_slot = "DELETE FROM app_setting WHERE key IN ('enc.kdf', 'enc.wrapped_key');";

/// Put the plain text back for one entry, as the walk that removes encryption
/// does before it gets to the next one.
fn decryptEntry(rig: *EmbedTestRig, id: i64) !void {
    const allocator = std.testing.allocator;
    var rows = journal.KvRows.init(allocator);
    defer rows.deinit();
    const read = rig.app.store.db.query("SELECT title AS key, body AS value FROM journal_entry WHERE id = ?1;", &.{.{ .integer = id }}, &rows, journal.KvRows.collect);
    if (read != .ok or rows.rows.items.len != 1) return error.SqliteQueryFailed;
    const title = try rig.app.vault.decryptField(allocator, vault_mod.aad_entry_title, rows.rows.items[0].key);
    defer allocator.free(title);
    const body = try rig.app.vault.decryptField(allocator, vault_mod.aad_entry_body, rows.rows.items[0].value);
    defer allocator.free(body);
    const write = rig.app.store.db.exec(&.{.{
        .sql = "UPDATE journal_entry SET title = ?1, body = ?2 WHERE id = ?3;",
        .params = &.{ .{ .text = title }, .{ .text = body }, .{ .integer = id } },
    }});
    if (write != .ok) return error.SqliteWriteFailed;
}

/// A chat with one message, so a journal has more than entries to encrypt.
fn insertMadeUpChat(rig: *EmbedTestRig) !void {
    try runSql(rig, "INSERT INTO chat_conversation (id, title, events) VALUES (1, 'Made-up chat', '[]');");
    try runSql(rig, "INSERT INTO chat_event (conversation_id, seq, event) VALUES (1, 0, '{\"type\":\"made-up\"}');");
}

/// Decrypt what the walk that removes encryption gets to first: every entry and
/// every chat title. The chat's message stays encrypted.
fn decryptUpToChatMessages(rig: *EmbedTestRig) !void {
    for (1..4) |id| try decryptEntry(rig, @intCast(id));
    try runSql(rig, "UPDATE chat_conversation SET title = 'Made-up chat';");
    try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM chat_event WHERE substr(event, 1, 8) = 'sage:v1:';"));
}

test "a long first entry does not stop the launch when the key slots are gone" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    // Encrypted, this body is larger than the longest row a query returns.
    try runSql(&rig, "UPDATE journal_entry SET body = replace(hex(zeroblob(110000)), '00', 'ab') " ++ first_entry);
    try encryptWithPassword(&rig);
    try runSql(&rig, "DELETE FROM app_setting WHERE key = 'enc.wrapped_key';");
    try rig.relaunch();
    try std.testing.expect(rig.app.vault.enabled);
}

test "one field that is not ciphertext any more does not turn encryption off" {
    for ([_]bool{ false, true }) |recovery_slot| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        try encryptWithPassword(&rig);
        var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
        if (recovery_slot) try addRecoveryKey(&rig, &shown);
        try runSql(&rig, "DELETE FROM app_setting WHERE key IN ('enc.enabled', 'enc.kdf', 'enc.wrapped_key');");
        // Someone typed after the ciphertext that an older Sage showed as text.
        try runSql(&rig, "UPDATE journal_entry SET body = body || ' my own words' " ++ first_entry);
        try rig.relaunch();
        try std.testing.expect(rig.app.vault.enabled);
    }
}

test "words typed after ciphertext do not keep the journal from opening" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    try encryptWithPassword(&rig);
    try runSql(&rig, "DELETE FROM app_setting WHERE key = 'enc.enabled';");
    try runSql(&rig, "UPDATE journal_entry SET title = title || ' my own words' " ++ first_entry);

    try rig.relaunch();
    try markRewriteForPlaintext(&rig.app);
    try std.testing.expect(isSecuring(&rig.app));
    var output: [8192]u8 = undefined;
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "my own words") != null);
}

const remove_encryption = testInvocation("t-off", "encryption.disable", "{\"password\":\"correct horse\"}");

test "with no key slot, a walk cut short goes on after the next Touch ID unlock" {
    // Sage quit after the first entry, with only a chat message left to
    // decrypt, or while it was encrypting.
    const Walk = enum { removing, removing_chats, encrypting };
    for (std.enums.values(Walk)) |walk| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        try insertMadeUpChat(&rig);
        _ = try encryptWithPasswordAndTouchId(&rig);
        try runSql(&rig, drop_password_slot);
        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        if (walk == .encrypting) try rig.app.vault.setRewritePending(true) else try rig.app.vault.beginDisable();
        if (walk == .removing_chats) try decryptUpToChatMessages(&rig) else try decryptEntry(&rig, 1);

        // The Keychain copy is the last one of the key, so the launch keeps it.
        try rig.relaunch();
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        var output: [8192]u8 = undefined;
        _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
        try std.testing.expect(!isSecuring(&rig.app));
        try std.testing.expectEqual(walk == .encrypting, rig.app.vault.enabled);
        try std.testing.expectEqual(walk == .encrypting, try rig.app.store.hasEncryptedField());
        try std.testing.expectEqual(walk != .encrypting, try rig.app.store.hasPlaintextProtectedFields());
        try std.testing.expectEqual(@as(i64, if (walk == .encrypting) 0 else 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM chat_event WHERE event = '{\"type\":\"made-up\"}';"));
        const list = try handleList(@ptrCast(&rig.app), list_entries, &output);
        try std.testing.expect(std.mem.indexOf(u8, list, "Morning walk") != null);
        try std.testing.expect(std.mem.indexOf(u8, list, vault_mod.field_prefix) == null);
    }
}

test "with no key slot and no good Touch ID copy, a journal with plain text in it opens as before" {
    for ([_]bool{ false, true }) |wrong_copy| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        const data_key = try encryptWithPasswordAndTouchId(&rig);
        try runSql(&rig, drop_password_slot);
        try rig.app.vault.beginDisable();
        try decryptEntry(&rig, 1);
        try std.testing.expect(keychain.deleteKey(rig.app.app_id));
        if (wrong_copy) {
            // The launch cannot tell that the copy is wrong. Touch ID can, and
            // it deletes the copy, so the launch after that is as before.
            var wrong = data_key;
            wrong[0] +%= 1;
            try std.testing.expect(keychain.storeKey(rig.app.app_id, &wrong) != null);
            try rig.relaunch();
            try unlockWithTouchId(&rig);
            try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Restore your journal from a backup.");
        }

        try rig.relaunch();
        try std.testing.expect(!rig.app.vault.enabled);
        var output: [8192]u8 = undefined;
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
    }
}

test "a damaged field ends a removal with encryption on, and the entries still open" {
    for ([_]bool{ true, false }) |password_slot| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        _ = try encryptWithPasswordAndTouchId(&rig);
        if (!password_slot) try runSql(&rig, drop_password_slot);
        // The first entry is decrypted before the walk gets to this one.
        try runSql(&rig, "UPDATE journal_entry SET body = substr(body, 1, 40) || CASE substr(body, 41, 1) WHEN 'A' THEN 'B' ELSE 'A' END || substr(body, 42) WHERE id = 2;");
        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        try expectFailedResponse(try rig.callNow(handleEncryptionDisable, remove_encryption), "CorruptField");

        try rig.relaunch();
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        var output: [8192]u8 = undefined;
        // The page says that encryption is still on.
        const reply = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
        try std.testing.expectEqualStrings("{\"ok\":true,\"encryptionKept\":true}", reply);
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expect(!isSecuring(&rig.app));
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
        const list = try handleList(@ptrCast(&rig.app), list_entries, &output);
        try std.testing.expect(std.mem.indexOf(u8, list, "Morning walk") != null);
        try std.testing.expect(std.mem.indexOf(u8, list, vault_mod.field_prefix) == null);

        // Nothing is owed any more, and the journal opens again.
        try rig.relaunch();
        try std.testing.expect(!isSecuring(&rig.app));
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);

        // The damaged text is a field like any other now, so the next removal
        // finishes.
        try expectOkResponse(try rig.callNow(handleEncryptionDisable, remove_encryption));
        try std.testing.expect(!rig.app.vault.enabled);
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
    }
}

test "a request to turn encryption off ends when an unreleased build kept encryption on" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    try encryptWithPassword(&rig);
    try rig.app.vault.beginDisable();
    // An unreleased build from before the request was sealed encrypts the rows
    // again, clears this flag, and leaves the request it does not know.
    try setSettingRow(&rig, "enc.rewrite_pending", "false");

    try rig.relaunch();
    var output: [8192]u8 = undefined;
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(!isSecuring(&rig.app));
    try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
    try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows("SELECT count(*) AS n FROM app_setting WHERE key = 'enc.disable_pending';"));
}

test "an encrypted journal with no lock settings locks again after the recovery key opened it" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer ollama.unload_after_request.store(false, .release);
    try encryptWithPassword(&rig);
    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try addRecoveryKey(&rig, &shown);
    try runSql(&rig, "DELETE FROM app_setting WHERE key LIKE 'lock.%';");
    try rig.relaunch();
    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &shown)), &output);

    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expect(!rig.app.lock.recovered);
}

test "the password opens an encrypted journal whose password hash is missing or is not a hash" {
    for ([_][]const u8{
        "DELETE FROM app_setting WHERE key = 'lock.password_hash';",
        "UPDATE app_setting SET value = '' WHERE key = 'lock.password_hash';",
        "UPDATE app_setting SET value = 'x' WHERE key = 'lock.password_hash';",
        // Cut off before the salt, one letter that is not base64, and a hash
        // that is too long.
        "UPDATE app_setting SET value = substr(value, 1, 20) WHERE key = 'lock.password_hash';",
        "UPDATE app_setting SET value = substr(value, 1, length(value) - 1) || '!' WHERE key = 'lock.password_hash';",
        "UPDATE app_setting SET value = value || replace(hex(zeroblob(60)), '0', 'A') WHERE key = 'lock.password_hash';",
    }) |edit| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        try encryptWithPassword(&rig);
        try runSql(&rig, edit);
        try rig.relaunch();

        // The lock screen asks for the password.
        var output: [8192]u8 = undefined;
        const status = testInvocation("t-status", "lock.status", "{}");
        try std.testing.expect(std.mem.indexOf(u8, try handleLockStatus(@ptrCast(&rig.app), status, &output), "\"passwordSet\":true") != null);

        // Wrong guesses count and wait as they do with a hash.
        const wrong = testInvocation("t-wrong", "lock.unlock", "{\"password\":\"wrong horse\"}");
        for (0..5) |_| try std.testing.expectError(error.WrongPassword, handleLockUnlock(@ptrCast(&rig.app), wrong, &output));
        try std.testing.expectError(error.TooManyAttempts, handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output));
        try std.testing.expect(!rig.app.lock.unlocked);

        rig.app.lock.clearFailures();
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);

        // The hash is back, so the next launch is an ordinary one.
        try rig.relaunch();
        try std.testing.expect(rig.app.lock.password_set);
        try std.testing.expectError(error.WrongPassword, handleLockUnlock(@ptrCast(&rig.app), wrong, &output));
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
    }
}

test "a password hash that is well formed and does not match still decides" {
    // One character changed, and the hash of another password.
    for ([_]bool{ false, true }) |other_password| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        try encryptWithPassword(&rig);
        if (other_password) {
            try rig.app.lock.saveHash("battery staple");
        } else {
            try runSql(&rig, "UPDATE app_setting SET value = substr(value, 1, length(value) - 6) || CASE substr(value, length(value) - 5, 1) WHEN 'A' THEN 'B' ELSE 'A' END || substr(value, length(value) - 4) WHERE key = 'lock.password_hash';");
        }
        try rig.relaunch();
        var output: [8192]u8 = undefined;
        try std.testing.expect(rig.app.vault.passwordOpensSlot("correct horse"));
        try std.testing.expectError(error.WrongPassword, handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output));
        try std.testing.expect(!rig.app.lock.unlocked);
    }
}

test "with encryption off, a password hash that is not a hash keeps the lock on" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try setSettingRow(&rig, "lock.password_hash", "x");
    try rig.relaunch();
    try std.testing.expectError(error.InvalidEncoding, handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output));
    try std.testing.expect(!rig.app.lock.unlocked);
}

test "a successful scrub does not vacuum again on the next launch" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.scrub_pending);

    try rig.relaunch();
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(!rig.app.scrub_pending);

    const status_inv = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "lock.status", .payload = "{}" },
        .source = .{},
    };
    const status = try handleLockStatus(@ptrCast(&rig.app), status_inv, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"securing\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"scrubbing\":false") != null);
}

test "journal commands refuse while a rewrite or scrub is pending" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-list", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    const export_invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-export-securing", .command = "journal.export", .payload = "{\"destDir\":\"/tmp\"}" },
        .source = .{},
    };
    try markRewritePending(&rig.app, true);
    try std.testing.expectError(error.Securing, handleList(@ptrCast(&rig.app), list, &output));
    try std.testing.expectError(error.Securing, handleExport(@ptrCast(&rig.app), export_invocation, &output));
    const get_instructions = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-agent-get", .command = "agent.instructions.get", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Securing, handleAgentInstructionsGet(@ptrCast(&rig.app), get_instructions, &output));
    const save_instructions = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-agent-save", .command = "agent.instructions.save", .payload = "{\"user\":\"x\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Securing, handleAgentInstructionsSave(@ptrCast(&rig.app), save_instructions, &output));
    try markRewritePending(&rig.app, false);

    try markScrubPending(&rig.app, true);
    try std.testing.expectError(error.Securing, handleList(@ptrCast(&rig.app), list, &output));
    try std.testing.expectError(error.Securing, handleExport(@ptrCast(&rig.app), export_invocation, &output));

    const generate = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-gen", .command = "embeddings.generate", .payload = "{\"id\":1}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), generate, rig.responder());
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is securing your journal.") != null);
}

test "agent get_entry refuses while securing" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try markScrubPending(&rig.app, true);

    const io = std.testing.io;
    rig.app.agent.io = io;
    const bind = try std.Io.net.IpAddress.parseIp4("127.0.0.1", 0);
    var listener = try std.Io.net.IpAddress.listen(&bind, io, .{ .reuse_address = true });
    defer listener.deinit(io);
    const port = listener.socket.address.getPort();
    const client_addr = try std.Io.net.IpAddress.parseIp4("127.0.0.1", port);
    const client = try std.Io.net.IpAddress.connect(&client_addr, io, .{ .mode = .stream, .protocol = .tcp });
    defer client.close(io);
    const server_stream = try listener.accept(io);

    const job = try std.testing.allocator.create(agent_server.Job);
    job.* = .{ .kind = .get_entry, .stream = server_stream, .entry_id = 1 };
    completeAgentJob(&rig.app, job);

    var response: std.ArrayList(u8) = .empty;
    defer response.deinit(std.testing.allocator);
    var reader_buf: [256]u8 = undefined;
    var dest: [256]u8 = undefined;
    var reader = client.reader(io, &reader_buf);
    while (true) {
        const n = reader.interface.readSliceShort(&dest) catch break;
        if (n == 0) break;
        try response.appendSlice(std.testing.allocator, dest[0..n]);
    }
    try std.testing.expect(std.mem.indexOf(u8, response.items, "409") != null);
    try std.testing.expect(std.mem.indexOf(u8, response.items, "\"error\":\"locked\"") != null);
}

/// Runs `job` through `completeAgentJob` on a loopback connection and returns
/// what the client read. The job's own stream is replaced. The caller frees
/// the reply.
fn agentReply(app: *App, job: agent_server.Job) ![]u8 {
    const io = std.testing.io;
    app.agent.io = io;
    const bind = try std.Io.net.IpAddress.parseIp4("127.0.0.1", 0);
    var listener = try std.Io.net.IpAddress.listen(&bind, io, .{ .reuse_address = true });
    defer listener.deinit(io);
    const port = listener.socket.address.getPort();
    const client_addr = try std.Io.net.IpAddress.parseIp4("127.0.0.1", port);
    const client = try std.Io.net.IpAddress.connect(&client_addr, io, .{ .mode = .stream, .protocol = .tcp });
    defer client.close(io);
    const server_stream = try listener.accept(io);

    const owned = try std.testing.allocator.create(agent_server.Job);
    owned.* = job;
    owned.stream = server_stream;
    completeAgentJob(app, owned);

    var response: std.ArrayList(u8) = .empty;
    errdefer response.deinit(std.testing.allocator);
    var reader_buf: [256]u8 = undefined;
    var dest: [256]u8 = undefined;
    var reader = client.reader(io, &reader_buf);
    while (true) {
        const n = reader.interface.readSliceShort(&dest) catch break;
        if (n == 0) break;
        try response.appendSlice(std.testing.allocator, dest[0..n]);
    }
    return response.toOwnedSlice(std.testing.allocator);
}

test "a journal or chat search that could not embed its query answers by words and says so" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    // Ollama is not running, so the query has no vector.
    const entries = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .journal,
        .query = try std.testing.allocator.dupe(u8, "the crows"),
        .err = error.OllamaNotRunning,
    });
    defer std.testing.allocator.free(entries);
    try std.testing.expect(std.mem.indexOf(u8, entries, "200 OK") != null);
    try std.testing.expect(std.mem.indexOf(u8, entries, "\"id\":1,\"title\":\"Morning walk\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, entries, "\"keywordOnly\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, entries, "embed_failed") == null);

    // The model is not pulled, which is a different error with the same answer.
    const missing = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .journal,
        .query = try std.testing.allocator.dupe(u8, "fog"),
        .err = error.ModelNotPulled,
    });
    defer std.testing.allocator.free(missing);
    try std.testing.expect(std.mem.indexOf(u8, missing, "\"id\":1,") != null);
    try std.testing.expect(std.mem.indexOf(u8, missing, "\"keywordOnly\":true") != null);

    const chats = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .chats,
        .query = try std.testing.allocator.dupe(u8, "lisbon"),
        .err = error.OllamaTimeout,
    });
    defer std.testing.allocator.free(chats);
    try std.testing.expect(std.mem.indexOf(u8, chats, "200 OK") != null);
    try std.testing.expect(std.mem.indexOf(u8, chats, "{\"hits\":[],\"matched\":0,\"belowCutoff\":0,\"unreadable\":0,\"unindexed\":0,\"keywordOnly\":true}") != null);
}

test "a search with a vector is not keyword only" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const vectors = try std.testing.allocator.alloc([]f32, 1);
    vectors[0] = try std.testing.allocator.dupe(f32, &.{ 1, 0, 0 });
    const reply = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .journal,
        .query = try std.testing.allocator.dupe(u8, "the crows"),
        .vectors = vectors,
    });
    defer std.testing.allocator.free(reply);
    try std.testing.expect(std.mem.indexOf(u8, reply, "200 OK") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "\"id\":1,") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "keywordOnly") == null);
}

test "a search that could not embed its query still refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try markScrubPending(&rig.app, true);
    const reply = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .journal,
        .query = try std.testing.allocator.dupe(u8, "crows"),
        .err = error.OllamaNotRunning,
    });
    defer std.testing.allocator.free(reply);
    try std.testing.expect(std.mem.indexOf(u8, reply, "409") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "\"error\":\"locked\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "keywordOnly") == null);
}

test "encryption.enable reports ok when only the file rebuild fails" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.store.fail_next_scrub = true;

    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    const json = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", json);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(!rig.app.rewrite_pending);
    try std.testing.expect(rig.app.scrub_pending);

    const status_inv = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "lock.status", .payload = "{}" },
        .source = .{},
    };
    const status = try handleLockStatus(@ptrCast(&rig.app), status_inv, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"scrubbing\":true") != null);

    const list = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-list", .command = "journal.list", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Securing, handleList(@ptrCast(&rig.app), list, &output));

    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-scrub", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    const scrubbed = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);
    try std.testing.expectEqualStrings("{\"ok\":true}", scrubbed);
    try std.testing.expect(!rig.app.scrub_pending);
    const listed = try handleList(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, listed, "Morning walk") != null);
}

test "a failed rebuild after a password change stays pending and still reports ok" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    // Encryption on and the file already rebuilt, so the only rebuild under
    // test is the one the password change owes.
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-enc-on", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(!rig.app.scrub_pending);

    rig.app.store.fail_next_scrub = true;
    const change = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pw", .command = "lock.setPassword", .payload = "{\"current\":\"correct horse\",\"next\":\"another horse\"}" },
        .source = .{},
    };
    // The new password is saved, so a failed rebuild is not a failed change.
    try expectOkResponse(try rig.callNow(handleLockSetPassword, change));
    try std.testing.expect(rig.app.vault.scrub_pending);
    try std.testing.expect(rig.app.scrub_pending);

    const status_inv = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status", .command = "lock.status", .payload = "{}" },
        .source = .{},
    };
    const status = try handleLockStatus(@ptrCast(&rig.app), status_inv, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"scrubbing\":true") != null);

    // The securing screen retries through `encryption.scrub`.
    const scrub = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-scrub", .command = "encryption.scrub", .payload = "{}" },
        .source = .{},
    };
    _ = try handleEncryptionScrub(@ptrCast(&rig.app), scrub, &output);
    try std.testing.expect(!rig.app.vault.scrub_pending);
    try std.testing.expect(!rig.app.scrub_pending);

    const status_after = try handleLockStatus(@ptrCast(&rig.app), status_inv, &output);
    try std.testing.expect(std.mem.indexOf(u8, status_after, "\"scrubbing\":false") != null);
}

test "chat.agent refuses while locked with encryption on" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    const enable = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-agent-enc", .command = "encryption.enable", .payload = "{\"password\":\"correct horse\"}" },
        .source = .{},
    };
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), enable, &output);
    rig.app.lock.unlocked = false;

    const locked = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-agent-locked", .command = "chat.agent", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleChatAgent(@ptrCast(&rig.app), locked, &output));
}

test "chat.agentToken refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const locked = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-token-locked", .command = "chat.agentToken", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleChatAgentToken(@ptrCast(&rig.app), locked, &output));
}

test "chat.agentToken gives the token to the page only in dev" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.memory_mode_ready = true;
    rig.app.agent.started = true;
    defer rig.app.agent.started = false;
    rig.app.agent.token_hex = @splat('a');

    const token = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-token-packaged", .command = "chat.agentToken", .payload = "{}" },
        .source = .{},
    };
    var output: [256]u8 = undefined;
    // `make dev`: the agent runs apart from Sage.
    try std.testing.expectEqualStrings("{\"token\":\"" ++ "a" ** agent_server.token_hex_len ++ "\",\"listening\":true}", try handleChatAgentToken(@ptrCast(&rig.app), token, &output));

    // Packaged, and no child holds the port, even if the last status was ready.
    rig.app.eve.packaged = true;
    for ([_]eve_sidecar.Kind{ .down, .port_busy, .starting, .ready }) |kind| {
        rig.app.eve.kind = kind;
        try std.testing.expectEqualStrings("{\"token\":\"\",\"listening\":false}", try handleChatAgentToken(@ptrCast(&rig.app), token, &output));
    }
}

test "chat.request sends nothing while locked, in dev, or without Sage's own Chat server" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.memory_mode_ready = true;
    rig.app.agent.started = true;
    defer rig.app.agent.started = false;

    const request = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-chat-request", .command = "chat.request", .payload = "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/health\"}" },
        .source = .{},
    };
    const cancel = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-chat-cancel", .command = "chat.requestCancel", .payload = "{\"id\":\"r-1\"}" },
        .source = .{},
    };
    var output: [256]u8 = undefined;
    try std.testing.expectError(error.ChatNotListening, handleChatRequest(@ptrCast(&rig.app), request, &output));
    rig.app.eve.packaged = true;
    rig.app.eve.kind = .ready;
    try std.testing.expectError(error.ChatNotListening, handleChatRequest(@ptrCast(&rig.app), request, &output));

    rig.app.lock.unlocked = false;
    try std.testing.expectError(error.Locked, handleChatRequest(@ptrCast(&rig.app), request, &output));
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleChatRequestCancel(@ptrCast(&rig.app), cancel, &output));
    try std.testing.expectEqual(@as(usize, 0), rig.app.chat_relay.requests.items.len);
}

fn dropChatEvent(_: *anyopaque, _: []const u8, _: []const u8) void {}

test "a new page's chat.requestCancel stops every request the old page left open" {
    const io = std.testing.io;
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    // A Chat server that takes connections and never answers, as an idle stream.
    const bind = try std.Io.net.IpAddress.parseIp4(eve_sidecar.host, 0);
    var listener = try std.Io.net.IpAddress.listen(&bind, io, .{});
    defer listener.deinit(io);
    const token: [agent_server.token_hex_len]u8 = @splat('a');
    const own: i32 = @intCast(std.c.getpid());
    const relay = &rig.app.chat_relay;
    for ([_][]const u8{ "old-1", "old-2" }) |id| {
        var payload_buf: [128]u8 = undefined;
        const payload = try std.fmt.bufPrint(&payload_buf, "{{\"id\":\"{s}\",\"method\":\"GET\",\"path\":\"/eve/v1/health\"}}", .{id});
        try relay.start(payload, &token, own, listener.socket.address.getPort());
    }

    var output: [256]u8 = undefined;
    const nothing = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-cancel-nothing", .command = "chat.requestCancel", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.InvalidRequest, handleChatRequestCancel(@ptrCast(&rig.app), nothing, &output));
    try std.testing.expectEqual(@as(usize, 2), relay.requests.items.len);

    const all = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-cancel-all", .command = "chat.requestCancel", .payload = "{\"all\":true}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleChatRequestCancel(@ptrCast(&rig.app), all, &output));
    var waited: usize = 0;
    while (relay.requests.items.len > 0) : (waited += 1) {
        if (waited > 1000) return error.TestTimedOut;
        relay.drain(.{ .context = &rig, .emit_fn = dropChatEvent });
        try std.Io.sleep(io, .fromMilliseconds(5), .awake);
    }
}

test "chat.agent refuses while locked with encryption off" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const locked = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-agent-enc-off", .command = "chat.agent", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleChatAgent(@ptrCast(&rig.app), locked, &output));
}

test "system.hardware and Ollama commands refuse while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const hardware = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-hw-locked", .command = "system.hardware", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleSystemHardware(@ptrCast(&rig.app), hardware, &output));

    const pulls = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pulls-locked", .command = "ollama.pulls", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleOllamaPulls(@ptrCast(&rig.app), pulls, &output));

    const pull_cancel = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-cancel-locked", .command = "ollama.pullCancel", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleOllamaPullCancel(@ptrCast(&rig.app), pull_cancel, &output));

    const pull = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-pull-locked", .command = "ollama.pull", .payload = "{\"name\":\"qwen3:8b\"}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleOllamaPull(@ptrCast(&rig.app), pull, &output));
}

test "embeddings.status refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-status-locked", .command = "embeddings.status", .payload = "{}" },
        .source = .{},
    };
    try handleEmbeddingsStatus(@ptrCast(&rig.app), invocation, rig.responder());

    // The refusal is immediate — no worker, no wake.
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is locked.") != null);
    try std.testing.expectEqual(@as(u32, 0), rig.probe.wakes.load(.acquire));
}

test "ollama.models refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-models-locked", .command = "ollama.models", .payload = "{}" },
        .source = .{},
    };
    try handleOllamaModels(@ptrCast(&rig.app), invocation, rig.responder());

    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is locked.") != null);
    try std.testing.expectEqual(@as(u32, 0), rig.probe.wakes.load(.acquire));
}

test "ollama.start refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-start-locked", .command = "ollama.start", .payload = "{}" },
        .source = .{},
    };
    try handleOllamaStart(@ptrCast(&rig.app), invocation, rig.responder());

    // The refusal is immediate — no worker, no wake, no launch.
    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is locked.") != null);
    try std.testing.expectEqual(@as(u32, 0), rig.probe.wakes.load(.acquire));
}

test "ollama.delete refuses while locked before checking the name" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-del-locked", .command = "ollama.delete", .payload = "{\"name\":\"qwen3:8b\"}" },
        .source = .{},
    };
    try handleOllamaDelete(@ptrCast(&rig.app), invocation, rig.responder());

    try std.testing.expect(rig.capture.done.load(.acquire));
    const response = rig.capture.body();
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, response, "Sage is locked.") != null);
    try std.testing.expectEqual(@as(u32, 0), rig.probe.wakes.load(.acquire));
}

test "packaged Chat waits for unlock and completed encryption work at launch" {
    // Lock on: the lock screen is up and Chat stays down.
    try std.testing.expect(!packagedChatStartsAtLaunch(true, false, false));
    // Lock off starts Chat only when no encryption work is pending.
    try std.testing.expect(packagedChatStartsAtLaunch(true, true, false));
    try std.testing.expect(!packagedChatStartsAtLaunch(true, true, true));
    // `make dev`: `eve.start` returns at once when the app is not packaged.
    try std.testing.expect(!packagedChatStartsAtLaunch(false, true, false));
}

// --- Touch ID without a password: the recovery key ---

fn testInvocation(id: []const u8, command: []const u8, payload: []const u8) native_sdk.bridge.Invocation {
    return .{ .request = .{ .id = id, .command = command, .payload = payload }, .source = .{} };
}

/// The key as the dialog shows it, read back out of a reply.
fn shownKeyFrom(body: []const u8, out: *[vault_mod.recovery_key_display_len]u8) !void {
    const marker = "\"recoveryKey\":\"";
    const at = std.mem.indexOf(u8, body, marker) orelse return error.NoRecoveryKey;
    @memcpy(out, body[at + marker.len ..][0..out.len]);
}

/// Turn Touch ID on and encrypt with no password, the way Settings does: a key
/// is issued, typed back, and sent to `encryption.enable`. The system sheet
/// that normally guards the issue is skipped, since a test cannot answer it.
fn encryptWithTouchIdOnly(rig: *EmbedTestRig, shown: *[vault_mod.recovery_key_display_len]u8) !void {
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setTouchId("{\"enabled\":true}", false, &output);
    const issued = try issueRecoveryKey(&rig.app, &output);
    try shownKeyFrom(issued, shown);
    var payload_buf: [128]u8 = undefined;
    const payload = try std.fmt.bufPrint(&payload_buf, "{{\"recoveryKey\":\"{s}\"}}", .{shown});
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-touch-enc", "encryption.enable", payload), &output);
}

fn recoveryPayload(buf: []u8, key: []const u8) ![]const u8 {
    return std.fmt.bufPrint(buf, "{{\"recoveryKey\":\"{s}\"}}", .{key});
}

test "encryption.enable with Touch ID alone wraps the journal key with the recovery key" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var output: [8192]u8 = undefined;
    // Neither a password nor Touch ID: nothing can open the journal later.
    try std.testing.expectError(error.PasswordRequired, handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-none", "encryption.enable", "{}"), &output));

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);

    try std.testing.expect(rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.hasRecoverySlot());
    try std.testing.expect(!rig.app.vault.hasPasswordSlot());
    try std.testing.expect(!rig.app.lock.password_set);
    try std.testing.expect(rig.app.recovery_candidate == null);
    try std.testing.expect(!rig.app.rewrite_pending and !rig.app.scrub_pending);
    try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());

    const list = testInvocation("t-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Morning walk") != null);
    const status = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"encrypted\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"recoveryKeySet\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"passwordSet\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"touchIdEnabled\":true") != null);
}

test "encryption.enable with Touch ID alone refuses a key Sage did not issue" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setTouchId("{\"enabled\":true}", false, &output);
    var buf: [128]u8 = undefined;

    try std.testing.expectError(error.InvalidRequest, handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-a", "encryption.enable", "{}"), &output));
    // Well formed, but Sage never issued it, so the web view cannot pick a weak one.
    const chosen = try recoveryPayload(&buf, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA");
    try std.testing.expectError(error.RecoveryKeyRequired, handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-b", "encryption.enable", chosen), &output));

    _ = try issueRecoveryKey(&rig.app, &output);
    try std.testing.expectError(error.RecoveryKeyMismatch, handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-c", "encryption.enable", chosen), &output));
    const malformed = try recoveryPayload(&buf, "not a key");
    try std.testing.expectError(error.InvalidRecoveryKey, handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-d", "encryption.enable", malformed), &output));
    try std.testing.expect(!rig.app.vault.enabled);
    try std.testing.expect(rig.app.vault.dataKey() == null);
}

test "after a relaunch the recovery key unlocks and owes a new key" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.dataKey() == null);

    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    // There is no password to unlock with.
    try std.testing.expectError(error.NoPasswordSet, handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-pw", "lock.unlock", "{\"password\":\"correct horse\"}"), &output));

    // A wrong key is a guess and counts. Text that is not shaped like a key is
    // a typo and does not.
    const wrong = try recoveryPayload(&buf, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA");
    try std.testing.expectError(error.WrongRecoveryKey, handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-w", "lock.unlockRecoveryKey", wrong), &output));
    try std.testing.expectEqual(@as(u32, 1), rig.app.lock.failed_attempts);
    var typo_buf: [128]u8 = undefined;
    const typo = try recoveryPayload(&typo_buf, "AAAA-AAAA");
    try std.testing.expectError(error.InvalidRecoveryKey, handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-t", "lock.unlockRecoveryKey", typo), &output));
    try std.testing.expectEqual(@as(u32, 1), rig.app.lock.failed_attempts);
    try std.testing.expect(!rig.app.lock.unlocked);

    // The right key, typed the way someone copies it off paper.
    var lowered: [vault_mod.recovery_key_display_len]u8 = undefined;
    _ = std.ascii.lowerString(&lowered, &shown);
    const right = try recoveryPayload(&buf, &lowered);
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-r", "lock.unlockRecoveryKey", right), &output));
    try std.testing.expect(rig.app.lock.unlocked);
    try std.testing.expect(rig.app.lock.recovered);
    try std.testing.expect(rig.app.vault.dataKey() != null);
    try std.testing.expectEqual(@as(u32, 0), rig.app.lock.failed_attempts);
    const list = testInvocation("t-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Morning walk") != null);
    const recovered_status = try handleLockStatus(@ptrCast(&rig.app), list, &output);
    try std.testing.expect(std.mem.indexOf(u8, recovered_status, "\"recoveryKeyRotate\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, recovered_status, "\"recoveredSession\":true") != null);

    // The debt survives quitting before the new key is saved.
    try rig.relaunch();
    try std.testing.expect(rig.app.vault.recovery_rotate);
    try std.testing.expect(!rig.app.lock.recovered);
}

test "wrong recovery keys start the same wait as wrong passwords" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    try rig.relaunch();

    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    var right_buf: [128]u8 = undefined;
    const wrong = testInvocation("t-w", "lock.unlockRecoveryKey", try recoveryPayload(&buf, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA"));
    const right = testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&right_buf, &shown));
    rig.app.lock.clock_ms = 1_000_000;
    for (0..5) |_| {
        try std.testing.expectError(error.WrongRecoveryKey, handleLockUnlockRecoveryKey(@ptrCast(&rig.app), wrong, &output));
    }
    // Inside the wait even the right key is turned away, without being tried.
    try std.testing.expectError(error.TooManyAttempts, handleLockUnlockRecoveryKey(@ptrCast(&rig.app), right, &output));
    try std.testing.expect(!rig.app.lock.unlocked);
    rig.app.lock.clock_ms = 1_000_000 + 5_000;
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), right, &output);
    try std.testing.expect(rig.app.lock.unlocked);
}

test "a new recovery key replaces the old one and the old one stops working" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);
    try std.testing.expect(!rig.app.vault.hasRecoverySlot());

    // The password is the proof.
    try expectFailedResponse(try rig.callNow(handleEncryptionNewRecoveryKey, testInvocation("t-np", "encryption.newRecoveryKey", "{\"password\":\"wrong\"}")), "WrongPassword");
    try expectFailedResponse(try rig.callNow(handleEncryptionNewRecoveryKey, testInvocation("t-np", "encryption.newRecoveryKey", "{}")), "CurrentPasswordRequired");
    try std.testing.expect(rig.app.recovery_candidate == null);

    var first: [vault_mod.recovery_key_display_len]u8 = undefined;
    var second: [vault_mod.recovery_key_display_len]u8 = undefined;
    var buf: [128]u8 = undefined;
    for ([_]*[vault_mod.recovery_key_display_len]u8{ &first, &second }) |slot| {
        const body = try rig.callNow(handleEncryptionNewRecoveryKey, testInvocation("t-new", "encryption.newRecoveryKey", "{\"password\":\"correct horse\"}"));
        try shownKeyFrom(body, slot);
        // A different well-formed key is not the one that was shown.
        try std.testing.expectError(error.RecoveryKeyMismatch, handleEncryptionSaveRecoveryKey(@ptrCast(&rig.app), testInvocation("t-bad", "encryption.saveRecoveryKey", try recoveryPayload(&buf, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA")), &output));
        _ = try handleEncryptionSaveRecoveryKey(@ptrCast(&rig.app), testInvocation("t-save", "encryption.saveRecoveryKey", try recoveryPayload(&buf, slot)), &output);
        try std.testing.expect(rig.app.vault.hasRecoverySlot());
        try std.testing.expect(rig.app.recovery_candidate == null);
        // The rebuild that drops the old wrap ran.
        try std.testing.expect(!rig.app.scrub_pending);
        // A key can be saved once.
        try std.testing.expectError(error.RecoveryKeyRequired, handleEncryptionSaveRecoveryKey(@ptrCast(&rig.app), testInvocation("t-again", "encryption.saveRecoveryKey", try recoveryPayload(&buf, slot)), &output));
    }
    try std.testing.expect(!std.mem.eql(u8, &first, &second));

    try rig.relaunch();
    try std.testing.expectError(error.WrongRecoveryKey, handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-old", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &first)), &output));
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-new", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &second)), &output);
    try std.testing.expect(rig.app.lock.unlocked);
    // The password still works beside the recovery key.
    try rig.relaunch();
    _ = try handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-pw", "lock.unlock", "{\"password\":\"correct horse\"}"), &output);
    try std.testing.expect(rig.app.lock.unlocked);
}

test "removing the password leaves Touch ID and the recovery key, and a recovered owner can set a new one" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try rig.app.lock.setTouchId("{\"enabled\":true,\"password\":\"correct horse\"}", false, &output);
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);

    // An encrypted journal needs a recovery key before the password can go.
    try std.testing.expectError(error.RecoveryKeyRequired, handleLockRemovePassword(@ptrCast(&rig.app), testInvocation("t-rm", "lock.removePassword", "{\"password\":\"correct horse\"}"), &output));
    try std.testing.expect(rig.app.lock.password_set);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try shownKeyFrom(try rig.callNow(handleEncryptionNewRecoveryKey, testInvocation("t-new", "encryption.newRecoveryKey", "{\"password\":\"correct horse\"}")), &shown);
    var payload_buf: [256]u8 = undefined;
    const wrong_password = try std.fmt.bufPrint(&payload_buf, "{{\"password\":\"wrong\",\"recoveryKey\":\"{s}\"}}", .{shown});
    try std.testing.expectError(error.WrongPassword, handleLockRemovePassword(@ptrCast(&rig.app), testInvocation("t-rm", "lock.removePassword", wrong_password), &output));
    try std.testing.expect(rig.app.lock.password_set);

    const remove = try std.fmt.bufPrint(&payload_buf, "{{\"password\":\"correct horse\",\"recoveryKey\":\"{s}\"}}", .{shown});
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockRemovePassword(@ptrCast(&rig.app), testInvocation("t-rm", "lock.removePassword", remove), &output));
    try std.testing.expect(!rig.app.lock.password_set);
    try std.testing.expect(rig.app.lock.touch_id_enabled);
    try std.testing.expect(rig.app.vault.hasRecoverySlot() and !rig.app.vault.hasPasswordSlot());
    try std.testing.expect(rig.app.recovery_candidate == null);
    try std.testing.expect(!rig.app.scrub_pending);

    // The password rows are gone, not just ignored.
    var rows = journal.KvRows.init(std.testing.allocator);
    defer rows.deinit();
    const queried = rig.app.store.db.query(
        "SELECT key, value FROM app_setting WHERE key IN (?1, ?2, ?3);",
        &.{ .{ .text = "lock.password_hash" }, .{ .text = vault_mod.kdf_key }, .{ .text = vault_mod.wrapped_key_key } },
        &rows,
        journal.KvRows.collect,
    );
    try std.testing.expect(queried == .ok);
    try std.testing.expectEqual(@as(usize, 0), rows.rows.items.len);

    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expectError(error.NoPasswordSet, handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-pw", "lock.unlock", "{\"password\":\"correct horse\"}"), &output));
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&payload_buf, &shown)), &output);

    // The owner just proved they hold the key, so a new password needs no
    // current one, and it gets a slot beside the recovery key.
    try expectOkResponse(try rig.callNow(handleLockSetPassword, testInvocation("t-set", "lock.setPassword", "{\"next\":\"brand new pass\"}")));
    try std.testing.expect(rig.app.lock.password_set and rig.app.vault.hasPasswordSlot());
    try rig.relaunch();
    _ = try handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-pw2", "lock.unlock", "{\"password\":\"brand new pass\"}"), &output);
    try std.testing.expect(rig.app.lock.unlocked);
}

test "after a recovery unlock encryption can be removed without a password or a sheet" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    try rig.relaunch();
    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &shown)), &output);

    try expectOkResponse(try rig.callNow(handleEncryptionDisable, testInvocation("t-off", "encryption.disable", "{}")));
    try std.testing.expect(!rig.app.vault.enabled);
    try std.testing.expect(!rig.app.vault.hasRecoverySlot());
    try std.testing.expect(!rig.app.vault.recovery_rotate);
    const list = testInvocation("t-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Morning walk") != null);
    // Touch ID is still the lock.
    try std.testing.expect(rig.app.lock.touch_id_enabled);
}

test "a session lock drops an entry save and a chat save that have not finished" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    // The unload flag is global, so start and end with it clear.
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);

    // The first chunk of each save arrives, and the last chunk never does.
    const entry_part = testInvocation("t-entry-part", "journal.save", "{\"id\":null,\"title\":\"Long entry\",\"date\":\"2026-09-02\",\"wordCount\":1,\"format\":\"plain\",\"offset\":0,\"chunk\":\"secret\",\"done\":false}");
    _ = try handleSave(@ptrCast(&rig.app), entry_part, &output);
    const chat_part = testInvocation("t-chat-part", "chat.save", "{\"id\":null,\"title\":\"Chat\",\"eveSessionId\":null,\"streamIndex\":0,\"baseSeq\":0,\"offset\":0,\"chunk\":\"[{\\\"text\\\":\\\"secret\",\"done\":false}");
    _ = try handleChatSave(@ptrCast(&rig.app), chat_part, &output);
    const body = rig.app.store.save_body.items;
    const events = rig.app.store.chat_save_events.items;
    try std.testing.expectEqualStrings("secret", body);
    try std.testing.expectEqualStrings("[{\"text\":\"secret", events);

    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);

    // Both saves are gone, and so is the text they held, where it was.
    try std.testing.expect(!rig.app.store.save_active);
    try std.testing.expect(!rig.app.store.chat_save_active);
    try std.testing.expectEqual(@as(usize, 0), rig.app.store.save_body.items.len);
    try std.testing.expectEqual(@as(usize, 0), rig.app.store.chat_save_events.items.len);
    try std.testing.expect(std.mem.allEqual(u8, body.ptr[0..body.len], 0));
    // A test build writes its "undefined" byte over a list it clears, so the
    // chat bytes are not zeroes here. What matters is that the text is gone.
    try std.testing.expect(std.mem.indexOf(u8, events.ptr[0..events.len], "secret") == null);

    // After the unlock, the rest of the old entry save is refused, so text
    // from before the lock is never written.
    const unlock = testInvocation("t-unlock", "lock.unlock", "{\"password\":\"correct horse\"}");
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expect(rig.app.lock.unlocked);
    const entry_rest = testInvocation("t-entry-rest", "journal.save", "{\"id\":null,\"title\":\"Long entry\",\"date\":\"2026-09-02\",\"wordCount\":1,\"format\":\"plain\",\"offset\":6,\"chunk\":\" tail\",\"done\":true}");
    try std.testing.expectError(error.InvalidSaveChunk, handleSave(@ptrCast(&rig.app), entry_rest, &output));
    const list = testInvocation("t-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Long entry") == null);
}

test "a session lock forgets the recovery candidate and the recovered flag" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer ollama.unload_after_request.store(false, .release);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setTouchId("{\"enabled\":true}", false, &output);
    _ = try issueRecoveryKey(&rig.app, &output);
    rig.app.lock.recovered = true;
    try std.testing.expect(rig.app.recovery_candidate != null);

    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.recovery_candidate == null);
    try std.testing.expect(!rig.app.lock.recovered);
    // A locked app hands out no key.
    try expectFailedResponse(try rig.callNow(handleEncryptionNewRecoveryKey, testInvocation("t-new", "encryption.newRecoveryKey", "{}")), "Locked");
}

test "lock.status reports FileVault" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    const status = testInvocation("t-status", "lock.status", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleLockStatus(@ptrCast(&rig.app), status, &output), "\"fileVault\":\"unknown\"") != null);
    rig.app.file_vault = .off;
    try std.testing.expect(std.mem.indexOf(u8, try handleLockStatus(@ptrCast(&rig.app), status, &output), "\"fileVault\":\"off\"") != null);
}

test "a refused password removal leaves the Keychain alone" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try rig.app.lock.setTouchId("{\"enabled\":true,\"password\":\"correct horse\"}", false, &output);
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);

    // `storeKey` resets this to the OS status, so a sentinel that survives
    // means the Keychain was never written.
    const sentinel: i32 = 12345;
    keychain.last_os_status = sentinel;
    const wrong = testInvocation("t-wrong", "lock.removePassword", "{\"password\":\"wrong pass\"}");
    try std.testing.expectError(error.WrongPassword, handleLockRemovePassword(@ptrCast(&rig.app), wrong, &output));
    const missing = testInvocation("t-missing", "lock.removePassword", "{}");
    try std.testing.expectError(error.CurrentPasswordRequired, handleLockRemovePassword(@ptrCast(&rig.app), missing, &output));
    // The right password still has to bring a recovery key for an encrypted
    // journal that has none, and it has to be one Sage issued.
    const no_key = testInvocation("t-no-key", "lock.removePassword", "{\"password\":\"correct horse\"}");
    try std.testing.expectError(error.RecoveryKeyRequired, handleLockRemovePassword(@ptrCast(&rig.app), no_key, &output));
    const unissued = testInvocation("t-unissued", "lock.removePassword", "{\"password\":\"correct horse\",\"recoveryKey\":\"AAAA-AAAA-AAAA-AAAA-AAAA-AAAA\"}");
    try std.testing.expectError(error.RecoveryKeyRequired, handleLockRemovePassword(@ptrCast(&rig.app), unissued, &output));
    try std.testing.expectEqual(sentinel, keychain.last_os_status);
    try std.testing.expect(rig.app.lock.password_set and rig.app.vault.hasPasswordSlot());
}

test "turning Touch ID on without the password leaves the Keychain alone" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);

    // `storeKey` resets this to the OS status, so a sentinel that survives
    // means the Keychain was never written.
    const sentinel: i32 = 12345;
    keychain.last_os_status = sentinel;
    const missing = testInvocation("t-missing", "lock.setTouchId", "{\"enabled\":true,\"password\":null}");
    try expectFailedResponse(try rig.callNow(handleLockSetTouchId, missing), "CurrentPasswordRequired");
    const wrong = testInvocation("t-wrong", "lock.setTouchId", "{\"enabled\":true,\"password\":\"wrong pass\"}");
    try expectFailedResponse(try rig.callNow(handleLockSetTouchId, wrong), "WrongPassword");
    try std.testing.expectEqual(sentinel, keychain.last_os_status);
    try std.testing.expect(!rig.app.lock.touch_id_enabled);

    // A Mac that cannot show the system prompt refuses the right password too.
    if (!touchid.availability().prompt) return;
    const right = testInvocation("t-right", "lock.setTouchId", "{\"enabled\":true,\"password\":\"correct horse\"}");
    try expectOkResponse(try rig.callNow(handleLockSetTouchId, right));
    try std.testing.expect(rig.app.lock.touch_id_enabled);
    try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
}

test "turning the lock off ends a recovered session" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    try rig.relaunch();
    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &shown)), &output);
    try std.testing.expect(rig.app.lock.recovered);

    // The recovered session sets a password and removes encryption with no
    // proof, then turns the lock off with the password it just set.
    try expectOkResponse(try rig.callNow(handleEncryptionDisable, testInvocation("t-off", "encryption.disable", "{}")));
    try expectOkResponse(try rig.callNow(handleLockSetPassword, testInvocation("t-set", "lock.setPassword", "{\"next\":\"brand new pass\"}")));
    try expectOkResponse(try rig.callNow(handleLockDisable, testInvocation("t-lock-off", "lock.disable", "{\"password\":\"brand new pass\"}")));
    try std.testing.expect(!rig.app.lock.enabled());
    try std.testing.expect(!rig.app.lock.recovered);
    const status = try handleLockStatus(@ptrCast(&rig.app), testInvocation("t-s", "lock.status", "{}"), &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"recoveredSession\":false") != null);

    // A lock set up later in the same process earns no free pass.
    try expectOkResponse(try rig.callNow(handleLockSetPassword, testInvocation("t-set2", "lock.setPassword", "{\"next\":\"another pass1\"}")));
    try expectFailedResponse(try rig.callNow(handleLockSetPassword, testInvocation("t-set3", "lock.setPassword", "{\"next\":\"third pass12\"}")), "CurrentPasswordRequired");
}

/// Queue a finished Touch ID prompt, the way the reply thread does, so a test
/// can run what the loop thread does when the sheet closes.
fn queueLockJob(rig: *EmbedTestRig, purpose: LockPurpose, success: bool, payload: ?[]const u8) !void {
    const allocator = rig.app.store.allocator;
    const job = try allocator.create(LockJob);
    errdefer allocator.destroy(job);
    job.* = .{
        .responder = rig.responder(),
        .request_id = try allocator.dupe(u8, "t-job"),
        .purpose = purpose,
        .success = success,
    };
    errdefer allocator.free(job.request_id);
    if (payload) |text| job.payload = try allocator.dupe(u8, text);
    rig.capture.done.store(false, .release);
    rig.capture.len = 0;
    rig.app.lock_job = job;
    rig.lock_queue.push(rig.app.io, job);
}

test "a Touch ID sheet that succeeds sets the first password on an encrypted journal" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);

    // A sheet that did not succeed changes nothing.
    try queueLockJob(&rig, .set_password, false, "{\"next\":\"brand new pass\"}");
    drainLockJobs(&rig.app);
    try expectFailedResponse(rig.capture.body(), "Touch ID did not succeed.");
    try std.testing.expect(rig.app.lock_job == null);
    try std.testing.expect(!rig.app.lock.password_set and !rig.app.vault.hasPasswordSlot());

    try queueLockJob(&rig, .set_password, true, "{\"next\":\"brand new pass\"}");
    drainLockJobs(&rig.app);
    try expectOkResponse(rig.capture.body());
    try std.testing.expect(rig.app.lock.password_set);
    try std.testing.expect(rig.app.vault.hasPasswordSlot() and rig.app.vault.hasRecoverySlot());
    // The old wrap is rebuilt out of the file before the reply.
    try std.testing.expect(!rig.app.scrub_pending);

    try rig.relaunch();
    var output: [8192]u8 = undefined;
    _ = try handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-pw", "lock.unlock", "{\"password\":\"brand new pass\"}"), &output);
    try std.testing.expect(rig.app.lock.unlocked);
}

test "a Touch ID sheet that succeeds removes encryption" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);

    // With no password and no recovered session, removing encryption owes a
    // sheet, and nothing is removed until it closes.
    try std.testing.expectEqual(lock_mod.Proof.prompt, rig.app.lock.proofRequired());
    try queueLockJob(&rig, .disable_encryption, false, null);
    drainLockJobs(&rig.app);
    try expectFailedResponse(rig.capture.body(), "Touch ID did not succeed.");
    try std.testing.expect(rig.app.vault.enabled);

    try queueLockJob(&rig, .disable_encryption, true, null);
    drainLockJobs(&rig.app);
    try expectOkResponse(rig.capture.body());
    try std.testing.expect(!rig.app.vault.enabled and !rig.app.vault.hasRecoverySlot());
    try std.testing.expect(rig.app.lock.touch_id_enabled);
    var output: [8192]u8 = undefined;
    const list = testInvocation("t-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Morning walk") != null);
}

test "a Touch ID sheet that succeeds hands out a recovery key that can be saved" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);

    var first: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &first);
    try rig.app.vault.setRecoveryRotate(true);

    try queueLockJob(&rig, .new_recovery_key, true, null);
    drainLockJobs(&rig.app);
    var second: [vault_mod.recovery_key_display_len]u8 = undefined;
    try shownKeyFrom(rig.capture.body(), &second);
    try std.testing.expect(rig.app.recovery_candidate != null);
    try std.testing.expect(!std.mem.eql(u8, &first, &second));

    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    _ = try handleEncryptionSaveRecoveryKey(@ptrCast(&rig.app), testInvocation("t-save", "encryption.saveRecoveryKey", try recoveryPayload(&buf, &second)), &output);

    // What reached the file: the rotate flag is gone and only the new key opens.
    try rig.relaunch();
    try std.testing.expect(!rig.app.vault.recovery_rotate);
    const status = try handleLockStatus(@ptrCast(&rig.app), testInvocation("t-s", "lock.status", "{}"), &output);
    try std.testing.expect(std.mem.indexOf(u8, status, "\"recoveryKeyRotate\":false") != null);
    try std.testing.expectError(error.WrongRecoveryKey, handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-old", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &first)), &output));
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-new", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &second)), &output);
}

test "a Touch ID sheet that closes after the app locked hands out no key" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    defer ollama.unload_after_request.store(false, .release);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    sessionLock(&rig.app);

    try queueLockJob(&rig, .new_recovery_key, true, null);
    drainLockJobs(&rig.app);
    try expectFailedResponse(rig.capture.body(), "Locked");
    try std.testing.expect(rig.app.recovery_candidate == null);

    try queueLockJob(&rig, .disable_encryption, true, null);
    drainLockJobs(&rig.app);
    try expectFailedResponse(rig.capture.body(), "Locked");
    try std.testing.expect(rig.app.vault.enabled);
}

fn opensAnyKey(_: ?*anyopaque, _: *const [vault_mod.data_key_len]u8) bool {
    return true;
}

/// For tests that read a copy back to compare it themselves.
const any_key: keychain.Judge = .{ .opens = opensAnyKey };

test "the real Keychain stores, finds, reads, and deletes the Touch ID key" {
    if (builtin.os.tag != .macos) return;
    var service_buf: [96]u8 = undefined;
    const service = try std.fmt.bufPrintZ(&service_buf, "{s}.keychain", .{testRigAppId()});
    defer _ = keychain.deleteKey(service);
    const key: [32]u8 = @splat(7);
    var out: [32]u8 = undefined;

    // A test build has no provisioning profile, so the copy lands in the
    // login keychain, and a move changes nothing.
    try std.testing.expectEqual(@as(?keychain.Location, .login), keychain.storeKey(service, &key));
    try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(service));
    try std.testing.expectEqual(@as(?keychain.Location, .login), keychain.readKey(service, null, any_key, &out));
    try std.testing.expectEqualSlices(u8, &key, &out);
    try std.testing.expect(!keychain.moveToDataProtection(service, &key, null));
    try std.testing.expectEqual(@as(?keychain.Location, .login), keychain.readKey(service, null, any_key, &out));

    try std.testing.expect(keychain.deleteKey(service));
    try std.testing.expectEqual(keychain.Presence.missing, keychain.hasKey(service));
    try std.testing.expectEqual(@as(?keychain.Location, null), keychain.readKey(service, null, any_key, &out));
}

fn encryptWithPasswordAndTouchId(rig: *EmbedTestRig) ![vault_mod.data_key_len]u8 {
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try rig.app.lock.setTouchId("{\"enabled\":true,\"password\":\"correct horse\"}", false, &output);
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);
    return rig.app.vault.dataKey().?;
}

fn unlockWithTouchId(rig: *EmbedTestRig) !void {
    try queueLockJob(rig, .unlock, true, null);
    drainLockJobs(&rig.app);
}

const UpdateCheckProbe = struct {
    var checks: u32 = 0;
    var user_initiated: ?bool = null;

    fn check(_: ?*anyopaque, initiated: bool) anyerror!void {
        checks += 1;
        user_initiated = initiated;
    }

    fn use(rig: *EmbedTestRig) void {
        checks = 0;
        user_initiated = null;
        rig.app.services = .{ .context = rig.probe, .wake_fn = WakeProbe.wake, .check_for_updates_fn = check };
        rig.app.update_check_pending = true;
    }
};

test "a locked launch checks for updates after the first unlock, once" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer ollama.unload_after_request.store(false, .release);
    defer restoreProbe(&rig);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    _ = try rig.app.lock.setTouchId("{\"enabled\":true,\"password\":\"correct horse\"}", false, &output);
    try rig.relaunch();
    UpdateCheckProbe.use(&rig);

    // Launch: the lock screen is up and Touch ID is asking.
    try std.testing.expect(!rig.app.lock.unlocked);
    checkForUpdatesOnceUnlocked(&rig.app);
    try std.testing.expectEqual(@as(u32, 0), UpdateCheckProbe.checks);

    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try std.testing.expectEqual(@as(u32, 1), UpdateCheckProbe.checks);
    try std.testing.expectEqual(@as(?bool, false), UpdateCheckProbe.user_initiated);

    // A later lock and unlock does not check again.
    sessionLock(&rig.app);
    _ = try handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-update-pw", "lock.unlock", "{\"password\":\"correct horse\"}"), &output);
    try std.testing.expectEqual(@as(u32, 1), UpdateCheckProbe.checks);
}

test "a launch with no lock checks for updates right away" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer restoreProbe(&rig);
    UpdateCheckProbe.use(&rig);

    try std.testing.expect(rig.app.lock.unlocked);
    checkForUpdatesOnceUnlocked(&rig.app);
    try std.testing.expectEqual(@as(u32, 1), UpdateCheckProbe.checks);
    checkForUpdatesOnceUnlocked(&rig.app);
    try std.testing.expectEqual(@as(u32, 1), UpdateCheckProbe.checks);
}

test "a recovery key unlock runs the launch update check" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    defer ollama.unload_after_request.store(false, .release);
    defer restoreProbe(&rig);

    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    try rig.relaunch();
    UpdateCheckProbe.use(&rig);
    try std.testing.expect(!rig.app.lock.unlocked);

    var output: [8192]u8 = undefined;
    var payload_buf: [128]u8 = undefined;
    const payload = try recoveryPayload(&payload_buf, &shown);
    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-update-recovery", "lock.unlockRecoveryKey", payload), &output);
    try std.testing.expectEqual(@as(u32, 1), UpdateCheckProbe.checks);
}

test "a password unlock stores a missing Touch ID copy and leaves one that is there alone" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    const data_key = try encryptWithPasswordAndTouchId(&rig);

    // A new Mac: the journal came along, and the Keychain copy did not.
    try rig.relaunch();
    try std.testing.expect(keychain.deleteKey(rig.app.app_id));
    try std.testing.expectEqual(keychain.Presence.missing, keychain.hasKey(rig.app.app_id));
    var output: [8192]u8 = undefined;
    const unlock = testInvocation("t-pw", "lock.unlock", "{\"password\":\"correct horse\"}");
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    var stored: [32]u8 = undefined;
    try std.testing.expect(keychain.readKey(rig.app.app_id, null, any_key, &stored) != null);
    try std.testing.expectEqualSlices(u8, &data_key, &stored);

    // Then Touch ID works again.
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try std.testing.expect(rig.app.lock.unlocked);

    // A copy that is there is not written again. `storeKey` resets this to
    // the OS status, so a sentinel that survives means it never ran.
    try rig.relaunch();
    const sentinel: i32 = 12345;
    keychain.last_os_status = sentinel;
    _ = try handleLockUnlock(@ptrCast(&rig.app), unlock, &output);
    try std.testing.expectEqual(sentinel, keychain.last_os_status);
}

test "a Touch ID unlock opens the journal with its Keychain copy and refuses a missing or stale one" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    const data_key = try encryptWithPasswordAndTouchId(&rig);

    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try std.testing.expect(rig.app.lock.unlocked);
    try std.testing.expectEqualSlices(u8, &data_key, &rig.app.vault.dataKey().?);
    var output: [8192]u8 = undefined;
    const list = testInvocation("t-list", "journal.list", "{}");
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list, &output), "Morning walk") != null);

    // No copy: the password is the way in.
    try rig.relaunch();
    try std.testing.expect(keychain.deleteKey(rig.app.app_id));
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Use your password.");
    try std.testing.expect(!rig.app.lock.unlocked);

    // A copy of another key never opens the journal, and it is deleted, so
    // the next password unlock stores a good one.
    var stale = data_key;
    stale[0] +%= 1;
    try std.testing.expect(keychain.storeKey(rig.app.app_id, &stale) != null);
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Use your password.");
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expectEqual(keychain.Presence.missing, keychain.hasKey(rig.app.app_id));
}

test "with no password, a stale Touch ID copy points to the recovery key, which stores a good one" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    const data_key = rig.app.vault.dataKey().?;

    // A journal encrypted before Sage wrote a key check still opens.
    const deleted = rig.app.store.db.exec(&.{.{
        .sql = "DELETE FROM app_setting WHERE key = ?1;",
        .params = &.{.{ .text = vault_mod.key_check_key }},
    }});
    try std.testing.expect(deleted == .ok);
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());

    // The recovery key writes the check, and the copy it stores opens.
    try rig.relaunch();
    var output: [8192]u8 = undefined;
    var buf: [128]u8 = undefined;
    const recover = testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &shown));
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), recover, &output));
    try std.testing.expectEqual(vault_mod.KeyCheck.match, rig.app.vault.checkKey(&data_key));

    try rig.relaunch();
    var stale = data_key;
    stale[0] +%= 1;
    try std.testing.expect(keychain.storeKey(rig.app.app_id, &stale) != null);
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Use your recovery key.");

    _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), recover, &output);
    var stored: [32]u8 = undefined;
    try std.testing.expect(keychain.readKey(rig.app.app_id, null, any_key, &stored) != null);
    try std.testing.expectEqualSlices(u8, &data_key, &stored);
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
}

fn keyCheckRow(rig: *EmbedTestRig) ![]u8 {
    var rows = journal.KvRows.init(std.testing.allocator);
    defer rows.deinit();
    const outcome = rig.app.store.db.query(
        "SELECT key, value FROM app_setting WHERE key = ?1;",
        &.{.{ .text = vault_mod.key_check_key }},
        &rows,
        journal.KvRows.collect,
    );
    if (outcome != .ok or rows.rows.items.len != 1) return error.NoKeyCheck;
    return std.testing.allocator.dupe(u8, rows.rows.items[0].value);
}

fn setSettingRow(rig: *EmbedTestRig, key: []const u8, value: []const u8) !void {
    const outcome = rig.app.store.db.exec(&.{.{
        .sql = "INSERT INTO app_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value;",
        .params = &.{ .{ .text = key }, .{ .text = value } },
    }});
    if (outcome != .ok) return error.SqliteWriteFailed;
}

fn deleteKeyCheckRow(rig: *EmbedTestRig) !void {
    const outcome = rig.app.store.db.exec(&.{.{
        .sql = "DELETE FROM app_setting WHERE key = ?1;",
        .params = &.{.{ .text = vault_mod.key_check_key }},
    }});
    if (outcome != .ok) return error.SqliteWriteFailed;
}

test "a key check that an older Sage left behind does not refuse a good Touch ID copy" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    _ = try encryptWithPasswordAndTouchId(&rig);

    // An older Sage knows nothing of enc.key_check, so turning encryption
    // off and on there keeps the check for the first data key.
    const first_check = try keyCheckRow(&rig);
    defer std.testing.allocator.free(first_check);
    try disableEncryptionNow(&rig.app);
    var output: [8192]u8 = undefined;
    _ = try handleEncryptionEnable(@ptrCast(&rig.app), testInvocation("t-enc2", "encryption.enable", "{\"password\":\"correct horse\"}"), &output);
    const second_key = rig.app.vault.dataKey().?;
    try setSettingRow(&rig, vault_mod.key_check_key, first_check);

    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try std.testing.expectEqualSlices(u8, &second_key, &rig.app.vault.dataKey().?);
    // The stale check is replaced, so the next unlock checks the right key.
    try std.testing.expectEqual(vault_mod.KeyCheck.match, rig.app.vault.checkKey(&second_key));
}

test "a Touch ID unlock writes the key check for a journal from before it" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try encryptWithTouchIdOnly(&rig, &shown);
    const data_key = rig.app.vault.dataKey().?;
    try deleteKeyCheckRow(&rig);

    try rig.relaunch();
    try std.testing.expectEqual(vault_mod.KeyCheck.unknown, rig.app.vault.checkKey(&data_key));
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try rig.relaunch();
    try std.testing.expectEqual(vault_mod.KeyCheck.match, rig.app.vault.checkKey(&data_key));
}

test "with no key check yet, a Touch ID copy that opens no entry is refused" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    const data_key = try encryptWithPasswordAndTouchId(&rig);
    try deleteKeyCheckRow(&rig);

    var planted = data_key;
    planted[0] +%= 1;
    try std.testing.expect(keychain.storeKey(rig.app.app_id, &planted) != null);
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Use your password.");
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(rig.app.vault.dataKey() == null);
    try std.testing.expectEqual(keychain.Presence.missing, keychain.hasKey(rig.app.app_id));
}

test "a Touch ID copy opens a journal whose key slots are gone, and a wrong one does not" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    const data_key = try encryptWithPasswordAndTouchId(&rig);
    try runSql(&rig, "DELETE FROM app_setting WHERE key LIKE 'enc.%';");

    // The launch keeps the copy, which is the last one of the key.
    try rig.relaunch();
    try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
    var wrong = data_key;
    wrong[0] +%= 1;
    try std.testing.expect(!keychainKeyOpensJournal(@ptrCast(&rig.app), &wrong));
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    var output: [8192]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);

    // A new password stores the key again, so the password opens it too.
    const change = testInvocation("t-pw", "lock.setPassword", "{\"current\":\"correct horse\",\"next\":\"battery staple\"}");
    try expectOkResponse(try rig.callNow(handleLockSetPassword, change));
    try rig.relaunch();
    _ = try handleLockUnlock(@ptrCast(&rig.app), testInvocation("t-unlock", "lock.unlock", "{\"password\":\"battery staple\"}"), &output);
    try std.testing.expectEqualSlices(u8, &data_key, &rig.app.vault.dataKey().?);
}

test "one damaged field does not cost the last copy of the key" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    _ = try encryptWithPasswordAndTouchId(&rig);
    try runSql(&rig, "DELETE FROM app_setting WHERE key LIKE 'enc.%';");
    try runSql(&rig, damage_first_body);
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
}

test "damaged entry texts do not cost the last copy of the key while the titles are intact" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    for (0..6) |_| try runSql(&rig, "INSERT INTO journal_entry (entry_date, title, body, word_count, body_format) VALUES ('2026-12-20', 'More', 'More words', 2, 'markdown');");
    _ = try encryptWithPasswordAndTouchId(&rig);
    try runSql(&rig, "DELETE FROM app_setting WHERE key LIKE 'enc.%';");
    try runSql(&rig, "UPDATE journal_entry SET body = substr(body, 1, 40) || CASE substr(body, 41, 1) WHEN 'A' THEN 'B' ELSE 'A' END || substr(body, 42);");
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectOkResponse(rig.capture.body());
    try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
}

test "a long first entry does not let a wrong Touch ID key in" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    // Only the texts are left to try a key on, and the first one, encrypted, is
    // larger than the longest row a query returns.
    try runSql(&rig, "UPDATE journal_entry SET body = replace(hex(zeroblob(110000)), '00', 'ab') " ++ first_entry);
    const data_key = try encryptWithPasswordAndTouchId(&rig);
    try runSql(&rig, "UPDATE journal_entry SET title = '';");
    try deleteKeyCheckRow(&rig);
    try rig.relaunch();
    var wrong = data_key;
    wrong[0] +%= 1;
    try std.testing.expect(!keychainKeyOpensJournal(@ptrCast(&rig.app), &wrong));
    try std.testing.expect(keychainKeyOpensJournal(@ptrCast(&rig.app), &data_key));
}

test "a key that the key check calls wrong is refused when it opens only one stored field" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    const data_key = try encryptWithPasswordAndTouchId(&rig);
    var earlier = data_key;
    earlier[0] +%= 1;
    // One text is sealed with an earlier key.
    rig.app.vault.setKey(earlier);
    const old_body = try rig.app.vault.encryptField(std.testing.allocator, vault_mod.aad_entry_body, "Made-up words");
    defer std.testing.allocator.free(old_body);
    rig.app.vault.setKey(data_key);
    const planted = rig.app.store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET body = ?1 WHERE id = 2;", .params = &.{.{ .text = old_body }} }});
    try std.testing.expect(planted == .ok);
    try std.testing.expect(keychain.storeKey(rig.app.app_id, &earlier) != null);

    try rig.relaunch();
    try std.testing.expectEqual(vault_mod.KeyCheck.mismatch, rig.app.vault.checkKey(&earlier));
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Use your password.");
    try std.testing.expect(!rig.app.lock.unlocked);
    // The good key check is still there.
    try std.testing.expectEqual(vault_mod.KeyCheck.match, rig.app.vault.checkKey(&data_key));
    try rig.relaunch();
    try std.testing.expectEqual(vault_mod.KeyCheck.match, rig.app.vault.checkKey(&data_key));
}

test "a damaged key check does not refuse the right Touch ID key" {
    const Case = struct { edits: []const []const u8 = &.{}, replaced: bool = false };
    for ([_]Case{
        .{ .replaced = true },
        .{ .edits = &.{damage_first_body} },
        // Every text is damaged and every title is intact. With the key slot
        // gone too, this copy is the last one of the key.
        .{ .edits = &.{ drop_password_slot, "UPDATE journal_entry SET body = substr(body, 1, 40) || CASE substr(body, 41, 1) WHEN 'A' THEN 'B' ELSE 'A' END || substr(body, 42);" } },
    }) |case| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        const data_key = try encryptWithPasswordAndTouchId(&rig);
        try runSql(&rig, "UPDATE app_setting SET value = CASE substr(value, 1, 1) WHEN 'A' THEN 'B' ELSE 'A' END || substr(value, 2) WHERE key = 'enc.key_check';");
        for (case.edits) |edit| try runSql(&rig, edit);

        try rig.relaunch();
        try std.testing.expectEqual(vault_mod.KeyCheck.mismatch, rig.app.vault.checkKey(&data_key));
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));
        // Only a key that opened every field it was tried on replaces the check.
        try std.testing.expectEqual(if (case.replaced) vault_mod.KeyCheck.match else .mismatch, rig.app.vault.checkKey(&data_key));
    }
}

test "turning Touch ID off stores a missing or damaged password slot first" {
    for ([_][]const u8{
        "DELETE FROM app_setting WHERE key = 'enc.wrapped_key';",
        "UPDATE app_setting SET value = 'AAAA' || substr(value, 5) WHERE key = 'enc.wrapped_key';",
    }) |edit| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        const data_key = try encryptWithPasswordAndTouchId(&rig);
        try runSql(&rig, edit);
        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());

        // A wrong password changes nothing.
        try expectFailedResponse(try rig.callNow(handleLockSetTouchId, testInvocation("t-wrong", "lock.setTouchId", "{\"enabled\":false,\"password\":\"wrong horse\"}")), "WrongPassword");
        try std.testing.expect(!rig.app.vault.passwordOpensSlot("wrong horse"));
        try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));

        // With the copy gone, the password still opens the journal.
        try expectOkResponse(try rig.callNow(handleLockSetTouchId, testInvocation("t-off", "lock.setTouchId", "{\"enabled\":false,\"password\":\"correct horse\"}")));
        try std.testing.expectEqual(keychain.Presence.missing, keychain.hasKey(rig.app.app_id));
        try std.testing.expect(!isSecuring(&rig.app));
        try rig.relaunch();
        var output: [8192]u8 = undefined;
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        try std.testing.expectEqualSlices(u8, &data_key, &rig.app.vault.dataKey().?);
    }
}

test "with the password slot gone, Touch ID names what can still open the journal" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    _ = try encryptWithPasswordAndTouchId(&rig);
    var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
    try addRecoveryKey(&rig, &shown);
    try runSql(&rig, "DELETE FROM app_setting WHERE key = 'enc.wrapped_key';");
    try std.testing.expect(keychain.deleteKey(rig.app.app_id));

    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Use your recovery key.");
    try runSql(&rig, "DELETE FROM app_setting WHERE key = 'enc.recovery_wrapped_key';");
    try rig.relaunch();
    try unlockWithTouchId(&rig);
    try expectFailedResponse(rig.capture.body(), "Could not read the journal key. Restore your journal from a backup.");
}

test "the right Touch ID key finishes a removal that an older Sage left half done" {
    for ([_]bool{ false, true }) |touch_only| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        try insertMadeUpChat(&rig);
        var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
        if (touch_only) try encryptWithTouchIdOnly(&rig, &shown) else _ = try encryptWithPasswordAndTouchId(&rig);
        // Sage 0.6.5 and older wrote no key check. It quit with only the chat's
        // message left.
        try decryptUpToChatMessages(&rig);
        try deleteKeyCheckRow(&rig);
        try setSettingRow(&rig, "enc.disable_pending", "true");
        try setSettingRow(&rig, "enc.rewrite_pending", "true");

        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        var output: [8192]u8 = undefined;
        _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
        try std.testing.expect(!isSecuring(&rig.app));
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
    }
}

test "with no field to try it on, a Touch ID key waits for the password or the recovery key" {
    for ([_]bool{ false, true }) |touch_only| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        var shown: [vault_mod.recovery_key_display_len]u8 = undefined;
        if (touch_only) try encryptWithTouchIdOnly(&rig, &shown) else _ = try encryptWithPasswordAndTouchId(&rig);
        // An older Sage quit after it decrypted the last field.
        try rig.app.store.setRowsEncrypted(false);
        try deleteKeyCheckRow(&rig);
        try setSettingRow(&rig, "enc.disable_pending", "true");
        try setSettingRow(&rig, "enc.rewrite_pending", "true");

        // The lock screen says what to use.
        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try expectFailedResponse(rig.capture.body(), if (touch_only)
            "Could not read the journal key. Use your recovery key."
        else
            "Could not read the journal key. Use your password.");
        try std.testing.expect(!rig.app.lock.unlocked);

        var output: [8192]u8 = undefined;
        var buf: [128]u8 = undefined;
        if (touch_only) {
            _ = try handleLockUnlockRecoveryKey(@ptrCast(&rig.app), testInvocation("t-r", "lock.unlockRecoveryKey", try recoveryPayload(&buf, &shown)), &output);
        } else {
            _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        }
        _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
        try std.testing.expect(rig.app.vault.enabled);
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());

        // Touch ID works again at the next launch.
        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try expectOkResponse(rig.capture.body());
        try std.testing.expect(std.mem.indexOf(u8, try handleList(@ptrCast(&rig.app), list_entries, &output), "Morning walk") != null);
    }
}

test "a wrong Touch ID key never encrypts what an older Sage decrypted" {
    // The older Sage quit with some rows decrypted, or with all of them.
    for ([_]bool{ false, true }) |all_plain| {
        var rig: EmbedTestRig = undefined;
        try rig.init();
        defer rig.deinit();
        defer rig.app.eve.clearWorldKey();
        defer _ = keychain.deleteKey(rig.app.app_id);
        const data_key = try encryptWithPasswordAndTouchId(&rig);
        if (all_plain) try rig.app.store.setRowsEncrypted(false);
        try runSql(&rig, "UPDATE journal_entry SET title = 'Plain title' " ++ first_entry);
        try deleteKeyCheckRow(&rig);
        try setSettingRow(&rig, "enc.disable_pending", "true");
        try setSettingRow(&rig, "enc.rewrite_pending", "true");
        var wrong = data_key;
        wrong[0] +%= 1;
        try std.testing.expect(keychain.storeKey(rig.app.app_id, &wrong) != null);

        // A stored field shows that the key is wrong. With none, nothing shows
        // that it is right.
        try rig.relaunch();
        try unlockWithTouchId(&rig);
        try std.testing.expect(!rig.app.lock.unlocked);
        var output: [8192]u8 = undefined;
        try std.testing.expectError(error.Locked, handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output));
        // The walk checks the key too, so it does not run with this one in memory.
        rig.app.vault.setKey(wrong);
        rig.app.lock.unlocked = true;
        try std.testing.expectError(error.KeyNotChecked, handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output));

        // The password brings the right one, and every word is still there.
        try rig.relaunch();
        _ = try handleLockUnlock(@ptrCast(&rig.app), unlock_with_password, &output);
        _ = try handleEncryptionScrub(@ptrCast(&rig.app), finish_securing, &output);
        const list = try handleList(@ptrCast(&rig.app), list_entries, &output);
        try std.testing.expect(std.mem.indexOf(u8, list, "\"Plain title\"") != null);
        try std.testing.expect(std.mem.indexOf(u8, list, vault_mod.field_prefix) == null);
        try std.testing.expect(!try rig.app.store.hasPlaintextProtectedFields());
    }
}

test "a launch deletes a Touch ID copy that the settings say should not exist" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    defer _ = keychain.deleteKey(rig.app.app_id);
    _ = try encryptWithPasswordAndTouchId(&rig);
    try std.testing.expectEqual(keychain.Presence.present, keychain.hasKey(rig.app.app_id));

    // An older Sage turned Touch ID off, but it could not reach a copy in
    // the data protection keychain.
    try setSettingRow(&rig, "lock.touch_id", "false");
    try rig.relaunch();
    try std.testing.expect(!rig.app.lock.touch_id_enabled);
    try std.testing.expectEqual(keychain.Presence.missing, keychain.hasKey(rig.app.app_id));
}

test "a failed Keychain write is reported to the page, not hidden" {
    var output: [128]u8 = undefined;
    try std.testing.expectEqualStrings("{\"ok\":true}", try recoveryUnlockReply(&output, true));
    try std.testing.expectEqualStrings("{\"ok\":true,\"touchIdKeyMissing\":true}", try recoveryUnlockReply(&output, false));
}

test "an off FileVault answer expires and the others stay" {
    const read: i64 = 1_000_000;
    try std.testing.expect(fileVaultCacheFresh(.on, read, read + 10 * file_vault_recheck_ms));
    try std.testing.expect(fileVaultCacheFresh(.unknown, read, read + 10 * file_vault_recheck_ms));
    try std.testing.expect(fileVaultCacheFresh(.off, read, read + file_vault_recheck_ms - 1));
    try std.testing.expect(!fileVaultCacheFresh(.off, read, read + file_vault_recheck_ms));
}

fn grantedMicrophone() microphone.Status {
    return .granted;
}

/// A rig whose platform is a null platform, so a session can open its fake
/// microphone. The probe's wake is put back before the platform goes.
fn useNullPlatform(rig: *EmbedTestRig) !*native_sdk.NullPlatform {
    const platform = try native_sdk.NullPlatform.createWithOptions(.{}, .system, .{});
    rig.app.services = platform.platform().services;
    return platform;
}

fn restoreProbe(rig: *EmbedTestRig) void {
    rig.app.services = .{ .context = rig.probe, .wake_fn = WakeProbe.wake };
}

test "dictation commands refuse while locked, except stop" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.lock.unlocked = false;

    var output: [1024]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);
    const status = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-status", .command = "dictation.status", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleDictationStatus(context, status, &output));
    const start = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-start", .command = "dictation.start", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleDictationStart(context, start, &output));
    const settings = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-settings", .command = "dictation.openSettings", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleDictationOpenSettings(context, settings, &output));
    const download = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-download", .command = "dictation.downloadModel", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Locked, handleDictationDownloadModel(context, download, &output));

    // Stop never refuses. A session that does not exist is a no-op.
    const stop = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-stop", .command = "dictation.stop", .payload = "{\"session\":7,\"discard\":true}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleDictationStop(context, stop, &output));
    const junk = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-junk", .command = "dictation.stop", .payload = "not json" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleDictationStop(context, junk, &output));
}

test "dictation.start refuses while the journal is securing" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.rewrite_pending = true;
    var output: [256]u8 = undefined;
    const start = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-secure", .command = "dictation.start", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.Securing, handleDictationStart(@ptrCast(&rig.app), start, &output));
}

test "dictation.status answers when there is no speech engine" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [512]u8 = undefined;
    const status = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-status-ok", .command = "dictation.status", .payload = "{}" },
        .source = .{},
    };
    const json = try handleDictationStatus(@ptrCast(&rig.app), status, &output);
    try std.testing.expect(std.mem.startsWith(u8, json, "{\"available\":false,\"reason\":\"engine_missing\",\"microphone\":\""));
    try std.testing.expect(std.mem.endsWith(u8, json, "\"model\":{\"state\":\"missing\",\"fraction\":null,\"message\":null},\"session\":null}"));
    // Starting says why it can't, by the error name the web view reads.
    const start = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-nostart", .command = "dictation.start", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.DictationUnavailable, handleDictationStart(@ptrCast(&rig.app), start, &output));
    const download = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-nodl", .command = "dictation.downloadModel", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectError(error.DictationUnavailable, handleDictationDownloadModel(@ptrCast(&rig.app), download, &output));
}

test "dictation.start and dictation.stop run a session through the handlers" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const platform = try useNullPlatform(&rig);
    defer platform.destroy();
    defer restoreProbe(&rig);
    var engine: dictation_mod.FakeEngine = .{};
    var backend: dictation_mod.FakeBackend = .{ .engine = &engine };
    rig.app.dictation.setBackend(backend.backend());
    defer _ = rig.app.dictation.waitIdle(std.testing.io, 5000);

    // Whether the Mac lets this process use the microphone decides the start.
    if (microphone.status() == .denied or microphone.status() == .restricted) return error.SkipZigTest;

    var output: [256]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);
    const start = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-run", .command = "dictation.start", .payload = "{}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"session\":1}", try handleDictationStart(context, start, &output));
    try std.testing.expect(rig.app.dictation.active());
    try std.testing.expectError(error.DictationBusy, handleDictationStart(context, start, &output));

    const stop = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-run-stop", .command = "dictation.stop", .payload = "{\"session\":1,\"discard\":true}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleDictationStop(context, stop, &output));
    try std.testing.expect(!rig.app.dictation.active());
}

test "a session lock stops dictation, even with the lock off" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const platform = try useNullPlatform(&rig);
    defer platform.destroy();
    defer restoreProbe(&rig);
    var engine: dictation_mod.FakeEngine = .{};
    var backend: dictation_mod.FakeBackend = .{ .engine = &engine };
    rig.app.dictation.setBackend(backend.backend());
    defer _ = rig.app.dictation.waitIdle(std.testing.io, 5000);

    var host = dictationHost(&rig.app);
    host.microphone_status_fn = grantedMicrophone;
    _ = try rig.app.dictation.start(host);
    try std.testing.expect(rig.app.dictation.active());
    // Until the microphone has started, the person may be looking at the macOS
    // permission prompt. Sage may still idle-lock, and the display may sleep.
    try std.testing.expect(!App.idleHeldForSession(@ptrCast(&rig.app)));
    try std.testing.expect(!display_awake.held());

    // The idle clock waits while the microphone is on, and so does the display.
    var waited: i64 = 0;
    while (!rig.app.dictation.listening() and waited < 3000) : (waited += 5) {
        rig.app.dictation.drain(host);
        std.Io.sleep(std.testing.io, .fromMilliseconds(5), .awake) catch {};
    }
    try std.testing.expect(App.idleHeldForSession(@ptrCast(&rig.app)));
    try std.testing.expect(display_awake.held());

    // Sleep and the screen saver reach here with the lock off.
    try std.testing.expect(!rig.app.lock.enabled());
    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.dictation.active());
    try std.testing.expect(!App.idleHeldForSession(@ptrCast(&rig.app)));
    try std.testing.expect(!display_awake.held());
    try std.testing.expect(rig.app.lock.unlocked);
}

test "a session lock with the lock on stops dictation and locks" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    defer rig.app.eve.clearWorldKey();
    ollama.unload_after_request.store(false, .release);
    defer ollama.unload_after_request.store(false, .release);
    const platform = try useNullPlatform(&rig);
    defer platform.destroy();
    defer restoreProbe(&rig);
    var engine: dictation_mod.FakeEngine = .{};
    var backend: dictation_mod.FakeBackend = .{ .engine = &engine };
    rig.app.dictation.setBackend(backend.backend());
    defer _ = rig.app.dictation.waitIdle(std.testing.io, 5000);

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    var host = dictationHost(&rig.app);
    host.microphone_status_fn = grantedMicrophone;
    _ = try rig.app.dictation.start(host);

    sessionLock(&rig.app);
    try std.testing.expect(!rig.app.lock.unlocked);
    try std.testing.expect(!rig.app.dictation.active());
    // A stop that arrives after the lock is still answered.
    const stop = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-dict-late-stop", .command = "dictation.stop", .payload = "{\"session\":1,\"discard\":false}" },
        .source = .{},
    };
    try std.testing.expectEqualStrings("{\"ok\":true}", try handleDictationStop(@ptrCast(&rig.app), stop, &output));
}

test "quitting stops dictation" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const platform = try useNullPlatform(&rig);
    defer platform.destroy();
    defer restoreProbe(&rig);
    var engine: dictation_mod.FakeEngine = .{};
    var backend: dictation_mod.FakeBackend = .{ .engine = &engine };
    rig.app.dictation.setBackend(backend.backend());
    defer _ = rig.app.dictation.waitIdle(std.testing.io, 5000);

    var host = dictationHost(&rig.app);
    host.microphone_status_fn = grantedMicrophone;
    _ = try rig.app.dictation.start(host);
    var waited: i64 = 0;
    while (!rig.app.dictation.listening() and waited < 3000) : (waited += 5) {
        rig.app.dictation.drain(host);
        std.Io.sleep(std.testing.io, .fromMilliseconds(5), .awake) catch {};
    }
    try std.testing.expect(display_awake.held());
    rig.app.dictation.cancelAll(dictationHost(&rig.app), .quit);
    try std.testing.expect(!rig.app.dictation.active());
    // Quitting lets the display sleep again.
    try std.testing.expect(!display_awake.held());
}

fn tidyInvocation(id: []const u8, payload: []const u8) native_sdk.bridge.Invocation {
    return .{
        .request = .{ .id = id, .command = "journal.tidy", .payload = payload },
        .source = .{},
    };
}

fn modelInvocation(command: []const u8, payload: []const u8) native_sdk.bridge.Invocation {
    return .{ .request = .{ .id = "t-models", .command = command, .payload = payload }, .source = .{} };
}

test "the model settings commands are registered and refuse while locked" {
    for ([_][]const u8{ "settings.models", "settings.saveModels", "dream.stop", "dream.switchEmbedModel", "ollama.modelInfo" }) |name| {
        var found = false;
        for (command_names) |known| found = found or std.mem.eql(u8, known, name);
        try std.testing.expect(found);
    }

    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.lock.unlocked = false;
    var output: [2048]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);
    try std.testing.expectError(error.Locked, handleSettingsModels(context, modelInvocation("settings.models", "{}"), &output));
    try std.testing.expectError(error.Locked, handleSettingsSaveModels(context, modelInvocation("settings.saveModels", "{\"summaryModel\":\"gpt-oss:20b\"}"), &output));
    try std.testing.expectError(error.Locked, handleDreamStop(context, modelInvocation("dream.stop", "{}"), &output));
    try std.testing.expectError(error.Locked, handleDreamSwitchEmbedModel(context, modelInvocation("dream.switchEmbedModel", "{\"family\":\"nomic-embed-text\"}"), &output));
    const response = try rig.callNow(handleOllamaModelInfo, modelInvocation("ollama.modelInfo", "{}"));
    try expectFailedResponse(response, "Sage is locked.");
    // Nothing was saved behind the refusal.
    try std.testing.expectEqual(ollama.Source.default, currentModels(&rig.app).summary.source);
}

test "settings.saveModels saves a choice the next job uses, and it survives a relaunch" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [2048]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);

    const saved = try handleSettingsSaveModels(context, modelInvocation("settings.saveModels", "{\"summaryModel\":\"gpt-oss:20b\",\"tidyModel\":\"lfm2.5:8b\",\"chatModel\":\"gpt-oss:20b\",\"chatThinking\":false,\"chatContextLength\":16384}"), &output);
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"summaryModel\":{\"name\":\"gpt-oss:20b\",\"source\":\"saved\"}") != null);
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"chat\":{\"model\":\"gpt-oss:20b\",\"thinking\":false,\"contextLength\":16384}") != null);
    const models = currentModels(&rig.app);
    try std.testing.expectEqualStrings("gpt-oss:20b", models.summary.text());
    try std.testing.expectEqual(ollama.Match.exact, models.summary.match);
    try std.testing.expectEqualStrings("lfm2.5:8b", models.tidy.text());

    try rig.relaunch();
    try std.testing.expectEqualStrings("gpt-oss:20b", currentModels(&rig.app).summary.text());

    // Null goes back to the default.
    _ = try handleSettingsSaveModels(context, modelInvocation("settings.saveModels", "{\"summaryModel\":null}"), &output);
    try std.testing.expectEqualStrings(ollama.summary_model, currentModels(&rig.app).summary.text());
    try std.testing.expectEqualStrings("lfm2.5:8b", currentModels(&rig.app).tidy.text());
    try std.testing.expectError(error.InvalidRequest, handleSettingsSaveModels(context, modelInvocation("settings.saveModels", "{\"chatContextLength\":12}"), &output));
}

test "a SAGE_*_MODEL variable wins over a saved choice" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try rig.env.put("SAGE_SUMMARY_MODEL", "qwen3:4b");
    try rig.env.put("SAGE_EMBED_MODEL", "custom-embed");
    rig.app.models = ollama.ModelPrefixes.fromEnv(&rig.env);
    var output: [2048]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);

    const saved = try handleSettingsSaveModels(context, modelInvocation("settings.saveModels", "{\"summaryModel\":\"gpt-oss:20b\"}"), &output);
    try std.testing.expect(std.mem.indexOf(u8, saved, "\"summaryModel\":{\"name\":\"qwen3:4b\",\"source\":\"env\"}") != null);
    try std.testing.expectEqualStrings("qwen3:4b", currentModels(&rig.app).summary.text());
    try std.testing.expectError(error.EmbedModelFromEnv, handleDreamSwitchEmbedModel(context, modelInvocation("dream.switchEmbedModel", "{\"family\":\"nomic-embed-text\"}"), &output));
}

test "dream.switchEmbedModel takes only a listed model, and clears the old vectors" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [2048]u8 = undefined;
    const context: *anyopaque = @ptrCast(&rig.app);
    try std.testing.expect(rig.app.store.db.exec(&.{
        .{ .sql = "INSERT INTO entry_embedding (entry_id, chunk_index, chunk_text, embedding, model) VALUES (1, 0, 'entry chunk', x'0000803f', 'nomic-embed-text:latest');", .params = &.{} },
    }) == .ok);

    try std.testing.expectError(error.InvalidRequest, handleDreamSwitchEmbedModel(context, modelInvocation("dream.switchEmbedModel", "{\"family\":\"all-minilm\"}"), &output));
    try std.testing.expectError(error.InvalidRequest, handleDreamSwitchEmbedModel(context, modelInvocation("dream.switchEmbedModel", "{}"), &output));
    try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));

    const answer = try handleDreamSwitchEmbedModel(context, modelInvocation("dream.switchEmbedModel", "{\"family\":\"nomic-embed-text\"}"), &output);
    try std.testing.expect(std.mem.indexOf(u8, answer, "\"embedModel\":{\"name\":\"nomic-embed-text\",\"source\":\"default\"}") != null);
    try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
    try std.testing.expectEqual(ollama.default_cutoffs.summary, rig.app.store.embed_cutoffs.summary);
}

test "dream.stop says when no Dream was going" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [64]u8 = undefined;
    try std.testing.expectEqualStrings("{\"stopped\":false}", try handleDreamStop(@ptrCast(&rig.app), modelInvocation("dream.stop", "{}"), &output));
}

test "journal.tidy refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    rig.app.lock.unlocked = false;
    const response = try rig.callNow(handleJournalTidy, tidyInvocation("t-tidy-locked", "{\"text\":\"so um I went out\"}"));
    try expectFailedResponse(response, "Sage is locked.");
}

test "journal.tidy refuses text over 16 KiB" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const allocator = std.testing.allocator;
    // `{"text":"` is 9 bytes and `"}` is 2, so this carries one byte too many.
    const payload = try allocator.alloc(u8, 9 + ollama.max_tidy_input_bytes + 1 + 2);
    defer allocator.free(payload);
    @memcpy(payload[0..9], "{\"text\":\"");
    @memset(payload[9 .. payload.len - 2], 'a');
    @memcpy(payload[payload.len - 2 ..], "\"}");
    const response = try rig.callNow(handleJournalTidy, tidyInvocation("t-tidy-long", payload));
    try expectFailedResponse(response, "Select less text to tidy.");
}

test "journal.tidy hands back text with nothing to clean" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const response = try rig.callNow(handleJournalTidy, tidyInvocation("t-tidy-empty", "{\"text\":\"  \"}"));
    try std.testing.expect(std.mem.indexOf(u8, response, "\"ok\":true,\"result\":{\"text\":\"  \"}") != null);
}

test "journal.tidy refuses a request with no text" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const response = try rig.callNow(handleJournalTidy, tidyInvocation("t-tidy-none", "{}"));
    try expectFailedResponse(response, "Could not tidy the text.");
}

test "journal.tidy says when local AI is not running" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    // Point the client at a port nobody listens on, whatever runs on this Mac.
    const saved_port = ollama.port;
    ollama.port = try ollama_server.freeTestPort(std.testing.io);
    defer ollama.port = saved_port;

    try handleJournalTidy(@ptrCast(&rig.app), tidyInvocation("t-tidy-down", "{\"text\":\"so um I went out\"}"), rig.responder());
    try rig.pump();
    try expectFailedResponse(rig.capture.body(), "Local AI is not running.");
    try std.testing.expect(rig.probe.wakes.load(.acquire) >= 1);
}

fn tidyJob(rig: *EmbedTestRig, id: []const u8) !*EmbedJob {
    const allocator = rig.app.store.allocator;
    const job = try allocator.create(EmbedJob);
    job.* = .{
        .kind = .tidy,
        .responder = rig.responder(),
        .request_id = try allocator.dupe(u8, id),
        .tidy_text = try allocator.dupe(u8, "so um I went out"),
    };
    return job;
}

test "journal.tidy answers with the cleaned text" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const job = try tidyJob(&rig, "t-tidy-ok");
    job.tidy_result = try rig.app.store.allocator.dupe(u8, "I went \"out\".\n\nThen I slept.");
    completeEmbedJob(&rig.app, job);
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"ok\":true,\"result\":{\"text\":\"I went \\\"out\\\".\\n\\nThen I slept.\"}") != null);
}

test "journal.tidy says Sage is locked when the lock came on while the model worked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const job = try tidyJob(&rig, "t-tidy-late-lock");
    job.tidy_result = try rig.app.store.allocator.dupe(u8, "I went out.");
    rig.app.lock.unlocked = false;
    completeEmbedJob(&rig.app, job);
    try expectFailedResponse(rig.capture.body(), "Sage is locked.");
    // The cleaned text is not in the answer.
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "went out") == null);
}

test "journal.tidy explains each way the model can fail" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const cases = [_]struct { err: anyerror, message: []const u8 }{
        .{ .err = error.OllamaNotRunning, .message = "Local AI is not running." },
        .{ .err = error.TidyModelNotPulled, .message = "The Tidy model is not downloaded. Download qwen3.5:9b in Settings › Models." },
        .{ .err = error.TidyChangedWords, .message = "Tidy would have changed your words, so Sage left them as they were." },
        .{ .err = error.OllamaTimeout, .message = "Local AI did not answer in time." },
        .{ .err = error.OllamaRequestFailed, .message = "Could not tidy the text." },
    };
    for (cases) |case| {
        rig.capture = .{};
        const job = try tidyJob(&rig, "t-tidy-err");
        job.err = case.err;
        completeEmbedJob(&rig.app, job);
        try expectFailedResponse(rig.capture.body(), case.message);
    }
}

test "the dictation and tidy commands are registered" {
    const wanted = [_][]const u8{ "dictation.status", "dictation.start", "dictation.stop", "dictation.openSettings", "dictation.downloadModel", "journal.tidy" };
    for (wanted) |name| {
        var found = false;
        for (command_names) |known| {
            if (std.mem.eql(u8, known, name)) found = true;
        }
        try std.testing.expect(found);
    }
}

test "embeddings.generate writes no chunks for an entry saved while it was being embedded" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const allocator = rig.app.store.allocator;
    try std.testing.expect(rig.app.store.db.exec(&.{.{ .sql = "UPDATE journal_entry SET updated_at = '2026-09-01T10:00:00.000Z' WHERE id = 1;" }}) == .ok);
    // Point the client at a port nobody listens on, so the worker comes back
    // with no vectors, whatever runs on this Mac.
    const saved_port = ollama.port;
    ollama.port = try ollama_server.freeTestPort(std.testing.io);
    defer ollama.port = saved_port;

    for ([_]bool{ true, false }) |saved_meanwhile| {
        rig.capture = .{};
        const invocation = native_sdk.bridge.Invocation{
            .request = .{ .id = "t-generate", .command = "embeddings.generate", .payload = "{\"id\":1}" },
            .source = .{},
        };
        try handleEmbeddingsGenerate(@ptrCast(&rig.app), invocation, rig.responder());
        var jobs: []*EmbedJob = &.{};
        var waited_ms: usize = 0;
        while (jobs.len == 0 and waited_ms < 20_000) : (waited_ms += 5) {
            std.Io.sleep(std.testing.io, .fromMilliseconds(5), .awake) catch {};
            jobs = rig.queue.takeAll(std.testing.io);
        }
        defer std.heap.page_allocator.free(jobs);
        try std.testing.expectEqual(@as(usize, 1), jobs.len);
        // What the model would have answered.
        const job = jobs[0];
        job.err = null;
        job.model_name = try allocator.dupe(u8, "nomic-embed-text:latest");
        job.vectors = try allocator.alloc([]f32, job.chunks.len);
        for (job.vectors) |*vector| vector.* = try allocator.dupe(f32, &.{ 0, 1, 0 });

        if (saved_meanwhile) {
            var output: [512]u8 = undefined;
            _ = try rig.app.store.save("{\"id\":1,\"title\":\"Morning walk\",\"date\":\"2026-08-28\",\"format\":\"plain\",\"chunk\":\"I walked.\",\"done\":true,\"wordCount\":2}", &output);
        }
        completeEmbedJob(&rig.app, job);
        try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"ok\":true") != null);

        if (saved_meanwhile) {
            try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"chunks\":0") != null);
            try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_embedding;"));
            try std.testing.expect(try rig.app.store.entryEmbeddingsStale(1));
        } else {
            // The next call reads the new text and writes it.
            try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"chunks\":1") != null);
            try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE chunk_text = 'I walked.';"));
            try std.testing.expect(!try rig.app.store.entryEmbeddingsStale(1));
        }
    }
}

test "embeddings.generate clears the chunks and summary an older version left for an emptied entry" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const store = &rig.app.store;
    for ([_]i64{ 1, 2 }) |id| {
        try store.replaceEmbeddings(id, &.{"The keeper told me a secret."}, &.{&.{ 1, 0, 0 }}, "nomic-embed-text:v1.5");
        try store.replaceSummary(id, "A secret from the keeper.", &.{ 1, 0, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
    }
    // The entry was emptied after its rows were made, and a Dream has marked it
    // done since, so only the pass at launch finds it.
    try std.testing.expect(store.db.exec(&.{
        .{ .sql = "UPDATE entry_embedding SET embedded_at = '2026-09-01T10:00:00.000Z' WHERE entry_id = 1;" },
        .{ .sql = "UPDATE entry_summary SET summarized_at = '2026-09-01T10:00:00.000Z' WHERE entry_id = 1;" },
        .{ .sql = "UPDATE journal_entry SET body = '', word_count = 0, updated_at = '2026-09-02T10:00:00.000Z' WHERE id = 1;" },
    }) == .ok);
    try store.markDreamed(.entry, 1);
    const pending = try store.listPendingDream(false);
    defer store.allocator.free(pending);
    for (pending) |item| try std.testing.expect(!(item.source == .entry and item.id == 1));
    var output: [512]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try store.listPendingEmbeddings("{}", &output), "\"ids\":[1") != null);

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-emptied", .command = "embeddings.generate", .payload = "{\"id\":1}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), invocation, rig.responder());
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"chunks\":0") != null);
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE entry_id = 1;"));
    try std.testing.expectEqual(@as(i64, 0), try store.countDataRows("SELECT count(*) AS n FROM entry_summary WHERE entry_id = 1;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_embedding WHERE entry_id = 2;"));
    try std.testing.expectEqual(@as(i64, 1), try store.countDataRows("SELECT count(*) AS n FROM entry_summary WHERE entry_id = 2;"));
}

/// A finished `generate_summary` job, as the worker leaves it for the loop
/// thread to complete. `summarized_at` is the time the summary was read at.
fn finishedSummaryJob(rig: *EmbedTestRig, entry_id: i64, summarized_at: []const u8, generation: u64) !*EmbedJob {
    const allocator = rig.app.store.allocator;
    const job = try allocator.create(EmbedJob);
    const chunks = try allocator.alloc([]const u8, 1);
    chunks[0] = try allocator.dupe(u8, "A stored summary.");
    const vector = try allocator.alloc(f32, 3);
    vector[0] = 0;
    vector[1] = 1;
    vector[2] = 0;
    const vectors = try allocator.alloc([]f32, 1);
    vectors[0] = vector;
    job.* = .{
        .kind = .generate_summary,
        .responder = rig.responder(),
        .request_id = try allocator.dupe(u8, "t-summary"),
        .entry_id = entry_id,
        .chunks = chunks,
        .vectors = vectors,
        .model_name = try allocator.dupe(u8, "nomic-embed-text:latest"),
        .summarized_at = try allocator.dupe(u8, summarized_at),
        .generation = generation,
    };
    return job;
}

fn summaryReadAt(store: *journal.Store, entry_id: i64) ![]u8 {
    const stored = (try store.summaryToReembed(entry_id)) orelse return error.TestUnexpectedResult;
    defer store.allocator.free(stored.text);
    return stored.summarized_at;
}

test "embeddings.generate with a summary id embeds the stored summary again and updates only the vector" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const old_vector = [_]f32{ 1, 0, 0 };
    try rig.app.store.replaceSummary(1, "A stored summary.", &old_vector, "qwen3:8b", "old-embed");
    try std.testing.expect(rig.app.store.db.exec(&.{.{ .sql = "UPDATE entry_summary SET embed_version = 0;" }}) == .ok);
    const read_at = try summaryReadAt(&rig.app.store, 1);
    defer rig.app.store.allocator.free(read_at);

    completeEmbedJob(&rig.app, try finishedSummaryJob(&rig, 1, read_at, rig.app.store.data_generation));
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"ok\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"updated\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"model\":\"nomic-embed-text:latest\"") != null);

    var output: [512]u8 = undefined;
    try std.testing.expect(std.mem.indexOf(u8, try rig.app.store.listPendingEmbeddings("{}", &output), "\"summaryIds\":[]") != null);
    try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_summary WHERE entry_id = 1 AND summary = 'A stored summary.' AND model = 'qwen3:8b' AND embed_model = 'nomic-embed-text:latest';"));
}

test "a summary embedded again does not overwrite a newer summary" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const first_vector = [_]f32{ 1, 0, 0 };
    try rig.app.store.replaceSummary(1, "A stored summary.", &first_vector, "qwen3:8b", "old-embed");
    try std.testing.expect(rig.app.store.db.exec(&.{.{ .sql = "UPDATE entry_summary SET embed_version = 0;" }}) == .ok);
    const read_at = try summaryReadAt(&rig.app.store, 1);
    defer rig.app.store.allocator.free(read_at);

    // Dream writes a newer summary while the first one is being embedded.
    std.Io.sleep(std.testing.io, .fromMilliseconds(20), .awake) catch {};
    const newer_vector = [_]f32{ 0, 0, 1 };
    try rig.app.store.replaceSummary(1, "A newer summary.", &newer_vector, "qwen3:8b", "nomic-embed-text:latest");

    completeEmbedJob(&rig.app, try finishedSummaryJob(&rig, 1, read_at, rig.app.store.data_generation));
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"ok\":true") != null);
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"updated\":false") != null);
    try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_summary WHERE entry_id = 1 AND summary = 'A newer summary.' AND embedding = x'00000000000000000000803f';"));
}

test "a summary embedded again after Delete all data writes nothing" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const vector = [_]f32{ 1, 0, 0 };
    try rig.app.store.replaceSummary(1, "A stored summary.", &vector, "qwen3:8b", "old-embed");
    try std.testing.expect(rig.app.store.db.exec(&.{.{ .sql = "UPDATE entry_summary SET embed_version = 0;" }}) == .ok);
    const read_at = try summaryReadAt(&rig.app.store, 1);
    defer rig.app.store.allocator.free(read_at);

    const stale_generation = rig.app.store.data_generation;
    var output: [512]u8 = undefined;
    _ = try rig.app.store.deleteEmbeddings(&output);
    completeEmbedJob(&rig.app, try finishedSummaryJob(&rig, 1, read_at, stale_generation));
    // The message the frontend reads as "a delete ran while this call was out".
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "Journal data was deleted.") != null);
    try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows("SELECT count(*) AS n FROM entry_summary;"));
}

test "a summary that Ollama could not embed answers with the messages the frontend retries on" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const cases = [_]struct { err: anyerror, message: []const u8 }{
        .{ .err = error.OllamaNotRunning, .message = "Local AI is not running." },
        .{ .err = error.OllamaTimeout, .message = "Local AI did not answer in time." },
        .{ .err = error.ModelNotPulled, .message = "The embedding model is not downloaded." },
        .{ .err = error.InvalidResponse, .message = "Embedding failed." },
    };
    for (cases) |case| {
        rig.capture = .{};
        const job = try finishedSummaryJob(&rig, 1, "2026-01-01T00:00:00.000Z", rig.app.store.data_generation);
        job.err = case.err;
        completeEmbedJob(&rig.app, job);
        try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"ok\":false") != null);
        try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), case.message) != null);
    }
}

test "embeddings.generate with a summary id answers at once when there is nothing to embed" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    const vector = [_]f32{ 1, 0, 0 };
    try rig.app.store.replaceSummary(1, "A stored summary.", &vector, "qwen3:8b", "nomic-embed-text:latest");

    const current = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-current", .command = "embeddings.generate", .payload = "{\"summaryId\":1}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), current, rig.responder());
    // The summary is current, so no worker and no Ollama call.
    try std.testing.expect(rig.capture.done.load(.acquire));
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"updated\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "\"ok\":true") != null);

    rig.capture = .{};
    const missing = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-missing-summary", .command = "embeddings.generate", .payload = "{\"summaryId\":2}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), missing, rig.responder());
    try std.testing.expect(rig.capture.done.load(.acquire));
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "Summary not found.") != null);
}

test "embeddings.generate with a summary id refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;

    const invocation = native_sdk.bridge.Invocation{
        .request = .{ .id = "t-summary-locked", .command = "embeddings.generate", .payload = "{\"summaryId\":1}" },
        .source = .{},
    };
    try handleEmbeddingsGenerate(@ptrCast(&rig.app), invocation, rig.responder());
    try std.testing.expect(rig.capture.done.load(.acquire));
    try std.testing.expect(std.mem.indexOf(u8, rig.capture.body(), "Sage is locked.") != null);
}

const TopicCall = struct {
    name: []const u8,
    payload: []const u8,
    handler: *const fn (*anyopaque, native_sdk.bridge.Invocation, []u8) anyerror![]const u8,
};

const topic_calls = [_]TopicCall{
    .{ .name = "memory.topics", .payload = "{}", .handler = handleMemoryTopics },
    .{ .name = "memory.topic", .payload = "{\"id\":0}", .handler = handleMemoryTopic },
    .{ .name = "memory.topicSave", .payload = "{\"name\":\"Mom\",\"kind\":\"person\"}", .handler = handleMemoryTopicSave },
    .{ .name = "memory.topicMerge", .payload = "{\"into\":1,\"from\":2}", .handler = handleMemoryTopicMerge },
    .{ .name = "memory.topicDelete", .payload = "{\"id\":1}", .handler = handleMemoryTopicDelete },
};

test "the topic commands are in both command lists, in order, and none is a bridge command in an old build" {
    var found: usize = 0;
    for (command_names, 0..) |name, index| {
        if (std.mem.eql(u8, name, "memory.search")) {
            for (topic_calls, 0..) |call, offset| {
                try std.testing.expectEqualStrings(call.name, command_names[index + 1 + offset]);
                found += 1;
            }
        }
    }
    try std.testing.expectEqual(topic_calls.len, found);
}

test "the topic commands answer in a memory build and are refused in one without memory" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;

    if (build_options.memory_enabled) {
        const saved = native_sdk.bridge.Invocation{
            .request = .{ .id = "t-topic-save", .command = "memory.topicSave", .payload = topic_calls[2].payload },
            .source = .{},
        };
        try std.testing.expectEqualStrings("{\"ok\":true,\"id\":1}", try handleMemoryTopicSave(@ptrCast(&rig.app), saved, &output));
        const listed = native_sdk.bridge.Invocation{ .request = .{ .id = "t-topics", .command = "memory.topics", .payload = "{}" }, .source = .{} };
        try std.testing.expect(std.mem.indexOf(u8, try handleMemoryTopics(@ptrCast(&rig.app), listed, &output), "\"name\":\"Mom\"") != null);
        const one = native_sdk.bridge.Invocation{ .request = .{ .id = "t-topic", .command = "memory.topic", .payload = "{\"id\":1}" }, .source = .{} };
        try std.testing.expect(std.mem.indexOf(u8, try handleMemoryTopic(@ptrCast(&rig.app), one, &output), "\"pageText\"") != null);
        const merge = native_sdk.bridge.Invocation{ .request = .{ .id = "t-merge", .command = "memory.topicMerge", .payload = "{\"into\":1,\"from\":2}" }, .source = .{} };
        try std.testing.expectError(error.NotFound, handleMemoryTopicMerge(@ptrCast(&rig.app), merge, &output));
        const delete = native_sdk.bridge.Invocation{ .request = .{ .id = "t-delete", .command = "memory.topicDelete", .payload = "{\"id\":1}" }, .source = .{} };
        try std.testing.expectEqualStrings("{\"ok\":true,\"deleted\":true}", try handleMemoryTopicDelete(@ptrCast(&rig.app), delete, &output));
    } else {
        for (topic_calls) |call| {
            const invocation = native_sdk.bridge.Invocation{ .request = .{ .id = "t-topic", .command = call.name, .payload = call.payload }, .source = .{} };
            try std.testing.expectError(error.MemoryUnavailable, call.handler(@ptrCast(&rig.app), invocation, &output));
        }
    }
}

test "the topic commands refuse while Sage is locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    rig.app.lock.unlocked = false;
    for (topic_calls) |call| {
        const invocation = native_sdk.bridge.Invocation{ .request = .{ .id = "t-topic-locked", .command = call.name, .payload = call.payload }, .source = .{} };
        try std.testing.expectError(error.Locked, call.handler(@ptrCast(&rig.app), invocation, &output));
    }
}

test "GET /memory/about and POST /memory/topics/search are for memory builds and refuse while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();

    const about = try agentReply(&rig.app, .{ .kind = .memory_about, .stream = undefined });
    defer std.testing.allocator.free(about);
    const search = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .topics,
        .query = try std.testing.allocator.dupe(u8, "How is Priya?"),
        .err = error.OllamaNotRunning,
    });
    defer std.testing.allocator.free(search);
    if (build_options.memory_enabled) {
        try std.testing.expect(std.mem.indexOf(u8, about, "200 OK") != null);
        try std.testing.expect(std.mem.indexOf(u8, about, "{\"text\":\"\"}") != null);
        // A topic is found by its name when the query could not be embedded.
        try std.testing.expect(std.mem.indexOf(u8, search, "200 OK") != null);
        try std.testing.expect(std.mem.indexOf(u8, search, "\"keywordOnly\":true") != null);
        try std.testing.expect(std.mem.indexOf(u8, search, "\"results\":[]") != null);
    } else {
        try std.testing.expect(std.mem.indexOf(u8, about, "404") != null);
        try std.testing.expect(std.mem.indexOf(u8, search, "404") != null);
    }

    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try markScrubPending(&rig.app, true);
    const locked_about = try agentReply(&rig.app, .{ .kind = .memory_about, .stream = undefined });
    defer std.testing.allocator.free(locked_about);
    const locked_search = try agentReply(&rig.app, .{
        .kind = .search_ready,
        .stream = undefined,
        .target = .topics,
        .query = try std.testing.allocator.dupe(u8, "How is Priya?"),
        .err = error.OllamaNotRunning,
    });
    defer std.testing.allocator.free(locked_search);
    for ([_][]const u8{ locked_about, locked_search }) |reply| {
        try std.testing.expect(std.mem.indexOf(u8, reply, "409") != null);
        try std.testing.expect(std.mem.indexOf(u8, reply, "\"error\":\"locked\"") != null);
    }
}

const recall_mod = @import("recall.zig");

/// A recall job for `wire`, which the job owns.
fn recallJob(kind: agent_server.Job.Kind, wire: recall_mod.Wire) !agent_server.Job {
    const request = try std.testing.allocator.create(recall_mod.Request);
    errdefer std.testing.allocator.destroy(request);
    request.* = (try recall_mod.fromWire(std.testing.allocator, wire)).?;
    return .{ .kind = kind, .stream = undefined, .recall = request };
}

/// A page for Priya, who is pinned, and a summary for entry 1.
fn insertRecallFixture(app: *App) !void {
    try std.testing.expect(app.store.db.exec(&.{
        .{ .sql = "INSERT INTO topic (id, kind, name, origin, pinned) VALUES (1, 'person', 'Priya', 'dream', 1);" },
        .{ .sql = "INSERT INTO topic_line (topic_id, text, origin, pinned) VALUES (1, 'Priya bakes bread.', 'user', 1);" },
    }) == .ok);
    try app.store.replaceSummary(1, "Walked without headphones.", &.{ 1, 0, 0 }, "qwen3:8b", "nomic-embed-text:v1.5");
}

test "an embedding worker hands a recall back to its own answer" {
    try std.testing.expectEqual(agent_server.Job.Kind.memory_recall_ready, embeddedKind(.memory_recall));
    try std.testing.expectEqual(agent_server.Job.Kind.search_ready, embeddedKind(.search));
}

test "POST /memory/recall answers a short message with the pages the conversation names and no search of sources" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try insertRecallFixture(&rig.app);

    const reply = try agentReply(&rig.app, try recallJob(.memory_recall, .{
        .texts = &.{ "I saw Priya.", "what about her?" },
        .latest = "what about her?",
        .wantAbout = true,
    }));
    defer std.testing.allocator.free(reply);
    if (!build_options.memory_enabled) {
        try std.testing.expect(std.mem.indexOf(u8, reply, "404") != null);
        return;
    }
    try std.testing.expect(std.mem.indexOf(u8, reply, "200 OK") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "\"about\":null,\"topics\":[{\"id\":1,\"name\":\"Priya\",\"kind\":\"person\",\"pageText\":\"written ") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, ": Priya bakes bread.") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "\"sources\":[],\"keywordOnly\":false}") != null);
    // Nothing was handed to an embedding worker: the job is answered where it began.
    try std.testing.expectEqual(@as(u32, 0), rig.probe.wakes.load(.monotonic));

    // The session holds the page already, so it is not sent again.
    const held = try agentReply(&rig.app, try recallJob(.memory_recall, .{
        .texts = &.{ "I saw Priya.", "what about her?" },
        .latest = "what about her?",
        .known = &.{"topic-1"},
    }));
    defer std.testing.allocator.free(held);
    try std.testing.expect(std.mem.indexOf(u8, held, "\"topics\":[],\"sources\":[],\"keywordOnly\":false}") != null);
}

test "POST /memory/recall adds sources once its query is embedded, and answers without them when it could not be" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try insertRecallFixture(&rig.app);

    var found = try recallJob(.memory_recall_ready, .{ .texts = &.{"What did I write about my morning walk"}, .latest = "What did I write about my morning walk" });
    const vectors = try std.testing.allocator.alloc([]f32, 1);
    vectors[0] = try std.testing.allocator.dupe(f32, &.{ 1, 0, 0 });
    found.vectors = vectors;
    const reply = try agentReply(&rig.app, found);
    defer std.testing.allocator.free(reply);

    var failed = try recallJob(.memory_recall_ready, .{ .texts = &.{"What did I write about my morning walk"}, .latest = "What did I write about my morning walk" });
    failed.err = error.OllamaNotRunning;
    const failure = try agentReply(&rig.app, failed);
    defer std.testing.allocator.free(failure);

    if (!build_options.memory_enabled) {
        try std.testing.expect(std.mem.indexOf(u8, reply, "404") != null);
        try std.testing.expect(std.mem.indexOf(u8, failure, "404") != null);
        return;
    }
    try std.testing.expect(std.mem.indexOf(u8, reply, "200 OK") != null);
    try std.testing.expect(std.mem.indexOf(u8, reply, "\"sources\":[{\"id\":\"entry-1\",\"date\":\"2026-08-28\",\"title\":\"Morning walk\",\"text\":\"Walked without headphones.\"}],\"keywordOnly\":false}") != null);
    // A query that could not be embedded is not an error.
    try std.testing.expect(std.mem.indexOf(u8, failure, "200 OK") != null);
    try std.testing.expect(std.mem.indexOf(u8, failure, "\"sources\":[],\"keywordOnly\":true}") != null);
    try std.testing.expect(std.mem.indexOf(u8, failure, "embed_failed") == null);
}

test "POST /memory/recall refuses while locked" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    var output: [8192]u8 = undefined;
    _ = try rig.app.lock.setPassword("{\"next\":\"correct horse\"}", null, &output);
    try markScrubPending(&rig.app, true);
    for ([_]agent_server.Job.Kind{ .memory_recall, .memory_recall_ready }) |kind| {
        const reply = try agentReply(&rig.app, try recallJob(kind, .{ .texts = &.{"hello"}, .latest = "hello" }));
        defer std.testing.allocator.free(reply);
        try std.testing.expect(std.mem.indexOf(u8, reply, "409") != null);
        try std.testing.expect(std.mem.indexOf(u8, reply, "\"error\":\"locked\"") != null);
    }
}

test "the move into Your notes runs in a memory build once Sage is unlocked, settled, and not securing" {
    var rig: EmbedTestRig = undefined;
    try rig.init();
    defer rig.deinit();
    try std.testing.expect(rig.app.store.db.exec(&.{.{
        .sql = "INSERT INTO semantic_fact (kind, subject, fact, source_type, source_id, model, pinned) VALUES ('profile', 'user', 'Is vegetarian', 'user', 0, 'm', 1);",
    }}) == .ok);
    const old_rows = "SELECT count(*) AS n FROM semantic_fact;";

    rig.app.lock.unlocked = false;
    moveOldMemories(&rig.app);
    try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows(old_rows));
    rig.app.lock.unlocked = true;

    // A rewrite, a rebuild without encryption, and a scrub each mean it is securing.
    for ([_]*bool{ &rig.app.rewrite_pending, &rig.app.disable_pending, &rig.app.scrub_pending }) |flag| {
        flag.* = true;
        moveOldMemories(&rig.app);
        try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows(old_rows));
        flag.* = false;
    }

    // The memory mode has not settled, so an old memory reset may still be coming.
    rig.app.memory_mode_ready = false;
    moveOldMemories(&rig.app);
    try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows(old_rows));
    rig.app.memory_mode_ready = true;

    moveOldMemories(&rig.app);
    if (build_options.memory_enabled) {
        try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows(old_rows));
        try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM topic_note WHERE topic_id = 0;"));
        try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows("SELECT count(*) AS n FROM app_setting WHERE key = 'memory.moved_to_notes' AND value = 'done';"));
    } else {
        // A build without memory deletes the old rows when it resets, and never moves them.
        try std.testing.expectEqual(@as(i64, 1), try rig.app.store.countDataRows(old_rows));
        try std.testing.expectEqual(@as(i64, 0), try rig.app.store.countDataRows("SELECT count(*) AS n FROM topic_note;"));
    }
}
