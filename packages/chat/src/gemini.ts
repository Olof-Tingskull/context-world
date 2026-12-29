// Gemini through the installed Antigravity CLI (`agy acp`), on the user's own sign-in.
// The unmodified CLI runs its own agent loop over ACP; context-world only supplies its MCP server (the loopback bridge),
// approves permission requests for those tools only, and renders session/update notifications.
// Each turn is a fresh process; the conversation continues with the native session/resume (never by replaying history).
import { appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpConnection, AcpError } from "./acp";
import { MCP_SERVER_NAME } from "./bridge";
import { agyBinary, chatWorkDir, launch, terminate } from "./cli";
import type { TurnInput, TurnResult } from "./claude";
import type { ChatEvent } from "./events";

type Json = Record<string, unknown>;

const ARGS = ["acp", "--stdio", "--include-default-customizations=false", "--sandbox", "--disable-telemetry"];
const ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" };

const debugFile = process.env.CW_CHAT_DEBUG ? path.join(os.tmpdir(), "cw-chat-acp.log") : null;
const debug = (dir: string, m: unknown) => debugFile && appendFileSync(debugFile, `${dir} ${JSON.stringify(m)}\n`);

function connect(cwd: string, handlers: ConstructorParameters<typeof AcpConnection>[1]) {
  const bin = agyBinary();
  if (!bin) throw new AcpError("Antigravity (`agy`) was not found. Install it and sign in, or set CHAT_AGY_BIN.");
  const child = launch(bin, ARGS, cwd, ENV);
  const conn = new AcpConnection(child, {
    notify: (method, params) => (debug("<<", { method, params }), handlers.notify(method, params)),
    request: (method, params) => (debug("<<?", { method, params }), handlers.request(method, params)),
  });
  return { child, conn };
}

async function initialize(conn: AcpConnection): Promise<Json> {
  return conn.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "context-world", version: "0.1.0" } }, 30_000);
}

interface ConfigOption {
  id: string;
  category?: string;
  currentValue?: string;
  options?: { value: string; name: string }[];
}
const option = (opts: unknown, id: string) => ((opts as ConfigOption[] | undefined) ?? []).find((o) => o.id === id || o.category === id);

// ---------- Catalog ----------

export interface GeminiCatalog {
  models: { id: string; name: string; efforts: { id: string; name: string }[]; defaultEffort: string | null }[];
  defaultModel: string | null;
}

let cache: { at: number; value: GeminiCatalog } | null = null;
let inflight: Promise<GeminiCatalog> | null = null;

/** Models and thinking levels the signed-in CLI offers, read from a scratch session (no prompt is sent). Cached for 10 minutes. */
export function geminiCatalog(refresh = false): Promise<GeminiCatalog> {
  if (!refresh && cache && Date.now() - cache.at < 10 * 60_000) return Promise.resolve(cache.value);
  inflight ??= discover()
    .then((value) => ((cache = { at: Date.now(), value }), value))
    .finally(() => (inflight = null));
  return inflight;
}

async function discover(): Promise<GeminiCatalog> {
  const cwd = chatWorkDir("catalog");
  const { child, conn } = connect(cwd, { notify: () => {}, request: async () => ({ outcome: { outcome: "cancelled" } }) });
  try {
    await initialize(conn);
    const ses = await conn.request("session/new", { cwd, mcpServers: [] }, 60_000);
    const sessionId = String(ses.sessionId);
    const modelOpt = option(ses.configOptions, "model");
    const models: GeminiCatalog["models"] = [];
    for (const m of modelOpt?.options ?? []) {
      let opts: unknown = ses.configOptions;
      if (m.value !== modelOpt?.currentValue) {
        const r = await conn.request("session/set_config_option", { sessionId, configId: modelOpt!.id, value: m.value }, 30_000).catch(() => null);
        opts = r?.configOptions;
      }
      const effort = option(opts, "thought_level");
      models.push({ id: m.value, name: m.name, efforts: (effort?.options ?? []).map((o) => ({ id: o.value, name: o.name })), defaultEffort: effort?.currentValue ?? null });
    }
    await conn.request("session/close", { sessionId }, 10_000).catch(() => {});
    return { models, defaultModel: modelOpt?.currentValue ?? null };
  } finally {
    terminate(child);
  }
}

// ---------- Turns ----------

/** Our tool's name from an ACP tool call ("mcp_cw_list", "Run mcp_cw_list", "cw/list"), or null if it is not one of context-world's MCP tools. */
export function ourToolName(toolCall: Json, known: Set<string>): string | null {
  const candidates = [toolCall.name, toolCall.title].filter((x): x is string => typeof x === "string");
  const re = new RegExp(`^(?:run\\s+)?(?:mcp_{1,2})?${MCP_SERVER_NAME}(?:_{1,2}|[/:.])([a-z_]+)$`, "i");
  for (const c of candidates) {
    const m = c.trim().match(re);
    if (m && known.has(m[1]!.toLowerCase())) return m[1]!.toLowerCase();
  }
  return null;
}

