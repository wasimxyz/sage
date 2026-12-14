// On the Claude plan, the cloud judge, the simulated user, and a cloud model a
// sweep names for Chat and Dream run the unmodified `claude` CLI, through
// agent/evals/lib/claude-cli.ts (eval-cloud-standin.test.ts checks that the
// stand-in uses it). Each process signs in with the plan and nothing else: it
// gets no API key, no token, and no Claude Code setting from the shell, so it
// can't bill an API key or point at another server. It loads none of your
// CLAUDE.md, plugins, hooks, MCP servers, or memory, runs no tools, and keeps
// no session on disk. The only thing that leaves this Mac is the made-up cases
// under agent/evals/content/data/, as on AI Gateway.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  claudeArgs,
  claudeChildEnv,
} from "../agent/evals/lib/claude-cli.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const shell = {
  AI_GATEWAY_API_KEY: "gw-key-0123456789abcdef",
  ANTHROPIC_API_KEY: "sk-ant-api-0123456789",
  ANTHROPIC_AUTH_TOKEN: "auth-token-0123456789",
  ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
  BLOB_READ_WRITE_TOKEN: "blob-token-0123456789",
  CLAUDECODE: "claudecode-marker",
  CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-0123456789",
  CLAUDE_CODE_SIMPLE: "simple-marker",
  CLAUDE_CODE_USE_BEDROCK: "bedrock-marker",
  EVE_EVAL_AUTH_TOKEN: "eve-token-0123456789",
  HOME: "/Users/someone",
  PATH: "/usr/bin",
  SAGE_DATA_DIR: "/Users/someone/Library/Application Support/Sage",
  SAGE_EVAL_RUN_DIR: "/tmp/run",
  VERCEL_OIDC_TOKEN: "oidc-token-0123456789",
};

test("a claude process gets no key, token, Claude Code setting, or Sage variable", () => {
  const env = claudeChildEnv(shell, 8192);
  const text = JSON.stringify(env);
  for (const [name, value] of Object.entries(shell)) {
    if (name === "HOME" || name === "PATH") {
      continue;
    }
    assert.ok(!text.includes(value), `${name} reached the claude process`);
  }
  assert.equal(env.HOME, "/Users/someone");
  assert.deepEqual(
    Object.keys(env)
      .filter((name) => name.startsWith("CLAUDE"))
      .sort(),
    ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_MAX_OUTPUT_TOKENS"]
  );
});

test("every call turns off tools and customizations and keeps no session", () => {
  const args = claudeArgs({ model: "claude-sonnet-5-5", system: "Grade it." });
  assert.equal(args[args.indexOf("--tools") + 1], "");
  for (const flag of [
    "-p",
    "--safe-mode",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--disable-slash-commands",
    "--system-prompt",
  ]) {
    assert.ok(args.includes(flag), `${flag} is missing`);
  }
});

test("the plan backend starts only the claude CLI and never reads a token", () => {
  const source = readFileSync(
    join(repoRoot, "agent", "evals", "lib", "claude-cli.ts"),
    "utf8"
  );
  assert.match(source, /export const CLAUDE_COMMAND = "claude";/u);
  assert.doesNotMatch(source, /@anthropic-ai\//u);
  assert.doesNotMatch(source, /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY/u);
  assert.doesNotMatch(source, /\.credentials|security find-generic-password/u);
});
