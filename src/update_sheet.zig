const std = @import("std");
const builtin = @import("builtin");
const objc = @import("objc.zig");
const window_chrome = @import("window.zig");

/// The Native SDK's macOS host shows the update sheets, and Sage gets no
/// say in them. Three things go wrong while an update downloads:
///
/// - The download sheet never shows. When the user clicks Install Update,
///   the "A new version" sheet is still the key window, so the host's
///   `updatePresentationWindow` picks that closing sheet. The download sheet
///   goes on top of it and closes with it. The window stays grey until the
///   download finishes, and Sage looks frozen.
/// - With Sage's window minimized, the host finds no window and shows each
///   sheet as a modal panel. It does that inside a main-queue block, and
///   the download's completion waits on the main queue, so the download
///   panel never closes and the update never installs. Only Cancel ends it.
/// - The sheet has an indeterminate bar, so it shows no progress.
///
/// Sage replaces the host's private `updatePresentationWindow` method. The
/// host calls it after it builds the download sheet and before it shows it,
/// so the replacement fixes all three. It walks from the host's choice up to
/// the window the sheet is attached to. When there is none, it brings Sage's
/// window back and uses that. It also gives the download sheet Sage's text
/// and a progress circle, and a timer fills the circle from the download's
/// byte count.
///
/// The host's names are private and can change in any SDK release. Each
/// method is checked by name and type before the swap. If one is missing
/// or changed, Sage leaves the host as it is. A test pins them against the
/// pinned SDK's source.
pub const title_text = "Updating Sage…";
pub const message_text = "Sage will restart when the update is ready.";

const host_class_name = "NativeSdkAppKitHost";
const ns_progress_indicator_style_spinning: u64 = 1;
const circle_size: f64 = 32;
const tick_seconds: f64 = 0.1;

/// Every host method Sage calls, with its Objective-C type encoding.
const HostMethod = struct { name: [:0]const u8, types: [:0]const u8 };
const host_methods = [_]HostMethod{
    .{ .name = "updatePresentationWindow", .types = "@16@0:8" },
    .{ .name = "updateDownloadAlert", .types = "@16@0:8" },
    .{ .name = "updateDownloadTask", .types = "@16@0:8" },
    .{ .name = "updateExpectedArchiveBytes", .types = "Q16@0:8" },
};

const PresentationWindowFn = *const fn (self: ?*anyopaque, cmd: *anyopaque) callconv(.c) ?*anyopaque;

var installed = false;
var host_presentation_window: ?PresentationWindowFn = null;
var timer_target: ?*anyopaque = null;
var timer: ?*anyopaque = null;
/// The host, the download sheet Sage restyled, and its circle. Sage
/// retains the sheet so a later sheet can't reuse its address.
var tracked_host: ?*anyopaque = null;
var tracked_alert: ?*anyopaque = null;
var tracked_circle: ?*anyopaque = null;

/// Swap in Sage's `updatePresentationWindow`. Call it once, on the main
/// thread, before the first update check. It does nothing without the
/// macOS host, such as in tests.
pub fn install() void {
    if (builtin.os.tag != .macos) return;
    if (installed) return;
    const api = objc.load() orelse return;
    const host_class = api.get_class(host_class_name) orelse return;
    for (host_methods) |expected| {
        const method = api.get_instance_method(host_class, objc.sel(api, expected.name)) orelse return;
        const types = api.method_type_encoding(method) orelse return;
        if (!std.mem.eql(u8, std.mem.span(types), expected.types)) return;
    }
    timer_target = createTimerTarget(api) orelse return;
    const method = api.get_instance_method(host_class, objc.sel(api, "updatePresentationWindow")) orelse return;
    const previous = api.method_set_implementation(method, @ptrCast(&presentationWindowImp)) orelse return;
    host_presentation_window = @ptrCast(@alignCast(previous));
    installed = true;
}

