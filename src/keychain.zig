const std = @import("std");
const builtin = @import("builtin");
const objc = @import("objc.zig");
const touchid = @import("touchid.zig");

const log = std.log.scoped(.keychain);

/// The macOS Keychain copy of the journal data key, so Touch ID can open an
/// encrypted journal (#48). The item is a generic password holding the raw
/// 32-byte key, under the service the caller passes.
///
/// The copy lives in one of two keychains (Apple TN3137):
///
/// - The data protection keychain. The item needs user presence, so macOS
///   itself asks for Touch ID or the Mac login password before it hands the
///   key out. It is also marked this device only, so it never leaves this Mac.
///   Sage reaches this keychain only in a build whose provisioning profile
///   allows its Keychain entitlements.
/// - The file-based login keychain. Every other build gets
///   errSecMissingEntitlement from the data protection keychain and stores a
///   plain item here, where Sage's own Touch ID prompt is the only check.
///
/// SecItem on macOS targets the file-based keychain unless a call sets
/// kSecUseDataProtectionKeychain, so every call meant for the stronger copy
/// sets it. The two copies also use different account names, so a query for
/// one never matches the other, even where macOS searches both keychains.
///
/// All Security.framework calls go through dlopen'd symbols and the
/// Objective-C runtime, in the same style as touchid.zig: the Native SDK
/// exposes no Keychain API. None of this is reachable from the web view; the
/// bridge handlers in main.zig are the only callers.
const login_account = "journal-data-key";
const protected_account = "journal-data-key-protected";

/// Which keychain holds a copy.
pub const Location = enum { data_protection, login };

/// Whether a copy exists, for a check that must not show a Touch ID sheet.
/// `unknown` means a keychain answered with an error, so the caller should
/// change nothing.
pub const Presence = enum { present, missing, unknown };

// kSecAccessControlUserPresence: Touch ID when present, else the Mac login
// password — the same population the lock screen's LocalAuthentication
// prompt (LAPolicyDeviceOwnerAuthentication) accepts.
const user_presence: usize = 1;

const err_sec_success: i32 = 0;
const err_sec_item_not_found: i32 = -25300;
const err_sec_duplicate_item: i32 = -25299;
/// A call to the data protection keychain from a build with no provisioning
/// profile that allows Keychain entitlements (Apple TN3137).
const err_sec_missing_entitlement: i32 = -34018;
/// The item is there, but reading it would need Touch ID or the login
/// password, and the call carried a context that may not show the prompt.
const err_sec_interaction_not_allowed: i32 = -25308;
/// The item was found, but its data is not a 32-byte key.
const err_sec_decode: i32 = -26275;
/// Security.framework or the Objective-C runtime did not load, or the query
/// could not be built.
const err_sec_not_available: i32 = -25291;

/// The four SecItem calls, each against one copy, each returning the OSStatus.
/// `system_ops` makes the real calls. The tests pass a fake keychain instead.
pub const Ops = struct {
    context: ?*anyopaque = null,
    add: *const fn (context: ?*anyopaque, location: Location, service: [:0]const u8, key: *const [32]u8) i32,
    copy: *const fn (context: ?*anyopaque, location: Location, service: [:0]const u8, la_context: ?*anyopaque, out: *[32]u8) i32,
    /// An attributes-only query, which never shows a prompt.
    exists: *const fn (context: ?*anyopaque, location: Location, service: [:0]const u8) i32,
    delete: *const fn (context: ?*anyopaque, location: Location, service: [:0]const u8) i32,
};

const system_ops: Ops = .{
    .add = systemAdd,
    .copy = systemCopy,
    .exists = systemExists,
    .delete = systemDelete,
};

/// The raw OSStatus from the last write `storeKey` made, for diagnostics.
pub var last_os_status: i32 = 0;

/// Store the data key, replacing any earlier copy in either keychain. Returns
/// the keychain that holds it now, or null when the write failed; the caller
/// decides whether to roll back.
pub fn storeKey(service: [:0]const u8, key: *const [32]u8) ?Location {
    return storeKeyWith(system_ops, service, key);
}

