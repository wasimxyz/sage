// Entries, chats, and searches go to Ollama's port, and another program can hold
// that port. Sage and packaged Chat must send text only to the Ollama that Sage
// started. The behavior is tested in src/ollama_server.zig and
// agent/scripts/local-ai.test.ts. These checks keep a new call from skipping it.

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

test("every Ollama call in Sage connects in connectLocal, which checks the listener on both sides", () => {
  const ollama = read("src/ollama.zig");
  const start = ollama.indexOf("fn connectLocal(");
  const end = ollama.indexOf("\n}\n", start);
  assert.ok(start >= 0 && end > start, "could not slice `connectLocal`");
  const body = ollama.slice(start, end);

  const connect = body.indexOf("IpAddress.connect(");
  assert.ok(connect > 0, "connectLocal does not connect");
  assert.equal(
    count(ollama, ".connect("),
    1,
    "src/ollama.zig opens a connection outside connectLocal, so it can send text to a program that took the port."
  );
  assert.match(
    body.slice(0, connect),
    /\.none => return error\.OllamaNotRunning,\s*\.child => \|server\| server\.listenerPid\(io\) orelse return error\.OllamaNotRunning,/u
  );
  assert.match(
    body.slice(connect),
    /listener\.child\.listenerPid\(io\) != pid\) \{\s*stream\.close\(io\);\s*return error\.OllamaNotRunning;/u
  );
});

test("Sage trusts a server it did not start only for SAGE_EVAL_OLLAMA_PORT", () => {
  assert.match(read("src/ollama.zig"), /pub var listener: Listener = \.none;/u);
  const main = read("src/main.zig");
  assert.match(
    main,
    /if \(ollama\.evalPort\(build_options\.automation, init\.environ_map\)\) \|eval_port\| \{\s*ollama\.port = eval_port;\s*ollama\.listener = \.eval_runner;\s*\}/u
  );
  assert.ok(
    main.includes(
      "if (ollama.listener == .none) ollama.listener = .{ .child = &app.ollama_server };"
    )
  );
  let uses = 0;
  for (const name of readdirSync(join(repoRoot, "src"))) {
    if (name.endsWith(".zig") && name !== "ollama.zig") {
      uses += count(read(`src/${name}`), ".eval_runner");
    }
  }
  assert.equal(uses, 1, "another file in src/ turns the listener check off");
});

test("packaged Chat uses the checked fetch for the model list and the prompt", () => {
  const agent = read("agent/agent/agent.ts");
  assert.match(
    agent,
    /const localAiFetch = packagedChat\(\)\s*\? createLocalAiFetch\(sageOllamaPid\)\s*: undefined;/u
  );
  assert.ok(agent.includes("createOllama({ baseURL, fetch: localAiFetch })"));
  assert.ok(agent.includes("assertLocalModel(baseURL, modelId, localAiFetch)"));
  assert.equal(count(agent, "createOllama("), 1);
});
