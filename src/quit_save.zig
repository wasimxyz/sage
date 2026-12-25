const std = @import("std");
const builtin = @import("builtin");
const objc = @import("objc.zig");

/// The page saves an entry one second after the last key. Quitting ends the
/// process a few milliseconds after it is asked, and the page hears nothing
/// first, so the words typed since the last save were lost.
///
/// Sage now holds a quit until the page has saved. There are two ways out,
/// and the Native SDK's macOS host offers a hook for neither, so Sage adds
/// its own to the host's classes:
///
/// - Sage > Quit Sage, the Dock's Quit, log out, restart, an update, and
///   SIGTERM all call `terminate:`. AppKit first asks the app delegate
///   `applicationShouldTerminate:`. The host's delegate has no such method,
///   so Sage adds one. It answers "later", and Sage tells AppKit to go on
///   when the page is done.
/// - Closing the window quits Sage too. AppKit asks the window's delegate
///   `windowShouldClose:`. Sage replaces the host's method with one that
///   answers no, and closes the window itself when the page is done.
///
/// Either way the page gets `quit:pending`, saves, and answers `quit.saved`.
/// A clock ends the wait if the page cannot answer.
///
/// AppKit asks `applicationShouldTerminate:` once. A second `terminate:`
/// while the first one waits quits at once, so asking twice ends the wait.
///
/// The host's names are private and can change in any SDK release. Each is
/// checked by name and type before Sage touches it. If one is missing or
/// changed, Sage leaves that way out as it is. A test pins them against the
/// pinned SDK's source.
pub const Callbacks = struct {
    /// Sage was asked to quit. Tell the page to save, and answer whether it
    /// was told. False means there is nothing to wait for, and Sage quits at
    /// once.
    ask_page: *const fn (context: *anyopaque) bool,
};

/// How long a quit waits for the page to save the open entry. The page
/// normally answers far sooner, so this only limits a page that cannot answer.
pub const wait_seconds: f64 = 1;

const app_delegate_class_name = "NativeSdkAppDelegate";
const window_delegate_class_name = "NativeSdkWindowDelegate";
const target_class_name = "SageQuitSaveTarget";

/// `NSApplicationTerminateReply`.
const terminate_now: u64 = 1;
const terminate_later: u64 = 2;

/// What waits for the page.
const Pending = enum {
    none,
    /// The window was asked to close. Sage closes it when the wait ends.
    close,
    /// AppKit was asked to terminate. Sage tells it to go on when the wait ends.
    terminate,
};

const ShouldCloseFn = *const fn (self: ?*anyopaque, cmd: *anyopaque, sender: ?*anyopaque) callconv(.c) bool;

var installed = false;
var callbacks: ?Callbacks = null;
var callback_context: ?*anyopaque = null;
var target: ?*anyopaque = null;
var common_modes: ?*anyopaque = null;
var host_should_close: ?ShouldCloseFn = null;
var pending: Pending = .none;
/// The window a `.close` wait will close. Sage retains it for the wait.
var closing_window: ?*anyopaque = null;

/// Add Sage's hooks to the host. Call it once, on the main thread. It does
/// nothing without the macOS host, such as in tests.
pub fn install(context: *anyopaque, next: Callbacks) void {
    if (builtin.os.tag != .macos or installed) return;
    const api = objc.load() orelse return;
    callbacks = next;
    callback_context = context;
    target = createTarget(api) orelse return;
    common_modes = commonModes(api) orelse return;
    installTerminateHook(api);
    installCloseHook(api);
    installed = true;
}

/// The page answered `quit:pending`. The quit goes on from the run loop, not
/// from inside the bridge call that carried the answer.
pub fn saved() void {
    if (pending == .none) return;
    const api = objc.load() orelse return;
    const receiver = target orelse return;
    objc.msgVoidSelIdDelayModes(
        api,
        receiver,
        objc.sel(api, "performSelector:withObject:afterDelay:inModes:"),
        objc.sel(api, "finishWait:"),
        null,
        0,
        common_modes,
    );
}

/// Whether a quit is waiting for the page.
pub fn waiting() bool {
    return pending != .none;
}

fn createTarget(api: objc.Api) ?*anyopaque {
    const nsobject = api.get_class("NSObject") orelse return null;
    const cls = api.allocate_class_pair(nsobject, target_class_name, 0) orelse return null;
    // Both end the wait: the first when the page answered, the second when
    // the clock ran out.
    if (!api.add_method(cls, objc.sel(api, "finishWait:"), @ptrCast(&finishWaitImp), "v@:@")) return null;
    if (!api.add_method(cls, objc.sel(api, "waitOver:"), @ptrCast(&finishWaitImp), "v@:@")) return null;
    api.register_class_pair(cls);
    const allocated = objc.msg(api, cls, objc.sel(api, "alloc")) orelse return null;
    return objc.msg(api, allocated, objc.sel(api, "init"));
}