pub fn storeKeyWith(ops: Ops, service: [:0]const u8, key: *const [32]u8) ?Location {
    last_os_status = 0;
    // A stronger copy that fails to go away makes the add below fail with a
    // duplicate, which stops the store. A login copy that stays would be read
    // first, so it has to be gone before anything is added.
    _ = ops.delete(ops.context, .data_protection, service);
    last_os_status = ops.delete(ops.context, .login, service);
    if (!gone(last_os_status)) return null;

    last_os_status = ops.add(ops.context, .data_protection, service, key);
    if (last_os_status == err_sec_success) {
        log.info("Stored the Touch ID key in the data protection keychain.", .{});
        return .data_protection;
    }
    if (last_os_status != err_sec_missing_entitlement) return null;

    // No provisioning profile: a plain login-keychain item, so Sage's own
    // Touch ID prompt is the only Touch ID check. The file-based keychain
    // accepts kSecAttrAccessible but does not store it, so the item is not
    // marked this device only either (docs/security/keychain.md).
    last_os_status = ops.add(ops.context, .login, service, key);
    if (last_os_status != err_sec_success) return null;
    log.info("Stored the Touch ID key in the login keychain.", .{});
    return .login;
}

/// Decides whether a key read from the Keychain opens this journal. The
/// caller supplies it, since only the vault and the store can tell.
pub const Judge = struct {
    context: ?*anyopaque = null,
    opens: *const fn (context: ?*anyopaque, key: *const [32]u8) bool,
};

/// Read a data key that opens this journal, and say which keychain held it.
/// Returns null when no copy could be read or none opens the journal.
///
/// The login copy comes first. A store leaves no login copy behind, so one
/// that exists was written more recently, by an older build or one without a
/// provisioning profile. Reading the stronger copy is the moment macOS asks
/// for user presence. Passing the LAContext from the Touch ID prompt that just
/// succeeded lets macOS reuse it instead of showing a second sheet.
///
/// A copy the judge refuses is deleted, and the other copy still gets its
/// turn. Entries written with a wrong key could never be read with the right
/// one, and a wrong login copy must not cost a good stronger one.
pub fn readKey(service: [:0]const u8, la_context: ?*anyopaque, judge: Judge, out: *[32]u8) ?Location {
    return readKeyWith(system_ops, service, la_context, judge, out);
}

pub fn readKeyWith(ops: Ops, service: [:0]const u8, la_context: ?*anyopaque, judge: Judge, out: *[32]u8) ?Location {
    for ([_]Location{ .login, .data_protection }) |location| {
        if (ops.copy(ops.context, location, service, la_context, out) != err_sec_success) continue;
        if (judge.opens(judge.context, out)) return location;
        _ = ops.delete(ops.context, location, service);
        log.info("Deleted a Touch ID key that does not open this journal.", .{});
    }
    std.crypto.secureZero(u8, out);
    return null;
}

/// Move a key read from the login copy into the data protection keychain.
/// Returns true once only the stronger copy is left.
///
/// The stronger copy is added, then read back with the same LAContext and
/// compared, and only then is the login copy deleted. Any failure removes the
/// stronger copy and keeps the login one, so the next Touch ID unlock still
/// works. Without a provisioning profile, the add gets errSecMissingEntitlement
/// and nothing changes.
pub fn moveToDataProtection(service: [:0]const u8, key: *const [32]u8, la_context: ?*anyopaque) bool {
    return moveToDataProtectionWith(system_ops, service, key, la_context);
}

