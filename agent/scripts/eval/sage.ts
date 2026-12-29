// The throwaway Sage that each person gets.
//
// The runner builds Sage once per memory value, under install prefixes of its
// own, so `zig-out/bin/Sage` stays the `make build` binary and sweeps can run
// side by side. Each person then gets a
// fresh data directory (a stub frontend and a link to `app.json`) and a Sage
// started from that directory. The eval Sage is an automation build outside an
// app bundle, so it runs the Ollama named by `SAGE_OLLAMA_PATH` on the dev port
// (11436) and starts it at launch. It never touches the real journal: it opens
// only the folder `SAGE_DATA_DIR` names.

import { type ChildProcess, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EVAL_ENV, type Memory } from "../../evals/lib/schema.ts";
import {
  type Env,
  EVAL_HIDE_WINDOW_ENV,
  EVAL_OLLAMA_PORT_ENV,
  withoutSecrets,
} from "./env.ts";
import {
  captureCommand,
  hasExited,
  onKillAll,
  readLogTail,
  runCommand,
  spawnTracked,
  stopProcess,
  succeeded,
  waitFor,
} from "./proc.ts";
import { removeLeftovers } from "./run-folders.ts";

const stubIndexHtml =
  '<!doctype html><html><head><meta charset="utf-8"><title>Sage eval</title></head><body></body></html>\n';

const BUILD_PREFIX = "eval-mem";

/** Where this run's automation build for a memory value is installed. */
export function installPrefix(
  root: string,
  memory: Memory,
  pid = process.pid
): string {
  const name = `${BUILD_PREFIX}${memory === "on" ? "1" : "0"}-${pid}`;
  return join(root, "zig-out", name);
}

export function sageBinary(root: string, memory: Memory): string {
  return join(installPrefix(root, memory), "bin", "Sage");
}

/**
 * `native build` forwards -D flags only and passes no prefix of its own for an
 * ejected app, so the throwaway install arrives as an option, not --prefix.
 * The automation flag is why these builds live under their own prefix.
 */
export function nativeBuildArgs(prefix: string, memory: Memory): string[] {
  return [
    "build",
    `-Dinstall-prefix=${prefix}`,
    "-Dautomation=true",
    `-Dmemory=${memory === "on" ? "true" : "false"}`,
  ];
}

/** Builds Sage with automation for one memory value. Returns the binary's path. */
export async function buildSage(options: {
  logFile: string;
  memory: Memory;
  root: string;
}): Promise<string> {
  const { memory, root } = options;
  const prefix = installPrefix(root, memory);
  console.log(`Building Sage with memory ${memory} (${prefix})`);
  const result = await runCommand("native", nativeBuildArgs(prefix, memory), {
    cwd: root,
    echoPrefix: `[build mem-${memory}]`,
    env: withoutSecrets(),
    logFile: options.logFile,
  });
  if (!succeeded(result)) {
    throw new Error(
      `native build failed for memory ${memory} (exit ${result.code}). Log: ${options.logFile}`
    );
  }
  const binary = sageBinary(root, memory);
  if (!existsSync(binary)) {
    throw new Error(`Sage was not built at ${binary}.`);
  }
  return binary;
}

/** Deletes both of this run's automation installs. Safe to call twice. */
export function removeBuilds(root: string): void {
  for (const memory of ["on", "off"] as const) {
    rmSync(installPrefix(root, memory), { force: true, recursive: true });
  }
}

/** Deletes the automation installs of runs that were killed. */
export function removeLeftoverBuilds(root: string): void {
  removeLeftovers(join(root, "zig-out"), BUILD_PREFIX);
}

/** A fresh data directory with the stub frontend and a link to `app.json`. */
export function prepareDataDir(root: string, parent = tmpdir()): string {
  const dataDir = mkdtempSync(join(parent, "sage-eval-"));
  mkdirSync(join(dataDir, "frontend", "dist"), { recursive: true });
  writeFileSync(join(dataDir, "frontend", "dist", "index.html"), stubIndexHtml);
  symlinkSync(join(root, "app.json"), join(dataDir, "app.json"));
  return dataDir;
}

export function discoveryFileOf(dataDir: string): string {
  return join(dataDir, "agent-server.json");
}

export function automationDirOf(dataDir: string): string {
  return join(dataDir, ".zig-cache", "native-sdk-automation");
}

export interface SageEnvOptions {
  base?: Env;
  dataDir: string;
  /** A folder of Dream prompts, for a Dream prompt variant. Omit for `baseline`. */
  dreamPromptsDir?: string;
  embedModel: string;
  ollamaBin: string;
  /**
   * The cloud stand-in's port, when the sweep names a cloud model. Sage then
   * uses the stand-in as its Ollama, and starts none of its own.
   */
  ollamaPort?: number;
  summaryModel: string;
}

/**
 * The environment for a Sage launch. It starts from the runner's environment
 * with credentials removed, drops the variables that change how Sage picks its
 * mode or folder, and sets only what the eval needs. There is no
 * NATIVE_SDK_MODE: Sage picks the dev port and `SAGE_OLLAMA_PATH` because this
 * is an automation build that does not sit in an app bundle. Sage starts with
 * no window on screen and no Dock icon.
 */
