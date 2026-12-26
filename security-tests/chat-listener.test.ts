// Chat's port gets messages and the agent token, and another program can hold
// that port. Packaged Sage must send them only to the Chat server that it
// started, and never from the web view, which sends a waiting request again to
// whatever holds the port next. The behavior is tested in src/chat_relay.zig,
// src/eve_sidecar.zig, src/main.zig, frontend/src/lib/chat/, and
// agent/scripts/workflow-guard.test.ts. These checks keep a new call from
// skipping it.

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

test("a packaged page never gets the token", () => {
  const body = zigFunction(read("src/main.zig"), "handleChatAgentToken");
  const packaged = body.slice(
    body.indexOf("if (self.eve.packaged) {"),
    body.indexOf("if (!ready)")
  );
  assert.match(packaged, /return [^\n]*\\"token\\":\\"\\"/u);
  assert.doesNotMatch(packaged, /token_hex/u);
});

test("Chat requests go out through connectToServer, once, with the token added there", () => {
  const relay = read("src/chat_relay.zig").split('\ntest "')[0] ?? "";
  const shipped = relay.slice(0, relay.indexOf("const test_token"));
  assert.ok(shipped.length > 0, "could not slice src/chat_relay.zig");
  assert.equal(count(shipped, "IpAddress.connect("), 0);
  assert.equal(count(shipped, "eve_sidecar.connectToServer("), 1);
  assert.equal(
    count(shipped, "writeAll(request.bytes)"),
    1,
    "src/chat_relay.zig sends a request in more than one place."
  );
  assert.match(
    zigFunction(read("src/main.zig"), "handleChatRequest"),
    /try requireUnlocked\(self\);[^}]*const pid = self\.eve\.listenerPid\(\) orelse return error\.ChatNotListening;/u
  );
});

test("the web view has no way to reach Chat's port", () => {
  const policy = /connect-src ([^;"]*)/u.exec(read("frontend/index.html"))?.[1];
  assert.equal(
    policy,
    "'self' ws://127.0.0.1:5173 http://127.0.0.1:5173",
    "connect-src names another address, so WebKit can send a message there."
  );
  assert.match(
    read("frontend/src/lib/chat/eve-host.ts"),
    /return import\.meta\.env\.DEV \? "" : chatRelayOrigin;/u
  );
  assert.match(
    read("frontend/src/lib/chat/chat-relay.ts"),
    /export const chatRelayOrigin = "http:\/\/[a-z.]+\.invalid";/u
  );
  assert.match(
    read("frontend/src/main.tsx"),
    /if \(!import\.meta\.env\.DEV\) \{\s*installChatRelay\(chatRelayBridge\);/u
  );
});

test("a message too long for the bridge stays in the box", () => {
  const screen = read("frontend/src/components/chat-screen.tsx");
  const submit = screen.slice(screen.indexOf("const handleSubmit = useCallback("));
  const check = submit.indexOf("if (chatMessageTooLong(next)) {");
  assert.ok(check > 0 && check < submit.indexOf('setText("");'));
  // The SDK drops the answer to an oversized call, so none may be made.
  const relay = read("frontend/src/lib/chat/chat-relay.ts");
  const refuse = relay.indexOf("reject(new ChatMessageTooLongError());");
  assert.ok(refuse > 0 && refuse < relay.indexOf("bridge.send(request)"));
});

test("locking and quitting stop the replies that are still coming in", () => {
  const main = read("src/main.zig");
  const lock = zigFunction(main, "finishSessionLock");
  const cancel = lock.indexOf("self.chat_relay.cancelAll();");
  assert.ok(cancel > 0 && cancel < lock.indexOf("self.eve.stop();"));
  assert.equal(count(main, "self.chat_relay.stop();\n"), 2);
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
    /sendMessage\(\{\s*checkServer: \(\) =>\s*chatTokenForRequest\(\{ read: getChatAgentToken, waitMs: 0 \}\),/u
  );
  // It asks before it does anything else with the message.
  const steps = read("frontend/src/lib/chat/message-send.ts");
  const start = steps.indexOf("export async function sendMessage(");
  assert.ok(start > 0, "sendMessage is missing");
  assert.equal(
    steps.indexOf("await ", start),
    steps.indexOf("await checkServer();", start)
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
