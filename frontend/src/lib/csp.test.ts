import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { chatRelayOrigin } from "./chat/chat-relay.ts";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

const cspContent = /content="([^"]+)"\s+http-equiv="Content-Security-Policy"/u;
const whitespace = /\s+/u;

function contentSecurityPolicy(): string {
  const match = cspContent.exec(html);
  assert.ok(match, "index.html is missing its content security policy");
  return match[1] ?? "";
}

function sources(directive: string): string[] {
  const policy = contentSecurityPolicy()
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${directive} `));
  assert.ok(policy, `the policy is missing ${directive}`);
  return policy.split(whitespace).slice(1);
}

test("connect-src does not mention canirun", () => {
  for (const source of sources("connect-src")) {
    assert.ok(
      !source.toLowerCase().includes("canirun"),
      `${source} lets the page reach canirun`
    );
  }
});

test("connect-src reaches only this app and the local servers", () => {
  const allowed = ["'self'", "ws://127.0.0.1", "http://127.0.0.1", "zero://"];

  for (const source of sources("connect-src")) {
    assert.ok(
      allowed.some((prefix) => source.startsWith(prefix)),
      `${source} is not a local source`
    );
  }
});

// WebKit sends a waiting request again when its connection dies, to whatever
// holds the port by then. So the page reaches packaged Chat only through Sage.
test("connect-src leaves out Chat's address", () => {
  assert.deepEqual(sources("connect-src"), [
    "'self'",
    "ws://127.0.0.1:5173",
    "http://127.0.0.1:5173",
  ]);
  assert.ok(!sources("connect-src").includes(chatRelayOrigin));
});

test("the policy keeps the rest of the page local", () => {
  assert.deepEqual(sources("default-src"), ["'self'"]);
  assert.deepEqual(sources("img-src"), ["'self'", "data:"]);
});