/// The run loop modes the wait's clock runs in: the common modes. While
/// AppKit waits for the answer to `applicationShouldTerminate:` it runs the
/// modal panel mode, which is one of them. Made once and kept.
fn commonModes(api: objc.Api) ?*anyopaque {
    const array_class = api.get_class("NSArray") orelse return null;
    // `NSRunLoopCommonModes` is this string.
    const common = objc.nsString(api, "kCFRunLoopCommonModes") orelse return null;
    const array = objc.msg1(api, array_class, objc.sel(api, "arrayWithObject:"), common) orelse return null;
    return objc.msg(api, array, objc.sel(api, "retain"));
}

/// The host's app delegate has no `applicationShouldTerminate:`, so add one.
/// If a later SDK has its own, `class_addMethod` refuses and the host's stays.
fn installTerminateHook(api: objc.Api) void {
    const cls = api.get_class(app_delegate_class_name) orelse return;
    _ = api.add_method(cls, objc.sel(api, "applicationShouldTerminate:"), @ptrCast(&shouldTerminateImp), "Q@:@");
}

fn installCloseHook(api: objc.Api) void {
    const cls = api.get_class(window_delegate_class_name) orelse return;
    const method = api.get_instance_method(cls, objc.sel(api, "windowShouldClose:")) orelse return;
    const types = api.method_type_encoding(method) orelse return;
    if (!isShouldCloseEncoding(std.mem.span(types))) return;
    const previous = api.method_set_implementation(method, @ptrCast(&shouldCloseImp)) orelse return;
    host_should_close = @ptrCast(@alignCast(previous));
}

/// `- (BOOL)windowShouldClose:(NSWindow *)sender`. BOOL is `B` on Apple
/// silicon and `c` on Intel.
fn isShouldCloseEncoding(types: []const u8) bool {
    return std.mem.eql(u8, types, "B24@0:8@16") or std.mem.eql(u8, types, "c24@0:8@16");
}

fn shouldTerminateImp(self: ?*anyopaque, cmd: *anyopaque, sender: ?*anyopaque) callconv(.c) u64 {
    _ = self;
    _ = cmd;
    _ = sender;
    return if (beginWait(.terminate)) terminate_later else terminate_now;
}

fn shouldCloseImp(self: ?*anyopaque, cmd: *anyopaque, sender: ?*anyopaque) callconv(.c) bool {
    const original = host_should_close orelse return true;
    // The host said no, or hid the window instead. Nothing quits.
    if (!original(self, cmd, sender)) return false;
    if (!beginWait(.close)) return true;
    if (pending == .close and closing_window == null) {
        if (objc.load()) |api| closing_window = objc.msg(api, sender, objc.sel(api, "retain"));
    }
    return false;
}

/// Start waiting for the page, or join the wait that is already on. False
/// when Sage should quit at once: there is no page to wait for, or no clock.
/// Sage never waits without a clock.
fn beginWait(asked: Pending) bool {
    if (pending != .none) {
        pending = joined(pending, asked);
        return true;
    }
    const next = callbacks orelse return false;
    const context = callback_context orelse return false;
    if (!startClock()) return false;
    if (!next.ask_page(context)) {
        cancelClock();
        return false;
    }
    pending = asked;
    return true;
}

/// A second request to quit while the first one waits. A terminate wins over
/// a window close: AppKit then waits for its own answer, and terminating
/// closes the window anyway. A window close during a terminate changes
/// nothing.
fn joined(current: Pending, asked: Pending) Pending {
    if (current == .terminate or asked == .terminate) return .terminate;
    return current;
}

fn startClock() bool {
    const api = objc.load() orelse return false;
    const receiver = target orelse return false;
    const modes = common_modes orelse return false;
    objc.msgVoidSelIdDelayModes(
        api,
        receiver,
        objc.sel(api, "performSelector:withObject:afterDelay:inModes:"),
        objc.sel(api, "waitOver:"),
        null,
        wait_seconds,
        modes,
    );
    return true;
}

/// Drop the clock and an answer that is on its way to the run loop.
fn cancelClock() void {
    const api = objc.load() orelse return;
    const receiver = target orelse return;
    const nsobject = api.get_class("NSObject") orelse return;
    _ = objc.msg1(api, nsobject, objc.sel(api, "cancelPreviousPerformRequestsWithTarget:"), receiver);
}

