// An eval sweep may name a cloud model, such as claude-haiku-5-5, for Chat and
// Dream. The runner then answers for it with a stand-in that speaks Ollama's
// API (agent/scripts/eval/cloud-standin.ts) and sends the made-up cases to the
// model: through the claude CLI on the Claude plan, or to AI Gateway. Only an
// eval-built Sage may reach it: Sage, Chat, and the frontend never name it, it
// listens only on loopback, and only a build compiled with -Dautomation=true
// reads the port that points Sage at it.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CLOUD_MODELS } from "../agent/evals/lib/cloud-models.ts";
import { startCloudStandIn } from "../agent/scripts/eval/cloud-standin.ts";
import { EVAL_OLLAMA_PORT_ENV, isSecretName } from "../agent/scripts/eval/env.ts";
import { eveDevEnv } from "../agent/scripts/eval/eve.ts";
import { sageEnv } from "../agent/scripts/eval/sage.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir = join(repoRoot, "agent");

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...filesUnder(path));
    } else {
      found.push(path);
    }
  }
  return found;
}

function read(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

const shipped = ["agent/agent", "src", "frontend/src"];

test("nothing Sage ships names the stand-in or a cloud model", () => {
  const forbidden: [string, RegExp][] = [
    ["the stand-in (cloud-standin)", /cloud-standin/u],
    ["the cloud model list (cloud-models)", /cloud-models/u],
    ...CLOUD_MODELS.map((model): [string, RegExp] => [
      `the cloud model ${model}`,
      new RegExp(model.replaceAll(".", "\\."), "u"),
    ]),
  ];
  for (const dir of shipped) {
    const files = filesUnder(join(repoRoot, dir));
    assert.ok(files.length > 0, `${dir}/ has files to check`);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of forbidden) {
        assert.ok(!pattern.test(text), `${relative(repoRoot, file)} names ${what}`);
      }
    }
  }
});

test("the stand-in listens only on 127.0.0.1", async (t) => {
  const source = read("agent/scripts/eval/cloud-standin.ts");
  const listens = source.split(".listen(").length - 1;
  assert.equal(listens, 1);
  assert.ok(source.includes('.listen(0, "127.0.0.1",'));

  const runDir = join(
    process.env.TMPDIR ?? "/tmp",
    `sage-standin-security-${process.pid}-${Date.now()}`
  );
  const standIn = await startCloudStandIn({
    // Nothing is sent: the test only reads where the stand-in listens.
    backendHost: "127.0.0.1:1",
    capUsd: 0,
    cloud: "claude",
    planModel: () => {
      throw new Error("No model call in this test.");
    },
    logFile: join(runDir, "cloud-standin.log"),
    models: [...CLOUD_MODELS],
    prices: Object.fromEntries(
      CLOUD_MODELS.map((model) => [model, { inputPerM: 1, outputPerM: 5 }])
    ),
    runDir,
    sweepId: "security-test",
  });
  t.after(() => standIn.stop());
  assert.match(standIn.host, /^127\.0\.0\.1:\d+$/u);
  assert.match(standIn.url, /^http:\/\/127\.0\.0\.1:\d+\/api$/u);
});

test("on the Claude plan, the stand-in reaches Claude only through the claude CLI backend", () => {
  const standIn = read("agent/scripts/eval/cloud-standin.ts");
  const plan = read("agent/scripts/eval/cloud-standin-plan.ts");
  for (const [path, source] of [
    ["cloud-standin.ts", standIn],
    ["cloud-standin-plan.ts", plan],
  ] as const) {
    assert.doesNotMatch(source, /@anthropic-ai\//u, `${path} imports an Anthropic SDK`);
    assert.doesNotMatch(source, /node:child_process/u, `${path} starts a process`);
    assert.doesNotMatch(
      source,
      /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|\.credentials/u,
      `${path} reads a token`
    );
  }
  assert.ok(
    standIn.includes('from "../../evals/lib/claude-cli.ts";'),
    "the stand-in uses lib/claude-cli.ts"
  );
  // The default plan model is the claude -p backend, with no settings of its own.
  assert.ok(
    standIn.includes("ctx.options.planModel?.(input) ?? createClaudeCliModel(input)")
  );
});

test("only an automation build reads SAGE_EVAL_OLLAMA_PORT", () => {
  const ollama = read("src/ollama.zig");
  const main = read("src/main.zig");
  // The name appears once, as the constant evalPort reads.
  assert.equal(ollama.split(`"${EVAL_OLLAMA_PORT_ENV}"`).length - 1, 1);
  assert.ok(ollama.includes(`pub const eval_port_env = "${EVAL_OLLAMA_PORT_ENV}";`));
  // evalPort returns before it reads anything when the build has no automation.
  const body = ollama.split("pub fn evalPort(comptime automation: bool")[1] ?? "";
  const firstLine = body.split("\n")[1]?.trim();
  assert.equal(firstLine, "if (comptime !automation) return null;");
  // main passes the build option, never a constant true.
  assert.ok(main.includes("ollama.evalPort(build_options.automation, init.environ_map)"));
  assert.ok(!main.includes("ollama.evalPort(true"));
  // No other file in src/ reads the variable or the parser behind it.
  for (const file of filesUnder(join(repoRoot, "src"))) {
    const path = relative(repoRoot, file);
    if (path === "src/ollama.zig" || !path.endsWith(".zig")) {
      continue;
    }
    const text = readFileSync(file, "utf8");
    assert.ok(!text.includes(EVAL_OLLAMA_PORT_ENV) || path === "src/main.zig", `${path} names ${EVAL_OLLAMA_PORT_ENV}`);
    assert.ok(!text.includes("eval_port_env"), `${path} reads eval_port_env`);
    assert.ok(!text.includes("evalPortFrom("), `${path} calls evalPortFrom`);
  }
});

const shell = {
  AI_GATEWAY_API_KEY: "gw-key-0123456789abcdef",
  HOME: "/Users/someone",
  PATH: "/usr/bin",
  [EVAL_OLLAMA_PORT_ENV]: "52001",
  VERCEL_OIDC_TOKEN: "oidc-token-0123456789",
};

test("with the stand-in, Sage gets its port and no credentials", () => {
  const env = sageEnv({
    base: shell,
    dataDir: "/tmp/sage-eval-x",
    embedModel: "nomic-embed-text",
    ollamaBin: "/opt/ollama",
    ollamaPort: 52_000,
    summaryModel: CLOUD_MODELS[0] ?? "claude-haiku-5-5",
  });
  assert.equal(env[EVAL_OLLAMA_PORT_ENV], "52000");
  for (const name of Object.keys(env)) {
    assert.ok(!isSecretName(name), `Sage gets ${name}`);
  }
  assert.ok(!JSON.stringify(env).includes(shell.AI_GATEWAY_API_KEY));
  assert.ok(!JSON.stringify(env).includes(shell.VERCEL_OIDC_TOKEN));
});

test("with the stand-in, eve dev gets its address, no credentials, and no Sage port", () => {
  const env = eveDevEnv({
    agentDir,
    base: shell,
    ollamaBaseUrl: "http://127.0.0.1:52000/api",
    withWorkflowGuard: true,
  });
  assert.equal(env.OLLAMA_BASE_URL, "http://127.0.0.1:52000/api");
  assert.equal(env[EVAL_OLLAMA_PORT_ENV], undefined);
  assert.ok(!JSON.stringify(env).includes(shell.AI_GATEWAY_API_KEY));
  assert.ok(!JSON.stringify(env).includes(shell.VERCEL_OIDC_TOKEN));
});