/** Tool arguments without the CLI's own bookkeeping fields. */
function cleanInput(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const { toolSummary: _summary, ...rest } = input as Json;
  return rest;
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content
    .map((c: Json) => {
      const inner = (c.content ?? c) as Json;
      if (typeof inner.text === "string") return inner.text;
      if (c.type === "diff") return `${String(c.path ?? "")}\n${String(c.newText ?? "")}`;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export const CW_TOOLS = new Set(["list", "read", "search", "grep", "write", "edit", "mkdir", "move", "remove", "info", "history", "share", "query", "execute", "notify", "reminders", "cancel_reminder"]);

export async function runGeminiTurn(input: TurnInput): Promise<TurnResult> {
  const cwd = chatWorkDir(input.chatId);
  let sessionId: string | null = null;
  const emit = input.emit;
  const toolNames = new Map<string, string>(); // toolCallId -> display name
  const foreign = new Set<string>(); // native tool calls we refused

  const onUpdate = (u: Json) => {
    const kind = u.sessionUpdate;
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const c = u.content as Json | undefined;
      if (c?.type === "text" && typeof c.text === "string") emit({ type: kind === "agent_message_chunk" ? "text" : "thinking", delta: c.text });
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      const id = String(u.toolCallId);
      if (!toolNames.has(id)) {
        const name = ourToolName(u, CW_TOOLS) ?? String(u.title ?? u.kind ?? "tool");
        toolNames.set(id, name);
        emit({ type: "tool_start", id, name, input: cleanInput(u.rawInput) });
      }
      const status = u.status;
      if (status === "completed" || status === "failed") {
        const out = contentText(u.content) || (u.rawOutput !== undefined ? (typeof u.rawOutput === "string" ? u.rawOutput : JSON.stringify(u.rawOutput)) : "");
        emit({ type: "tool_end", id, output: foreign.has(id) ? "Refused: only context-world tools may run in this chat." : out, isError: status === "failed" || foreign.has(id) });
      }
    }
  };

  let conn: AcpConnection;
  let child: ReturnType<typeof launch>;
  try {
    ({ child, conn } = connect(cwd, {
      notify: (method, params) => {
        if (method === "session/update" && (!sessionId || params.sessionId === sessionId)) onUpdate((params.update ?? {}) as Json);
      },
      request: async (method, params) => {
        if (method === "session/request_permission") {
          const tc = (params.toolCall ?? {}) as Json;
          const opts = (params.options ?? []) as { optionId: string; kind: string }[];
          const allow = opts.find((o) => o.kind === "allow_once");
          if (ourToolName(tc, CW_TOOLS) && allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
          if (tc.toolCallId) foreign.add(String(tc.toolCallId));
          const reject = opts.find((o) => o.kind === "reject_once") ?? opts.find((o) => o.kind.startsWith("reject"));
          return reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } };
        }
        throw new AcpError(`${method} is not supported by this client`, -32601);
      },
    }));
  } catch (e) {
    return { status: "error", error: (e as Error).message, nativeSessionId: input.nativeSessionId };
  }

  const onAbort = () => {
    if (sessionId) conn.notify("session/cancel", { sessionId });
    setTimeout(() => terminate(child), 4000);
  };
  input.signal.addEventListener("abort", onAbort, { once: true });

  const mcpServers = [{ type: "http", name: MCP_SERVER_NAME, url: input.mcp.url, headers: [{ name: "Authorization", value: `Bearer ${input.mcp.token}` }] }];
  const meta = { antigravity: { systemPrompt: { append: input.systemPrompt }, eagerMcpServers: [MCP_SERVER_NAME] } };
  let prefix = "";
  try {
    await initialize(conn);
    let configOptions: unknown;
    if (input.nativeSessionId) {
      try {
        const r = await conn.request("session/resume", { sessionId: input.nativeSessionId, cwd, mcpServers, _meta: meta }, 60_000);
        sessionId = input.nativeSessionId;
        configOptions = r.configOptions;
      } catch {
        prefix = "_(Gemini could not continue the earlier session, so this answer starts without the earlier messages.)_\n\n";
      }
    }
    if (!sessionId) {
      const r = await conn.request("session/new", { cwd, mcpServers, _meta: meta }, 60_000);
      sessionId = String(r.sessionId);
      configOptions = r.configOptions;
    }
    const modelOpt = option(configOptions, "model");
    if (modelOpt && input.model && modelOpt.currentValue !== input.model) {
      const r = await conn.request("session/set_config_option", { sessionId, configId: modelOpt.id, value: input.model }, 30_000);
      configOptions = r.configOptions ?? configOptions;
    }
    const effortOpt = option(configOptions, "thought_level");
    if (effortOpt && input.effort && effortOpt.options?.some((o) => o.value === input.effort) && effortOpt.currentValue !== input.effort) {
      await conn.request("session/set_config_option", { sessionId, configId: effortOpt.id, value: input.effort }, 30_000);
    }
    if (input.signal.aborted) return { status: "stopped", nativeSessionId: sessionId };
    if (prefix) emit({ type: "text", delta: prefix });
    const res = await conn.request("session/prompt", { sessionId, prompt: [{ type: "text", text: input.prompt }] }, 0);
    const stop = String(res.stopReason ?? "end_turn");
    await conn.request("session/close", { sessionId }, 10_000).catch(() => {});
    if (input.signal.aborted || stop === "cancelled") return { status: "stopped", nativeSessionId: sessionId };
    if (stop === "refusal") return { status: "error", error: "The model refused to answer.", nativeSessionId: sessionId };
    return { status: "done", nativeSessionId: sessionId };
  } catch (e) {
    if (input.signal.aborted) return { status: "stopped", nativeSessionId: sessionId ?? input.nativeSessionId };
    return { status: "error", error: (e as Error).message, nativeSessionId: sessionId ?? input.nativeSessionId };
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    terminate(child);
  }
}