fn createTimerTarget(api: objc.Api) ?*anyopaque {
    const nsobject = api.get_class("NSObject") orelse return null;
    const cls = api.allocate_class_pair(nsobject, "SageUpdateSheetTarget", 0) orelse return null;
    if (!api.add_method(cls, objc.sel(api, "tick:"), @ptrCast(&tickImp), "v@:@")) return null;
    api.register_class_pair(cls);
    const allocated = objc.msg(api, cls, objc.sel(api, "alloc")) orelse return null;
    return objc.msg(api, allocated, objc.sel(api, "init"));
}

fn presentationWindowImp(self: ?*anyopaque, cmd: *anyopaque) callconv(.c) ?*anyopaque {
    const original = host_presentation_window orelse return null;
    const chosen = original(self, cmd);
    const api = objc.load() orelse return chosen;
    restyleDownloadSheet(api, self);
    return attachedWindow(api, chosen) orelse shownAppWindow(api);
}

/// The window at the bottom of the sheet chain, or null when the host found
/// no window or only a sheet with no parent, which is closing.
fn attachedWindow(api: objc.Api, chosen: ?*anyopaque) ?*anyopaque {
    var window = chosen orelse return null;
    const parent_sel = objc.sel(api, "sheetParent");
    while (objc.msg(api, window, parent_sel)) |parent| window = parent;
    if (objc.msgReturnsBool(api, window, objc.sel(api, "isSheet"))) return null;
    return window;
}

/// Sage's window, unhidden, out of the Dock, and in front, so the sheet has
/// somewhere to go. Null only if Sage has no window, and then the host
/// shows a modal panel as before.
fn shownAppWindow(api: objc.Api) ?*anyopaque {
    const window = window_chrome.appWindow(api) orelse return null;
    const ns_app_class = api.get_class("NSApplication") orelse return null;
    const app = objc.msg(api, ns_app_class, objc.sel(api, "sharedApplication")) orelse return null;
    if (objc.msgReturnsBool(api, app, objc.sel(api, "isHidden"))) {
        _ = objc.msg1(api, app, objc.sel(api, "unhide:"), null);
    }
    if (objc.msgReturnsBool(api, window, objc.sel(api, "isMiniaturized"))) {
        _ = objc.msg1(api, window, objc.sel(api, "deminiaturize:"), null);
    }
    _ = objc.msg1(api, window, objc.sel(api, "makeKeyAndOrderFront:"), null);
    return window;
}

/// Give the host's download sheet Sage's text and a progress circle, once,
/// before the host shows it. Other update sheets are left alone.
fn restyleDownloadSheet(api: objc.Api, host: ?*anyopaque) void {
    const alert = objc.msg(api, host, objc.sel(api, "updateDownloadAlert")) orelse return;
    if (alert == tracked_alert) return;
    const window = objc.msg(api, alert, objc.sel(api, "window")) orelse return;
    if (objc.msgReturnsBool(api, window, objc.sel(api, "isVisible"))) return;

    // The alert copies the strings and keeps the circle, so Sage lets go of
    // its own references at the end.
    const title = objc.nsString(api, title_text) orelse return;
    defer release(api, title);
    const message = objc.nsString(api, message_text) orelse return;
    defer release(api, message);
    const circle = progressCircle(api, archiveBytes(api, host)) orelse return;
    defer release(api, circle);
    _ = objc.msg1(api, alert, objc.sel(api, "setMessageText:"), title);
    _ = objc.msg1(api, alert, objc.sel(api, "setInformativeText:"), message);
    _ = objc.msg1(api, alert, objc.sel(api, "setAccessoryView:"), circle);

    stopTracking(api);
    tracked_host = host;
    tracked_alert = objc.msg(api, alert, objc.sel(api, "retain"));
    // The retained alert keeps the circle alive while Sage tracks it.
    tracked_circle = circle;
    startTimer(api);
}

fn release(api: objc.Api, object: *anyopaque) void {
    objc.msgVoid(api, object, objc.sel(api, "release"));
}

