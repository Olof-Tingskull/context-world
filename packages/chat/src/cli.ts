// Finding the CLIs and launching them with a clean environment.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { env } from "@cw/config";

const PATH_DIRS = () => [...(process.env.PATH ?? "").split(path.delimiter), path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];

/** The first executable with this name on PATH or in a common install folder. */
export function findBinary(name: string, override?: string): string | null {
  if (override) return existsSync(override) ? override : null;
  for (const dir of PATH_DIRS()) {
    if (!dir) continue;
    const p = path.join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

export const claudeBinary = () => findBinary("claude", env.CHAT_CLAUDE_BIN);
export const agyBinary = () => findBinary("agy", env.CHAT_AGY_BIN);

/**
 * The child's environment: only what a CLI needs to find its own sign-in (HOME) and run.
 * Nothing from our .env (database, bucket, auth secrets, API keys) is passed on, so the CLIs bill the user's own subscription.
 */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM", "TZ", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"];
  const out: NodeJS.ProcessEnv = {};
  for (const k of keep) if (process.env[k] !== undefined) out[k] = process.env[k];
  return { ...out, ...extra };
}

/** A private, stable working directory per chat (outside the repo, so no project instructions are found). */
export function chatWorkDir(chatId: string): string {
  const dir = path.join(os.tmpdir(), "cw-chat", chatId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function launch(binary: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}): ChildProcess {
  return spawn(binary, args, { cwd, env: childEnv(extraEnv), stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
}

/** Ends a child and its process group: SIGTERM, then SIGKILL after a grace period. */
export function terminate(child: ChildProcess, graceMs = 3000): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const kill = (sig: NodeJS.Signals) => {
    try {
      if (child.pid && process.platform !== "win32") process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      /* already gone */
    }
  };
  kill("SIGTERM");
  const t = setTimeout(() => kill("SIGKILL"), graceMs);
  child.once("exit", () => clearTimeout(t));
}

export function version(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, ["--version"], { env: childEnv(), timeout: 5000 }, (err, stdout) => resolve(err ? null : stdout.trim().split("\n")[0] ?? null));
  });
}

/** Splits a byte stream into lines. */
export function onLines(stream: NodeJS.ReadableStream, fn: (line: string) => void): void {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) fn(line);
    }
  });
  stream.on("end", () => {
    if (buf.trim()) fn(buf.trim());
    buf = "";
  });
}