pub fn moveToDataProtectionWith(ops: Ops, service: [:0]const u8, key: *const [32]u8, la_context: ?*anyopaque) bool {
    // A stronger copy beside a login copy is older than it, so it goes.
    _ = ops.delete(ops.context, .data_protection, service);
    const added = ops.add(ops.context, .data_protection, service, key);
    if (added != err_sec_success) {
        if (added != err_sec_missing_entitlement) log.info("Could not move the Touch ID key to the data protection keychain: OSStatus {d}.", .{added});
        return false;
    }

    var read_back: [32]u8 = undefined;
    defer std.crypto.secureZero(u8, &read_back);
    const copied = ops.copy(ops.context, .data_protection, service, la_context, &read_back);
    if (copied != err_sec_success or !std.crypto.timing_safe.eql([32]u8, read_back, key.*)) {
        _ = ops.delete(ops.context, .data_protection, service);
        log.info("Could not read back the moved Touch ID key: OSStatus {d}.", .{copied});
        return false;
    }

    const removed = ops.delete(ops.context, .login, service);
    if (!gone(removed)) {
        _ = ops.delete(ops.context, .data_protection, service);
        log.info("Could not delete the login copy of the Touch ID key: OSStatus {d}.", .{removed});
        return false;
    }
    log.info("Moved the Touch ID key to the data protection keychain.", .{});
    return true;
}

/// Say whether either copy exists, without showing a Touch ID sheet. The
/// query for the stronger copy carries a new LAContext with
/// `interactionNotAllowed` set, so an item that would need a prompt answers
/// errSecInteractionNotAllowed instead, and that counts as present.
/// kSecUseAuthenticationUISkip would not do: it hides every item that needs
/// authentication.
pub fn hasKey(service: [:0]const u8) Presence {
    return hasKeyWith(system_ops, service);
}

pub fn hasKeyWith(ops: Ops, service: [:0]const u8) Presence {
    const login = ops.exists(ops.context, .login, service);
    if (found(login)) return .present;
    const protected = ops.exists(ops.context, .data_protection, service);
    if (found(protected)) return .present;
    if (login == err_sec_item_not_found and
        (protected == err_sec_item_not_found or protected == err_sec_missing_entitlement)) return .missing;
    return .unknown;
}

/// Remove both copies. A missing item, or a keychain this build cannot reach,
/// counts as success.
pub fn deleteKey(service: [:0]const u8) bool {
    return deleteKeyWith(system_ops, service);
}

pub fn deleteKeyWith(ops: Ops, service: [:0]const u8) bool {
    const protected = ops.delete(ops.context, .data_protection, service);
    const login = ops.delete(ops.context, .login, service);
    return gone(protected) and gone(login);
}

fn gone(status: i32) bool {
    return status == err_sec_success or status == err_sec_item_not_found or status == err_sec_missing_entitlement;
}

fn found(status: i32) bool {
    return status == err_sec_success or status == err_sec_interaction_not_allowed;
}

// --- Security.framework ---

const SecAccessControlCreateWithFlagsFn = *const fn (
    allocator: ?*anyopaque,
    protection: ?*anyopaque,
    flags: usize,
    out_error: ?*?*anyopaque,
) callconv(.c) ?*anyopaque;
const SecItemFn = *const fn (attributes: ?*anyopaque, result: ?*?*anyopaque) callconv(.c) i32;
const CFReleaseFn = *const fn (object: ?*anyopaque) callconv(.c) void;

const Api = struct {
    sec_item_add: SecItemFn,
    sec_item_copy_matching: SecItemFn,
    sec_item_delete: SecItemFn,
    access_control_create: SecAccessControlCreateWithFlagsFn,
    cf_release: CFReleaseFn,
    // The kSec* constants are global CFStringRef variables; each of these is
    // the dereferenced string object, usable directly as a dictionary key.
    class: *anyopaque,
    class_generic_password: *anyopaque,
    attr_service: *anyopaque,
    attr_account: *anyopaque,
    value_data: *anyopaque,
    attr_access_control: *anyopaque,
    attr_accessible: *anyopaque,
    accessible_unlocked_device: *anyopaque,
    return_data: *anyopaque,
    return_attributes: *anyopaque,
    match_limit: *anyopaque,
    match_limit_one: *anyopaque,
    use_auth_context: *anyopaque,
    use_data_protection: *anyopaque,
    /// kCFBooleanTrue, the value for the flags above.
    cf_true: *anyopaque,
};

