import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";

const preload = join(
  import.meta.dirname,
  "..",
  "agent",
  "lib",
  "workflow-guard-preload.ts"
);

// Chat's part: a server that loads the preload and says where it listens.
const chat = `
  const server = require("node:http").createServer();
  server.listen(0, "127.0.0.1", () => {
    console.log(JSON.stringify({ pid: process.pid, port: server.address().port }));
  });
`;
// Sage's part: start Chat, then wait.
const sage = `
  require("node:child_process").spawn(
    process.execPath,
    ["--experimental-strip-types", "--import", ${JSON.stringify(preload)}, "--eval", ${JSON.stringify(chat)}],
    { detached: true, stdio: ["ignore", "inherit", "ignore"] }
  );
  setInterval(() => undefined, 1000);
`;

async function startSage(t: TestContext, env: NodeJS.ProcessEnv) {
  const parent = spawn(process.execPath, ["--eval", sage], {
    env: { ...process.env, SAGE_AGENT_SOCKET: undefined, ...env },
    stdio: ["ignore", "pipe", "ignore"],
  });
  t.after(() => parent.kill("SIGKILL"));
  const [line] = await once(createInterface(parent.stdout), "line");
  const { pid, port } = JSON.parse(line) as { pid: number; port: number };
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has already exited, which is what most of these tests want.
    }
  });
  return { parent, port };
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function portFrees(port: number, tries = 50): Promise<boolean> {
  if (!(await listening(port))) {
    return true;
  }
  if (tries === 0) {
    return false;
  }
  await setTimeout(100);
  return portFrees(port, tries - 1);
}

test("packaged Chat runs while Sage does, and frees its port after a force quit", async (t) => {
  const { parent, port } = await startSage(t, {
    SAGE_AGENT_SOCKET: "/tmp/sage-parent-watch-test.sock",
  });
  await setTimeout(2500);
  assert.equal(await listening(port), true);

  parent.kill("SIGKILL");
  await once(parent, "exit");
  assert.ok(await portFrees(port), "Chat still holds its port");
});

test("a Chat server that Sage did not start keeps running", async (t) => {
  const { parent, port } = await startSage(t, {});
  parent.kill("SIGKILL");
  await once(parent, "exit");
  await setTimeout(2500);
  assert.equal(await listening(port), true);
});