export function sageEnv(options: SageEnvOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(
    withoutSecrets(options.base ?? process.env)
  )) {
    if (!(name.startsWith("SAGE_") || name.startsWith("NATIVE_SDK_"))) {
      env[name] = value;
    }
  }
  env.SAGE_DATA_DIR = options.dataDir;
  env[EVAL_HIDE_WINDOW_ENV] = "1";
  env.SAGE_EMBED_MODEL = options.embedModel;
  env.SAGE_OLLAMA_PATH = options.ollamaBin;
  env.SAGE_SUMMARY_MODEL = options.summaryModel;
  if (options.dreamPromptsDir !== undefined) {
    env[EVAL_ENV.dreamPrompts] = options.dreamPromptsDir;
  }
  if (options.ollamaPort !== undefined) {
    env[EVAL_OLLAMA_PORT_ENV] = String(options.ollamaPort);
  }
  return env;
}

/** Where Sage writes the pid of the Ollama it starts (src/ollama_server.zig). */
export function ollamaPidFileOf(dataDir: string): string {
  return join(dataDir, "ollama", "serve.pid");
}

/** The command line of a process, or null when there is no such process. */
function commandLineOf(pid: number): string | null {
  const result = spawnSync("/bin/ps", ["-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * Ends the Ollama a Sage left running. Sage starts it in a group of its own and
 * stops it only on a normal quit, so a Sage that was killed leaves it holding
 * the port. The pid file names it. It is ended only when that pid is still a
 * process running `ollamaBin`, so a reused pid is left alone. Synchronous, for
 * exit handlers. Returns true when it ended something.
 */
export function endLeftoverOllama(dataDir: string, ollamaBin: string): boolean {
  const pidFile = ollamaPidFileOf(dataDir);
  let pid: number;
  try {
    pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 1) {
    return false;
  }
  if (commandLineOf(pid)?.includes(ollamaBin) !== true) {
    return false;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
      break;
    } catch {
      // The group may be gone while the process is not.
    }
  }
  rmSync(pidFile, { force: true });
  return true;
}

export interface SageRun {
  /** The folder with `.zig-cache/native-sdk-automation`, which the seed script drives. */
  automationCwd: string;
  child: ChildProcess;
  dataDir: string;
  discoveryFile: string;
  logFile: string;
  manifestPath: string;
  stop: () => Promise<void>;
}

export interface StartSageOptions extends SageEnvOptions {
  /** Waits for Sage's automation to answer. Tests replace it. */
  automateWait?: (cwd: string) => Promise<boolean>;
  binary: string;
  startTimeoutMs?: number;
}

async function nativeAutomateWait(cwd: string): Promise<boolean> {
  const waited = await captureCommand("native", ["automate", "wait"], {
    cwd,
    env: withoutSecrets(),
    timeoutMs: 120_000,
  });
  return waited.code === 0;
}

/**
 * Removes what an earlier Sage left in a data directory to say it was up: its
 * discovery file and its automation folder. A Sage started again in the same
 * directory (the runner does this to move past chats to their own days) must
 * be waited for on its own files, and must not find old commands to replay.
 * A first start finds nothing to remove.
 */
export function clearStartMarkers(dataDir: string): void {
  rmSync(discoveryFileOf(dataDir), { force: true });
  rmSync(automationDirOf(dataDir), { force: true, recursive: true });
}

/** Starts Sage in its data directory and waits until automation answers. */
export async function startSage(options: StartSageOptions): Promise<SageRun> {
  const { dataDir } = options;
  const logFile = join(dataDir, "sage.log");
  clearStartMarkers(dataDir);
  const env = sageEnv(options);
  const child = spawnTracked(options.binary, [], {
    cwd: dataDir,
    detached: true,
    env,
    logFile,
  });
  // A run that is interrupted ends Sage with SIGKILL, which leaves its Ollama.
  const forget = onKillAll(() => {
    endLeftoverOllama(dataDir, options.ollamaBin);
  });
  const stop = async (): Promise<void> => {
    await stopProcess(child, { graceMs: 20_000, group: true });
    endLeftoverOllama(dataDir, options.ollamaBin);
    forget();
  };
  const discoveryFile = discoveryFileOf(dataDir);
  const automationDir = automationDirOf(dataDir);
  const ready = await waitFor(
    () => existsSync(discoveryFile) && existsSync(automationDir),
    {
      giveUp: () =>
        hasExited(child) ? "Sage exited before it was ready." : null,
      intervalMs: 100,
      timeoutMs: options.startTimeoutMs ?? 30_000,
    }
  );
  if (!ready.ok) {
    const what = existsSync(discoveryFile)
      ? "its automation folder"
      : "agent-server.json";
    const tail = readLogTail(logFile);
    await stop();
    throw new Error(
      `Sage did not write ${what} (${ready.reason}). Log:\n${tail || "(empty)"}`
    );
  }
  const automateWait = options.automateWait ?? nativeAutomateWait;
  if (!(await automateWait(dataDir))) {
    const tail = readLogTail(logFile);
    await stop();
    throw new Error(
      `Sage automation did not become ready. Log:\n${tail || "(empty)"}`
    );
  }
  return {
    automationCwd: dataDir,
    child,
    dataDir,
    discoveryFile,
    logFile,
    manifestPath: join(dataDir, "manifest.json"),
    stop,
  };
}