var security_api: ?Api = null;

fn load() ?Api {
    if (security_api) |api| return api;
    if (builtin.os.tag != .macos) return null;
    var security = std.DynLib.open("/System/Library/Frameworks/Security.framework/Security") catch return null;
    errdefer security.close();
    var core_foundation = std.DynLib.open("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation") catch return null;
    errdefer core_foundation.close();

    const api: Api = .{
        .sec_item_add = security.lookup(SecItemFn, "SecItemAdd") orelse return null,
        .sec_item_copy_matching = security.lookup(SecItemFn, "SecItemCopyMatching") orelse return null,
        .sec_item_delete = security.lookup(SecItemFn, "SecItemDelete") orelse return null,
        .access_control_create = security.lookup(SecAccessControlCreateWithFlagsFn, "SecAccessControlCreateWithFlags") orelse return null,
        .cf_release = core_foundation.lookup(CFReleaseFn, "CFRelease") orelse return null,
        .class = globalObject(&security, "kSecClass") orelse return null,
        .class_generic_password = globalObject(&security, "kSecClassGenericPassword") orelse return null,
        .attr_service = globalObject(&security, "kSecAttrService") orelse return null,
        .attr_account = globalObject(&security, "kSecAttrAccount") orelse return null,
        .value_data = globalObject(&security, "kSecValueData") orelse return null,
        .attr_access_control = globalObject(&security, "kSecAttrAccessControl") orelse return null,
        .attr_accessible = globalObject(&security, "kSecAttrAccessible") orelse return null,
        .accessible_unlocked_device = globalObject(&security, "kSecAttrAccessibleWhenUnlockedThisDeviceOnly") orelse return null,
        .return_data = globalObject(&security, "kSecReturnData") orelse return null,
        .return_attributes = globalObject(&security, "kSecReturnAttributes") orelse return null,
        .match_limit = globalObject(&security, "kSecMatchLimit") orelse return null,
        .match_limit_one = globalObject(&security, "kSecMatchLimitOne") orelse return null,
        .use_auth_context = globalObject(&security, "kSecUseAuthenticationContext") orelse return null,
        .use_data_protection = globalObject(&security, "kSecUseDataProtectionKeychain") orelse return null,
        .cf_true = globalObject(&core_foundation, "kCFBooleanTrue") orelse return null,
    };
    security_api = api;
    return api;
}

/// A kSec* or kCF* constant is a global holding an object reference; the
/// symbol's address is a pointer to that global, so one dereference yields
/// the object.
fn globalObject(lib: *std.DynLib, name: [:0]const u8) ?*anyopaque {
    const global = lib.lookup(*const *anyopaque, name) orelse return null;
    return global.*;
}

fn systemAdd(_: ?*anyopaque, location: Location, service: [:0]const u8, key: *const [32]u8) i32 {
    const api = load() orelse return err_sec_not_available;
    const obj = objc.load() orelse return err_sec_not_available;

    const data_class = obj.get_class("NSData") orelse return err_sec_not_available;
    const allocated_data = objc.msg(obj, data_class, objc.sel(obj, "alloc")) orelse return err_sec_not_available;
    const data = objc.msgBytesLen(obj, allocated_data, objc.sel(obj, "initWithBytes:length:"), key.ptr, key.len) orelse return err_sec_not_available;
    defer api.cf_release(data);

    const dict = query(obj, api, location, service) orelse return err_sec_not_available;
    defer api.cf_release(dict);
    dictSet(obj, dict, api.value_data, data);
    switch (location) {
        .data_protection => {
            const acl = api.access_control_create(null, api.accessible_unlocked_device, user_presence, null) orelse return err_sec_not_available;
            defer api.cf_release(acl);
            dictSet(obj, dict, api.attr_access_control, acl);
        },
        .login => dictSet(obj, dict, api.attr_accessible, api.accessible_unlocked_device),
    }
    return api.sec_item_add(dict, null);
}

