//! What the launch environment may turn on.
//!
//! `make dev` and `make eval` start Sage with variables that loosen it: the
//! page can come from the Vite server, the agent server lets in a Chat agent
//! that Sage did not start, and the local AI program and the speech library
//! can come from any folder. Any program running as you can set the same
//! variables for the Sage you installed, so only a development build outside
//! an app bundle follows them.

const std = @import("std");

pub const mode_env = "NATIVE_SDK_MODE";
pub const data_dir_env = "SAGE_DATA_DIR";

pub const Mode = struct {
    /// `make dev` and `make seed-dev`. Sage uses the dev app id, trusts the
    /// Vite origin, takes the page address from the environment, and starts
    /// no Chat agent.
    dev: bool = false,
    /// The Chat agent runs apart from Sage, as in `make dev` and `make eval`.
    /// The agent server then writes `agent-server.json` and takes any caller
    /// with the token. Otherwise only the agent Sage started may connect.
    separate_agent: bool = false,
    /// Sage runs the Ollama that `SAGE_OLLAMA_PATH` names and loads the speech
    /// library that `SAGE_SPEECH_LIB_PATH` names. Otherwise it uses only the
    /// copies in its own app bundle, and has neither outside one.
    dev_paths: bool = false,
};

pub const Error = error{DevModeNeedsDebugBuild};

/// `make dev` is a Debug build, and `make eval` and `make seed-dev` build with
/// -Dautomation=true. A build Sage ships is neither.
pub fn isDevelopmentBuild(optimize: std.builtin.OptimizeMode, automation: bool) bool {
    return optimize == .Debug or automation;
}

/// `bundled` says whether Sage runs from inside an app bundle, which ignores
/// these variables even in a development build, such as the one
/// `make screenshots` packages.
///
/// Any other build refuses dev mode instead of ignoring it. Without the dev
/// app id it would open the journal of the Sage you installed.
pub fn mode(
    development_build: bool,
    bundled: bool,
    environ_map: *const std.process.Environ.Map,
) Error!Mode {
    if (bundled) return .{};
    const dev = if (environ_map.get(mode_env)) |value| std.mem.eql(u8, value, "dev") else false;
    if (!development_build) return if (dev) error.DevModeNeedsDebugBuild else .{};
    const has_data_dir = if (environ_map.get(data_dir_env)) |value| value.len > 0 else false;
    return .{ .dev = dev, .separate_agent = dev or has_data_dir, .dev_paths = true };
}

test "only Debug and automation builds count as development builds" {
    try std.testing.expect(isDevelopmentBuild(.Debug, false));
    try std.testing.expect(isDevelopmentBuild(.ReleaseSafe, true));
    try std.testing.expect(isDevelopmentBuild(.ReleaseFast, true));
    try std.testing.expect(!isDevelopmentBuild(.ReleaseSafe, false));
    try std.testing.expect(!isDevelopmentBuild(.ReleaseFast, false));
    try std.testing.expect(!isDevelopmentBuild(.ReleaseSmall, false));
}

test "an app bundle ignores the launch environment in every build" {
    var env = std.process.Environ.Map.init(std.testing.allocator);
    defer env.deinit();
    try env.put(mode_env, "dev");
    try env.put(data_dir_env, "/tmp/sage-launch-test");
    try std.testing.expectEqual(Mode{}, try mode(false, true, &env));
    try std.testing.expectEqual(Mode{}, try mode(true, true, &env));
}

test "a shipping build outside a bundle keeps the caller check and refuses dev mode" {
    var env = std.process.Environ.Map.init(std.testing.allocator);
    defer env.deinit();
    try std.testing.expectEqual(Mode{}, try mode(false, false, &env));
    try env.put(data_dir_env, "/tmp/sage-launch-test");
    try std.testing.expectEqual(Mode{}, try mode(false, false, &env));
    try env.put(mode_env, "packaged");
    try std.testing.expectEqual(Mode{}, try mode(false, false, &env));
    try env.put(mode_env, "dev");
    try std.testing.expectError(error.DevModeNeedsDebugBuild, mode(false, false, &env));
}

test "a development build follows make dev and make eval" {
    var env = std.process.Environ.Map.init(std.testing.allocator);
    defer env.deinit();
    try std.testing.expectEqual(Mode{ .dev_paths = true }, try mode(true, false, &env));
    try env.put(data_dir_env, "");
    try std.testing.expectEqual(Mode{ .dev_paths = true }, try mode(true, false, &env));
    // `make eval`
    try env.put(data_dir_env, "/tmp/sage-launch-test");
    try std.testing.expectEqual(Mode{ .separate_agent = true, .dev_paths = true }, try mode(true, false, &env));
    // `make dev` on a scratch journal
    try env.put(mode_env, "dev");
    try std.testing.expectEqual(Mode{ .dev = true, .separate_agent = true, .dev_paths = true }, try mode(true, false, &env));
    // `make dev`
    try env.put(data_dir_env, "");
    try std.testing.expectEqual(Mode{ .dev = true, .separate_agent = true, .dev_paths = true }, try mode(true, false, &env));
}