fn archiveBytes(api: objc.Api, host: ?*anyopaque) u64 {
    const value = objc.msgInt(api, host, objc.sel(api, "updateExpectedArchiveBytes"));
    return @bitCast(value);
}

/// A circle that fills from 0 to the signed archive size. Without a size
/// it spins instead.
fn progressCircle(api: objc.Api, total_bytes: u64) ?*anyopaque {
    const cls = api.get_class("NSProgressIndicator") orelse return null;
    const allocated = objc.msg(api, cls, objc.sel(api, "alloc")) orelse return null;
    const frame: objc.CGRect = .{ .origin = .{ .x = 0, .y = 0 }, .size = .{ .width = circle_size, .height = circle_size } };
    const circle = objc.msgInitRect(api, allocated, objc.sel(api, "initWithFrame:"), frame) orelse return null;
    objc.msgVoidUInt(api, circle, objc.sel(api, "setStyle:"), ns_progress_indicator_style_spinning);
    if (circleRange(total_bytes)) |range| {
        objc.msgVoidBool(api, circle, objc.sel(api, "setIndeterminate:"), false);
        objc.msgVoidF64(api, circle, objc.sel(api, "setMinValue:"), 0);
        objc.msgVoidF64(api, circle, objc.sel(api, "setMaxValue:"), range);
        objc.msgVoidF64(api, circle, objc.sel(api, "setDoubleValue:"), 0);
    } else {
        objc.msgVoidBool(api, circle, objc.sel(api, "setIndeterminate:"), true);
        _ = objc.msg1(api, circle, objc.sel(api, "startAnimation:"), null);
    }
    return circle;
}

/// The circle's maximum, or null to spin when the size is unknown.
fn circleRange(total_bytes: u64) ?f64 {
    if (total_bytes == 0) return null;
    return @floatFromInt(total_bytes);
}

/// How full the circle is. The host checks the byte count against the
/// signed size only every 0.1 seconds, so the count can pass the maximum
/// before the host cancels the download. Clamp it.
fn circleValue(received_bytes: i64, total_bytes: u64) f64 {
    if (received_bytes <= 0) return 0;
    const received: u64 = @intCast(received_bytes);
    return @floatFromInt(@min(received, total_bytes));
}

/// The timer runs in the common modes, so it also fills the circle if the
/// host still shows the sheet as a modal panel, when Sage has no window.
fn startTimer(api: objc.Api) void {
    if (timer != null) return;
    const timer_class = api.get_class("NSTimer") orelse return;
    const next = objc.msgF64IdSelIdBool(
        api,
        timer_class,
        objc.sel(api, "timerWithTimeInterval:target:selector:userInfo:repeats:"),
        tick_seconds,
        timer_target,
        objc.sel(api, "tick:"),
        null,
        true,
    ) orelse return;
    const run_loop_class = api.get_class("NSRunLoop") orelse return;
    const run_loop = objc.msg(api, run_loop_class, objc.sel(api, "mainRunLoop")) orelse return;
    const common_modes = objc.nsString(api, "kCFRunLoopCommonModes") orelse return;
    defer release(api, common_modes);
    _ = objc.msg2(api, run_loop, objc.sel(api, "addTimer:forMode:"), next, common_modes);
    timer = next;
}

fn stopTracking(api: objc.Api) void {
    if (timer) |running| objc.msgVoid(api, running, objc.sel(api, "invalidate"));
    timer = null;
    if (tracked_alert) |alert| objc.msgVoid(api, alert, objc.sel(api, "release"));
    tracked_alert = null;
    tracked_circle = null;
    tracked_host = null;
}