fn systemCopy(_: ?*anyopaque, location: Location, service: [:0]const u8, la_context: ?*anyopaque, out: *[32]u8) i32 {
    const api = load() orelse return err_sec_not_available;
    const obj = objc.load() orelse return err_sec_not_available;

    const dict = query(obj, api, location, service) orelse return err_sec_not_available;
    defer api.cf_release(dict);
    dictSet(obj, dict, api.return_data, api.cf_true);
    dictSet(obj, dict, api.match_limit, api.match_limit_one);
    if (la_context) |context| dictSet(obj, dict, api.use_auth_context, context);

    var result: ?*anyopaque = null;
    const status = api.sec_item_copy_matching(dict, &result);
    if (status != err_sec_success) return status;
    const data = result orelse return err_sec_decode;
    defer api.cf_release(data);
    if (objc.msgInt(obj, data, objc.sel(obj, "length")) != 32) return err_sec_decode;
    const bytes: [*]const u8 = @ptrCast(objc.msg(obj, data, objc.sel(obj, "bytes")) orelse return err_sec_decode);
    @memcpy(out, bytes[0..32]);
    return err_sec_success;
}

fn systemExists(_: ?*anyopaque, location: Location, service: [:0]const u8) i32 {
    const api = load() orelse return err_sec_not_available;
    const obj = objc.load() orelse return err_sec_not_available;

    const dict = query(obj, api, location, service) orelse return err_sec_not_available;
    defer api.cf_release(dict);
    dictSet(obj, dict, api.return_attributes, api.cf_true);
    dictSet(obj, dict, api.match_limit, api.match_limit_one);
    var silent: ?*anyopaque = null;
    defer if (silent) |context| objc.msgVoid(obj, context, objc.sel(obj, "release"));
    if (location == .data_protection) {
        silent = touchid.nonInteractiveContext() orelse return err_sec_not_available;
        dictSet(obj, dict, api.use_auth_context, silent);
    }

    var result: ?*anyopaque = null;
    const status = api.sec_item_copy_matching(dict, &result);
    if (result) |attributes| api.cf_release(attributes);
    return status;
}

fn systemDelete(_: ?*anyopaque, location: Location, service: [:0]const u8) i32 {
    const api = load() orelse return err_sec_not_available;
    const obj = objc.load() orelse return err_sec_not_available;
    const dict = query(obj, api, location, service) orelse return err_sec_not_available;
    defer api.cf_release(dict);
    return api.sec_item_delete(dict, null);
}

/// An owned query that names one copy; each caller releases it after its
/// Security call. A query for the stronger copy also sets
/// kSecUseDataProtectionKeychain. A login query is the same as before the
/// stronger copy existed.
fn query(obj: objc.Api, api: Api, location: Location, service: [:0]const u8) ?*anyopaque {
    const class = obj.get_class("NSMutableDictionary") orelse return null;
    const allocated = objc.msg(obj, class, objc.sel(obj, "alloc")) orelse return null;
    const dict = objc.msg(obj, allocated, objc.sel(obj, "init")) orelse return null;
    var transferred = false;
    defer if (!transferred) api.cf_release(dict);

    dictSet(obj, dict, api.class, api.class_generic_password);
    const service_value = objc.nsString(obj, service) orelse return null;
    defer api.cf_release(service_value);
    dictSet(obj, dict, api.attr_service, service_value);
    const account_value = objc.nsString(obj, switch (location) {
        .data_protection => protected_account,
        .login => login_account,
    }) orelse return null;
    defer api.cf_release(account_value);
    dictSet(obj, dict, api.attr_account, account_value);
    if (location == .data_protection) dictSet(obj, dict, api.use_data_protection, api.cf_true);

    transferred = true;
    return dict;
}

fn dictSet(obj: objc.Api, dict: *anyopaque, key: *anyopaque, value: ?*anyopaque) void {
    _ = objc.msg2(obj, dict, objc.sel(obj, "setObject:forKey:"), value, key);
}