/// The page answered or the clock ran out. Go on with the quit.
fn finishWaitImp(self: ?*anyopaque, cmd: *anyopaque, arg: ?*anyopaque) callconv(.c) void {
    _ = self;
    _ = cmd;
    _ = arg;
    const what = pending;
    if (what == .none) return;
    pending = .none;
    cancelClock();
    const api = objc.load() orelse return;
    const window = closing_window;
    closing_window = null;
    defer if (window) |held| objc.msgVoid(api, held, objc.sel(api, "release"));
    switch (what) {
        .none => {},
        // `close` does not ask `windowShouldClose:` again. The host's own
        // teardown runs from here, as it did before.
        .close => if (window) |held| objc.msgVoid(api, held, objc.sel(api, "close")),
        .terminate => {
            const app_class = api.get_class("NSApplication") orelse return;
            const app = objc.msg(api, app_class, objc.sel(api, "sharedApplication")) orelse return;
            objc.msgVoidBool(api, app, objc.sel(api, "replyToApplicationShouldTerminate:"), true);
        },
    }
}

test "a terminate that arrives during a window close wait takes it over" {
    try std.testing.expectEqual(Pending.terminate, joined(.close, .terminate));
    try std.testing.expectEqual(Pending.terminate, joined(.terminate, .close));
    try std.testing.expectEqual(Pending.terminate, joined(.terminate, .terminate));
    try std.testing.expectEqual(Pending.close, joined(.close, .close));
}

test "nothing waits and the answer does nothing without the macOS host" {
    try std.testing.expect(!installed);
    try std.testing.expect(!waiting());
    // Nothing is installed, so there is no page to ask and no clock.
    try std.testing.expect(!beginWait(.terminate));
    try std.testing.expect(!beginWait(.close));
    saved();
    try std.testing.expect(!waiting());
}

test "windowShouldClose: is matched on both Mac chips and nothing else" {
    try std.testing.expect(isShouldCloseEncoding("B24@0:8@16"));
    try std.testing.expect(isShouldCloseEncoding("c24@0:8@16"));
    try std.testing.expect(!isShouldCloseEncoding("v24@0:8@16"));
    try std.testing.expect(!isShouldCloseEncoding("B16@0:8"));
}

fn sdkClassBody(comptime name: []const u8) ![]const u8 {
    const source = @embedFile("sdk_appkit_host");
    const start = std.mem.indexOf(u8, source, "@implementation " ++ name ++ "\n") orelse return error.TestExpectedEqual;
    const body = source[start..];
    const end = std.mem.indexOf(u8, body, "\n@end\n") orelse return error.TestExpectedEqual;
    return body[0..end];
}

test "the pinned SDK's app delegate leaves applicationShouldTerminate: to Sage" {
    const source = @embedFile("sdk_appkit_host");
    try std.testing.expect(std.mem.indexOf(u8, source, "@interface " ++ app_delegate_class_name ++ " : NSObject <NSApplicationDelegate>") != null);
    // The host makes this delegate NSApp's unless something else already is.
    try std.testing.expect(std.mem.indexOf(u8, source, "NSApp.delegate = reopenDelegate;") != null);
    try std.testing.expect(std.mem.indexOf(u8, source, "applicationShouldTerminate") == null);
    _ = try sdkClassBody(app_delegate_class_name);
}

test "the pinned SDK's window delegate still decides a close in windowShouldClose:" {
    const body = try sdkClassBody(window_delegate_class_name);
    try std.testing.expect(std.mem.indexOf(u8, body, "- (BOOL)windowShouldClose:(NSWindow *)sender {") != null);
    // Closing the last window is what quits, from `windowWillClose:`.
    const will_close = std.mem.indexOf(u8, body, "- (void)windowWillClose:(NSNotification *)notification {") orelse return error.TestExpectedEqual;
    try std.testing.expect(std.mem.indexOf(u8, body[will_close..], "[self.host emitShutdown];") != null);
}

test "the pinned SDK quits through terminate: from the menu, SIGTERM, and an update" {
    const source = @embedFile("sdk_appkit_host");
    try std.testing.expect(std.mem.indexOf(u8, source, "action:@selector(terminate:) key:@\"q\"") != null);
    const sigterm = std.mem.indexOf(u8, source, "dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue())") orelse return error.TestExpectedEqual;
    try std.testing.expect(std.mem.indexOf(u8, source[sigterm..], "[NSApp terminate:nil];") != null);
    // The header declares the method first. The last match is its body.
    const update = std.mem.lastIndexOf(u8, source, "- (void)installDownloadedUpdate:") orelse return error.TestExpectedEqual;
    const launched = std.mem.indexOf(u8, source[update..], "[installer launchAndReturnError:&launchError]") orelse return error.TestExpectedEqual;
    try std.testing.expect(std.mem.indexOf(u8, source[update + launched ..], "dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });") != null);
}
