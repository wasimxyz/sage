// `make dev` and `make eval` set variables that make Sage trust more: a page
// from the Vite server, and a Chat agent it did not start. Any program running
// as you can set the same variables for the Sage you installed, so only a
// Debug or automation build outside an app bundle may follow them.
//
// The Zig tests in src/launch.zig check the rule itself. These check that
// nothing in src/ goes around it.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

function zigFiles(dir: string): string[] {
  return readdirSync(join(repoRoot, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(repoRoot, path)).isDirectory()) {
      return zigFiles(path);
    }
    return path.endsWith(".zig") ? [path] : [];
  });
}

/** The file without its comment lines, so prose can name a variable. */
function code(path: string): string {
  return read(path)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

const count = (text: string, part: string) => text.split(part).length - 1;

test("only src/launch.zig reads NATIVE_SDK_MODE", () => {
  const files = zigFiles("src");
  assert.ok(files.includes(join("src", "launch.zig")));
  for (const path of files) {
    if (relative("src", path) === "launch.zig") {
      continue;
    }
    const text = code(path);
    assert.ok(!text.includes("NATIVE_SDK_MODE"), `${path} reads NATIVE_SDK_MODE`);
    assert.ok(!text.includes("launch.mode_env"), `${path} reads launch.mode_env`);
  }
});

test("main.zig asks launch.zig once, with the real build and the real path", () => {
  const main = code("src/main.zig");
  assert.equal(
    count(
      main,
      "const development_build = launch.isDevelopmentBuild(builtin.mode, build_options.automation);"
    ),
    1
  );
  assert.equal(count(main, "launch.isDevelopmentBuild("), 1);
  assert.ok(
    main.includes("const ollama_bundled = ollama_server.runsFromBundle(init.io);")
  );
  assert.equal(
    count(
      main,
      "const launch_mode = try launch.mode(development_build, ollama_bundled, init.environ_map);"
    ),
    1
  );
  assert.equal(count(main, "launch.mode("), 1);
  assert.equal(count(main, ".launch_mode = "), 1);
  assert.ok(main.includes(".launch_mode = launch_mode,"));
  assert.ok(main.includes("const dev_mode = launch_mode.dev;"));
});

test("the token file and the caller check follow the launch mode", () => {
  const main = code("src/main.zig");
  assert.ok(main.includes(".write_discovery = self.launch_mode.separate_agent,"));
  assert.ok(main.includes(".peer_check = !self.launch_mode.separate_agent,"));
  assert.equal(count(main, ".write_discovery ="), 1);
  assert.equal(count(main, ".peer_check ="), 1);
});

test("the page address and the Vite origin follow dev mode", () => {
  const main = code("src/main.zig");
  assert.equal(count(main, "frontend.sourceFromEnv("), 1);
  assert.ok(
    main.includes(
      "if (dev_mode) return native_sdk.frontend.sourceFromEnv(env_map, config);"
    )
  );
  assert.ok(
    main.includes("return frontendSource(self.launch_mode.dev, self.env_map);")
  );
  assert.ok(main.includes(".bridge = app.bridge(dev_mode),"));
  assert.ok(main.includes(".allowed_origins = navigationOrigins(dev_mode),"));
  assert.ok(
    main.includes(
      '.{ .name = "native-sdk.dialog.openFile", .origins = bridgeOrigins(dev_mode) },'
    )
  );
});