// --- tests ---

/// A keychain in memory with one slot per copy. Without `entitled`, every call
/// to the data protection keychain gets errSecMissingEntitlement, as in a
/// build with no provisioning profile.
const FakeKeychain = struct {
    login: ?[32]u8 = null,
    protected: ?[32]u8 = null,
    entitled: bool = false,
    /// One call that answers with this status instead.
    fail: ?Failure = null,
    /// The stronger copy reads back as a different key.
    garble_protected_read: bool = false,
    /// The stronger copy answers an attributes query as an item that needs a
    /// prompt.
    protected_needs_prompt: bool = false,
    /// The context each read of the stronger copy carried.
    protected_read_context: ?*anyopaque = null,

    const Op = enum { add, copy, exists, delete };
    const Failure = struct { location: Location, op: Op, status: i32 };

    fn ops(self: *FakeKeychain) Ops {
        return .{ .context = self, .add = add, .copy = copy, .exists = exists, .delete = delete };
    }

    fn from(context: ?*anyopaque) *FakeKeychain {
        return @ptrCast(@alignCast(context.?));
    }

    fn slot(self: *FakeKeychain, location: Location) *?[32]u8 {
        return switch (location) {
            .login => &self.login,
            .data_protection => &self.protected,
        };
    }

    fn refusal(self: *FakeKeychain, location: Location, op: Op) ?i32 {
        if (location == .data_protection and !self.entitled) return err_sec_missing_entitlement;
        if (self.fail) |failure| {
            if (failure.location == location and failure.op == op) return failure.status;
        }
        return null;
    }

    fn add(context: ?*anyopaque, location: Location, _: [:0]const u8, key: *const [32]u8) i32 {
        const self = from(context);
        if (self.refusal(location, .add)) |status| return status;
        const held = self.slot(location);
        if (held.* != null) return err_sec_duplicate_item;
        held.* = key.*;
        return err_sec_success;
    }

    fn copy(context: ?*anyopaque, location: Location, _: [:0]const u8, la_context: ?*anyopaque, out: *[32]u8) i32 {
        const self = from(context);
        if (self.refusal(location, .copy)) |status| return status;
        const held = self.slot(location).* orelse return err_sec_item_not_found;
        out.* = held;
        if (location == .data_protection) {
            self.protected_read_context = la_context;
            if (self.garble_protected_read) out[0] +%= 1;
        }
        return err_sec_success;
    }

    fn exists(context: ?*anyopaque, location: Location, _: [:0]const u8) i32 {
        const self = from(context);
        if (self.refusal(location, .exists)) |status| return status;
        if (self.slot(location).* == null) return err_sec_item_not_found;
        if (location == .data_protection and self.protected_needs_prompt) return err_sec_interaction_not_allowed;
        return err_sec_success;
    }

    fn delete(context: ?*anyopaque, location: Location, _: [:0]const u8) i32 {
        const self = from(context);
        if (self.refusal(location, .delete)) |status| return status;
        const held = self.slot(location);
        if (held.* == null) return err_sec_item_not_found;
        held.* = null;
        return err_sec_success;
    }
};

const fake_service = "com.wasimxyz.sage-keychain-fake";
const new_key: [32]u8 = @splat(7);
const old_key: [32]u8 = @splat(3);
const err_sec_auth_failed: i32 = -25293;

test "the security framework loads on macOS" {
    if (builtin.os.tag != .macos) return;
    try std.testing.expect(load() != null);
}

test "without a provisioning profile the key goes to the login keychain" {
    var fake: FakeKeychain = .{ .login = old_key };
    try std.testing.expectEqual(@as(?Location, .login), storeKeyWith(fake.ops(), fake_service, &new_key));
    try std.testing.expectEqual(new_key, fake.login.?);
    try std.testing.expect(fake.protected == null);
    try std.testing.expectEqual(err_sec_success, last_os_status);
}

