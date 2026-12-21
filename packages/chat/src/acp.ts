// A minimal Agent Client Protocol (JSON-RPC 2.0 over stdio) connection to a child process.
import type { ChildProcess } from "node:child_process";
import { onLines } from "./cli";

type Json = Record<string, unknown>;

export class AcpError extends Error {
  constructor(
    message: string,
    public code?: number,
  ) {
    super(message);
  }
}

export class AcpConnection {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  private closed: Error | null = null;
  stderr = "";

  constructor(
    private child: ChildProcess,
    private handlers: {
      /** A notification from the agent (e.g. session/update). */
      notify: (method: string, params: Json) => void;
      /** A request from the agent (e.g. session/request_permission). Return the result, or throw AcpError. */
      request: (method: string, params: Json) => Promise<Json>;
    },
  ) {
    onLines(child.stdout!, (line) => this.onLine(line));
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => (this.stderr = (this.stderr + d).slice(-4000)));
    const fail = (why: string) => {
      this.closed = new AcpError(`${why}${this.stderr.trim() ? `: ${this.stderr.trim().slice(-500)}` : ""}`);
      for (const p of this.pending.values()) p.reject(this.closed);
      this.pending.clear();
    };
    child.on("exit", (code, sig) => fail(`The agent process exited (${sig ?? code})`));
    child.on("error", (e) => fail(`The agent process failed to start (${e.message})`));
  }

  private write(msg: Json): void {
    if (this.closed || !this.child.stdin?.writable) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }

  private onLine(line: string): void {
    let m: Json;
    try {
      m = JSON.parse(line) as Json;
    } catch {
      return;
    }
    if (typeof m.method === "string") {
      const params = (m.params ?? {}) as Json;
      if (m.id === undefined || m.id === null) {
        this.handlers.notify(m.method, params);
        return;
      }
      const id = m.id;
      this.handlers
        .request(m.method, params)
        .then((result) => this.write({ id, result }))
        .catch((e: unknown) => this.write({ id, error: { code: e instanceof AcpError && e.code ? e.code : -32603, message: e instanceof Error ? e.message : String(e) } }));
      return;
    }
    const p = this.pending.get(m.id as number);
    if (!p) return;
    this.pending.delete(m.id as number);
    if (m.error) {
      const err = m.error as { code?: number; message?: string; data?: unknown };
      p.reject(new AcpError(`${err.message ?? "ACP error"}${err.data ? ` (${JSON.stringify(err.data).slice(0, 300)})` : ""}`, err.code));
    } else p.resolve((m.result ?? {}) as Json);
  }

  request(method: string, params: Json, timeoutMs = 60_000): Promise<Json> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = timeoutMs > 0 ? setTimeout(() => (this.pending.delete(id), reject(new AcpError(`${method} timed out after ${Math.round(timeoutMs / 1000)} s`))), timeoutMs) : null;
      this.pending.set(id, {
        resolve: (v) => (t && clearTimeout(t), resolve(v)),
        reject: (e) => (t && clearTimeout(t), reject(e)),
      });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.write({ method, params });
  }
}