/// Fill the circle until the host lets go of the sheet, which it does when
/// the download finishes, fails, or is cancelled.
fn tickImp(self: ?*anyopaque, cmd: *anyopaque, sender: ?*anyopaque) callconv(.c) void {
    _ = self;
    _ = cmd;
    _ = sender;
    const api = objc.load() orelse return;
    const host = tracked_host orelse return stopTracking(api);
    const current = objc.msg(api, host, objc.sel(api, "updateDownloadAlert"));
    if (current == null or current != tracked_alert) return stopTracking(api);
    const total = archiveBytes(api, host);
    if (circleRange(total) == null) return;
    const task = objc.msg(api, host, objc.sel(api, "updateDownloadTask")) orelse return;
    const received = objc.msgInt(api, task, objc.sel(api, "countOfBytesReceived"));
    objc.msgVoidF64(api, tracked_circle, objc.sel(api, "setDoubleValue:"), circleValue(received, total));
}

test "the circle fills from 0 to the signed size and spins without one" {
    try std.testing.expectEqual(@as(?f64, null), circleRange(0));
    try std.testing.expectEqual(@as(?f64, 230_000_000), circleRange(230_000_000));
    try std.testing.expectEqual(@as(f64, 0), circleValue(-1, 100));
    try std.testing.expectEqual(@as(f64, 0), circleValue(0, 100));
    try std.testing.expectEqual(@as(f64, 42), circleValue(42, 100));
    try std.testing.expectEqual(@as(f64, 100), circleValue(250, 100));
}

test "the pinned SDK host still has every method Sage replaces or calls" {
    const source = @embedFile("sdk_appkit_host");
    try std.testing.expect(std.mem.indexOf(u8, source, "@interface NativeSdkAppKitHost : NSObject") != null);
    try std.testing.expect(std.mem.indexOf(u8, source, "- (NSWindow *)updatePresentationWindow {") != null);
    try std.testing.expect(std.mem.indexOf(u8, source, "@property(nonatomic, strong) NSAlert *updateDownloadAlert;") != null);
    try std.testing.expect(std.mem.indexOf(u8, source, "@property(nonatomic, strong) NSURLSessionDownloadTask *updateDownloadTask;") != null);
    try std.testing.expect(std.mem.indexOf(u8, source, "@property(nonatomic, assign) uint64_t updateExpectedArchiveBytes;") != null);
}

fn sdkDownloadMethod() ![]const u8 {
    const source = @embedFile("sdk_appkit_host");
    const start = std.mem.indexOf(u8, source, "- (void)downloadUpdateVersion:(NSString *)version archiveURL:(NSString *)archiveURL archiveBytes:(uint64_t)archiveBytes sha256:(NSString *)sha256 releaseNotes:(NSString *)releaseNotes {") orelse return error.TestExpectedEqual;
    const body = source[start..];
    const end = std.mem.indexOf(u8, body, "\n}\n") orelse return error.TestExpectedEqual;
    return body[0..end];
}

test "the pinned SDK sets the download sheet before it asks for a window" {
    const method = try sdkDownloadMethod();
    const alert_set = std.mem.indexOf(u8, method, "self.updateDownloadAlert = progress;") orelse return error.TestExpectedEqual;
    const bytes_set = std.mem.indexOf(u8, method, "self.updateExpectedArchiveBytes = archiveBytes;") orelse return error.TestExpectedEqual;
    const window_asked = std.mem.indexOf(u8, method, "[self updatePresentationWindow]") orelse return error.TestExpectedEqual;
    const sheet_shown = std.mem.indexOf(u8, method, "[progress beginSheetModalForWindow:presentationWindow") orelse return error.TestExpectedEqual;
    try std.testing.expect(alert_set < window_asked);
    try std.testing.expect(bytes_set < window_asked);
    try std.testing.expect(window_asked < sheet_shown);
}

test "the pinned SDK lets go of the download sheet when the download ends, which stops Sage's timer" {
    const method = try sdkDownloadMethod();
    const completion = std.mem.indexOf(u8, method, "downloadTaskWithURL:url completionHandler:") orelse return error.TestExpectedEqual;
    const cleared = std.mem.indexOf(u8, method[completion..], "strongSelf.updateDownloadAlert = nil;");
    try std.testing.expect(cleared != null);
}