test "with a provisioning profile the key goes to the data protection keychain and the login copy goes away" {
    var fake: FakeKeychain = .{ .entitled = true, .login = old_key, .protected = old_key };
    try std.testing.expectEqual(@as(?Location, .data_protection), storeKeyWith(fake.ops(), fake_service, &new_key));
    try std.testing.expectEqual(new_key, fake.protected.?);
    try std.testing.expect(fake.login == null);
}

test "a store stops when the login copy cannot be deleted" {
    var fake: FakeKeychain = .{ .entitled = true, .login = old_key, .fail = .{ .location = .login, .op = .delete, .status = err_sec_auth_failed } };
    try std.testing.expectEqual(@as(?Location, null), storeKeyWith(fake.ops(), fake_service, &new_key));
    try std.testing.expect(fake.protected == null);
    try std.testing.expectEqual(err_sec_auth_failed, last_os_status);
}

test "only a missing entitlement falls back to the login keychain" {
    var fake: FakeKeychain = .{ .entitled = true, .fail = .{ .location = .data_protection, .op = .add, .status = err_sec_auth_failed } };
    try std.testing.expectEqual(@as(?Location, null), storeKeyWith(fake.ops(), fake_service, &new_key));
    try std.testing.expect(fake.login == null and fake.protected == null);

    var no_profile: FakeKeychain = .{ .fail = .{ .location = .login, .op = .add, .status = err_sec_auth_failed } };
    try std.testing.expectEqual(@as(?Location, null), storeKeyWith(no_profile.ops(), fake_service, &new_key));
}

/// Opens only `new_key`, the way the vault opens only this journal's key.
fn opensNewKey(_: ?*anyopaque, key: *const [32]u8) bool {
    return std.mem.eql(u8, key, &new_key);
}
const new_key_judge: Judge = .{ .opens = opensNewKey };

test "a read takes the login copy first, then the stronger copy with the prompt's context" {
    var out: [32]u8 = undefined;
    var prompt_context: u8 = 0;

    var both: FakeKeychain = .{ .entitled = true, .login = new_key, .protected = new_key };
    try std.testing.expectEqual(@as(?Location, .login), readKeyWith(both.ops(), fake_service, &prompt_context, new_key_judge, &out));
    try std.testing.expectEqual(new_key, out);

    var stronger: FakeKeychain = .{ .entitled = true, .protected = new_key };
    try std.testing.expectEqual(@as(?Location, .data_protection), readKeyWith(stronger.ops(), fake_service, &prompt_context, new_key_judge, &out));
    try std.testing.expectEqual(new_key, out);
    try std.testing.expectEqual(@as(?*anyopaque, &prompt_context), stronger.protected_read_context);

    var none: FakeKeychain = .{};
    try std.testing.expectEqual(@as(?Location, null), readKeyWith(none.ops(), fake_service, null, new_key_judge, &out));
}

test "a login copy that does not open the journal goes, and the stronger copy still opens it" {
    var out: [32]u8 = undefined;
    var planted: FakeKeychain = .{ .entitled = true, .login = old_key, .protected = new_key };
    try std.testing.expectEqual(@as(?Location, .data_protection), readKeyWith(planted.ops(), fake_service, null, new_key_judge, &out));
    try std.testing.expectEqual(new_key, out);
    try std.testing.expect(planted.login == null);
    try std.testing.expectEqual(new_key, planted.protected.?);

    // Neither opens it: both go, and no key is handed back.
    var neither: FakeKeychain = .{ .entitled = true, .login = old_key, .protected = old_key };
    try std.testing.expectEqual(@as(?Location, null), readKeyWith(neither.ops(), fake_service, null, new_key_judge, &out));
    try std.testing.expect(neither.login == null and neither.protected == null);
    try std.testing.expectEqual(@as([32]u8, @splat(0)), out);
}

