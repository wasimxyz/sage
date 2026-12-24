// The agent token goes to Chat's port, and another program can hold that port.
// Packaged Sage must send it only while the Chat server that Sage started does.
// The behavior is tested in src/eve_sidecar.zig, src/main.zig,
// frontend/src/lib/chat/, and agent/scripts/workflow-guard.test.ts. These checks
// keep a new call from skipping it.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** One top-level Zig function, from its name to its closing brace. */
function zigFunction(source: string, name: string): string {
  const start = source.indexOf(`fn ${name}(`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(start >= 0 && end > start, `could not slice \`${name}\``);
  return source.slice(start, end);
}

test("the page gets the token only while Sage's own Chat server listens", () => {
  const body = zigFunction(read("src/main.zig"), "handleChatAgentToken");
  assert.match(
    body,
    /const listening = !self\.eve\.packaged or self\.eve\.listenerPid\(\) != null;/u
  );
  assert.match(body, /or !listening\) \{\s*return [^\n]*\\"token\\":\\"\\"/u);
});

test("session controls connect in connectToServer, which checks the listener on both sides", () => {
  const sidecar = read("src/eve_sidecar.zig");
  assert.equal(
    count(sidecar, "IpAddress.connect("),
    1,
    "src/eve_sidecar.zig opens a connection outside connectToServer, so it can send the token to a program that took the port."
  );
  const body = zigFunction(sidecar, "connectToServer");
  const connect = body.indexOf("IpAddress.connect(");
  assert.ok(connect > 0, "connectToServer does not connect");
  assert.match(
    body.slice(0, connect),
    /if \(!ollama_server\.listensOn\(pid, server_port\)\) return null;/u
  );
  assert.match(
    body.slice(connect),
    /if \(!ollama_server\.listensOn\(pid, server_port\)\) \{\s*stream\.close\(io\);\s*return null;/u
  );
  assert.match(
    zigFunction(read("src/main.zig"), "endPendingSessions"),
    /const pid = self\.eve\.listenerPid\(\) orelse return;/u
  );
});

test("a Chat server that has only started is not ready", () => {
  const sidecar = read("src/eve_sidecar.zig");
  assert.equal(count(sidecar, "self.setKind(.ready"), 0);
  assert.match(
    sidecar,
    /self\.setKind\(if \(self\.listenerPid\(\) != null\) \.ready else \.starting, ""\);/u
  );
});

test("the page reads the token for each request and keeps no copy", () => {
  const root = join(repoRoot, "frontend/src");
  const users = readdirSync(root, { encoding: "utf8", recursive: true })
    .filter((name) => /\.tsx?$/u.test(name))
    .filter((name) =>
      readFileSync(join(root, name), "utf8").includes("getChatAgentToken")
    )
    .sort();
  assert.deepEqual(users, ["bridge.ts", "components/chat-screen.tsx"]);
  assert.match(
    read("frontend/src/components/chat-screen.tsx"),
    /headers: async \(\)[^{]*\{\s*const token = await chatTokenForRequest\(\{\s*read: getChatAgentToken,/u
  );
});

test("a message fails at once while Sage's Chat server is gone, so its text is never lost", () => {
  const screen = read("frontend/src/components/chat-screen.tsx");
  assert.match(
    screen,
    /const send = async \(\) => \{[^;]*await chatTokenForRequest\(\{ read: getChatAgentToken, waitMs: 0 \}\);/u
  );
  assert.match(screen, /waitMs: sendingRef\.current \? 0 : chatTokenWaitMs,/u);
  assert.match(
    screen,
    /sendingRef\.current = true;\s*try \{\s*const \{ deliveryId \} = await sendToAgent\(text\);\s*lastSentRef\.current = \{ deliveryId, text \};\s*\} finally \{\s*sendingRef\.current = false;/u
  );
  assert.equal(
    count(screen, "agent.send") + count(screen, "sendToAgent("),
    1,
    "chat-screen.tsx sends a message outside sendTurn, so it can wait out of sight."
  );
});

test("each Chat server gets a token of its own", () => {
  const sidecar = read("src/eve_sidecar.zig");
  const attempt = sidecar.slice(
    sidecar.indexOf("fn attempt("),
    sidecar.indexOf("pub fn stop(")
  );
  const renew = attempt.indexOf("agent_server.renewToken(agent) catch {");
  const spawn = attempt.indexOf("std.process.spawn(io,");
  const secrets = attempt.indexOf(
    "self.writeSpawnSecrets(&child, &agent.token_hex)"
  );
  assert.ok(renew > 0 && renew < spawn && spawn < secrets);
});

test("the page asks health only once chat.agent says Sage's own server is there", () => {
  const provider = read("frontend/src/components/chat-provider.tsx");
  assert.equal(count(provider, "fetchEveReady()"), 2, "one call and its name");
  assert.match(
    provider,
    /shouldAskHealth\(startup\.sidecar\)\s*\? await fetchEveReady\(\)\s*: false/u
  );
});