test "a move leaves only the stronger copy, read back through the prompt's context" {
    var prompt_context: u8 = 0;
    var fake: FakeKeychain = .{ .entitled = true, .login = new_key, .protected = old_key };
    try std.testing.expect(moveToDataProtectionWith(fake.ops(), fake_service, &new_key, &prompt_context));
    try std.testing.expectEqual(new_key, fake.protected.?);
    try std.testing.expect(fake.login == null);
    try std.testing.expectEqual(@as(?*anyopaque, &prompt_context), fake.protected_read_context);
}

test "a move that fails at any step keeps the login copy and removes the stronger one" {
    const failures = [_]FakeKeychain.Failure{
        .{ .location = .data_protection, .op = .add, .status = err_sec_auth_failed },
        .{ .location = .data_protection, .op = .copy, .status = err_sec_auth_failed },
        .{ .location = .login, .op = .delete, .status = err_sec_auth_failed },
    };
    for (failures) |failure| {
        var fake: FakeKeychain = .{ .entitled = true, .login = new_key, .fail = failure };
        try std.testing.expect(!moveToDataProtectionWith(fake.ops(), fake_service, &new_key, null));
        try std.testing.expectEqual(new_key, fake.login.?);
        try std.testing.expect(fake.protected == null);
    }

    // The copy reads back as a different key.
    var garbled: FakeKeychain = .{ .entitled = true, .login = new_key, .garble_protected_read = true };
    try std.testing.expect(!moveToDataProtectionWith(garbled.ops(), fake_service, &new_key, null));
    try std.testing.expectEqual(new_key, garbled.login.?);
    try std.testing.expect(garbled.protected == null);

    // No provisioning profile: nothing changes.
    var no_profile: FakeKeychain = .{ .login = new_key };
    try std.testing.expect(!moveToDataProtectionWith(no_profile.ops(), fake_service, &new_key, null));
    try std.testing.expectEqual(new_key, no_profile.login.?);
}

test "hasKey finds either copy without a prompt and says when it cannot tell" {
    var login: FakeKeychain = .{ .login = new_key };
    try std.testing.expectEqual(Presence.present, hasKeyWith(login.ops(), fake_service));

    var stronger: FakeKeychain = .{ .entitled = true, .protected = new_key };
    try std.testing.expectEqual(Presence.present, hasKeyWith(stronger.ops(), fake_service));

    // An item that would need Touch ID answers -25308 to a context that may
    // not show the prompt, and is there.
    var needs_prompt: FakeKeychain = .{ .entitled = true, .protected = new_key, .protected_needs_prompt = true };
    try std.testing.expectEqual(Presence.present, hasKeyWith(needs_prompt.ops(), fake_service));

    var none_with_profile: FakeKeychain = .{ .entitled = true };
    try std.testing.expectEqual(Presence.missing, hasKeyWith(none_with_profile.ops(), fake_service));
    var none_without_profile: FakeKeychain = .{};
    try std.testing.expectEqual(Presence.missing, hasKeyWith(none_without_profile.ops(), fake_service));

    var login_error: FakeKeychain = .{ .fail = .{ .location = .login, .op = .exists, .status = err_sec_auth_failed } };
    try std.testing.expectEqual(Presence.unknown, hasKeyWith(login_error.ops(), fake_service));
    var stronger_error: FakeKeychain = .{ .entitled = true, .fail = .{ .location = .data_protection, .op = .exists, .status = err_sec_auth_failed } };
    try std.testing.expectEqual(Presence.unknown, hasKeyWith(stronger_error.ops(), fake_service));
}

test "a delete removes both copies, and a missing one counts as gone" {
    var both: FakeKeychain = .{ .entitled = true, .login = old_key, .protected = new_key };
    try std.testing.expect(deleteKeyWith(both.ops(), fake_service));
    try std.testing.expect(both.login == null and both.protected == null);

    var none: FakeKeychain = .{};
    try std.testing.expect(deleteKeyWith(none.ops(), fake_service));

    var stuck: FakeKeychain = .{ .entitled = true, .protected = new_key, .fail = .{ .location = .data_protection, .op = .delete, .status = err_sec_auth_failed } };
    try std.testing.expect(!deleteKeyWith(stuck.ops(), fake_service));
}
