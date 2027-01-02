// Claude through the installed Claude Code CLI (`claude -p`, stream-json), on the user's own sign-in.
// Built-in tools, hooks, settings files, CLAUDE.md, slash commands and every MCP server except ours are turned off;
// the only tools are context-world's, reached through the loopback bridge.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { chatWorkDir, claudeBinary, launch, onLines, terminate } from "./cli";
import { MCP_SERVER_NAME } from "./bridge";
import type { ChatEvent, RunStatus } from "./events";

export const CLAUDE_MODELS = [
  { id: "opus", name: "Opus" },
  { id: "sonnet", name: "Sonnet" },
  { id: "haiku", name: "Haiku" },
  { id: "fable", name: "Fable" },
];
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export interface TurnInput {
  chatId: string;
  prompt: string;
  model: string;
  effort: string | null;
  /** The CLI session to continue, or null for the first turn. */
  nativeSessionId: string | null;
  /** Earlier messages as text, used only when the native session cannot be continued. */
  transcript: string | null;
  systemPrompt: string;
  mcp: { url: string; token: string };
  emit: (ev: ChatEvent) => void;
  signal: AbortSignal;
}

export interface TurnResult {
  status: RunStatus;
  error?: string;
  nativeSessionId: string | null;
}

const TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

/** Strips the MCP prefix the CLI puts on tool names. */
export const toolName = (name: string) => (name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name);

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : (c as { type?: unknown } | null)?.type === "image" ? "(the image)" : "")).join("\n");
  return content === undefined ? "" : JSON.stringify(content);
}

export function claudeArgs(input: { model: string; effort: string | null; systemPromptFile: string; mcpConfig: string; sessionId: string; resume: boolean }): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model",
    input.model,
    ...(input.effort ? ["--effort", input.effort] : []),
    "--system-prompt-file",
    input.systemPromptFile,
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    input.mcpConfig,
    "--allowedTools",
    `mcp__${MCP_SERVER_NAME}`,
    "--setting-sources",
    "",
    "--settings",
    JSON.stringify({ disableAllHooks: true, outputStyle: "default", alwaysThinkingEnabled: true, showThinkingSummaries: true, env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }),
    "--disable-slash-commands",
    "--permission-prompts",
    "none",
    ...(input.resume ? ["--resume", input.sessionId] : ["--session-id", input.sessionId]),
  ];
}

/** Maps one stream-json line to chat events. Keeps per-turn state in `st`. */
export function claudeLineEvents(line: unknown, st: { sessionId?: string; result?: { isError: boolean; text: string }; sawOutput: boolean }): ChatEvent[] {
  const m = line as Record<string, unknown>;
  const out: ChatEvent[] = [];
  if (typeof m.session_id === "string") st.sessionId = m.session_id;
  // Subagent output (parent_tool_use_id set) never happens without the Agent tool; ignore it anyway.
  if (m.parent_tool_use_id) return out;
  if (m.type === "stream_event") {
    const e = m.event as Record<string, unknown>;
    if (e?.type === "content_block_start") {
      const b = e.content_block as Record<string, unknown>;
      if (b?.type === "tool_use") out.push({ type: "tool_start", id: String(b.id), name: toolName(String(b.name)) });
    } else if (e?.type === "content_block_delta") {
      const d = e.delta as Record<string, unknown>;
      if (d?.type === "text_delta") out.push({ type: "text", delta: String(d.text ?? "") });
      else if (d?.type === "thinking_delta") out.push({ type: "thinking", delta: String(d.thinking ?? "") });
    }
  } else if (m.type === "assistant") {
    const content = ((m.message as Record<string, unknown>)?.content ?? []) as Record<string, unknown>[];
    for (const b of content) if (b.type === "tool_use") out.push({ type: "tool_start", id: String(b.id), name: toolName(String(b.name)), input: b.input });
  } else if (m.type === "user") {
    const content = ((m.message as Record<string, unknown>)?.content ?? []) as Record<string, unknown>[];
    if (Array.isArray(content)) {
      for (const b of content) if (b.type === "tool_result") out.push({ type: "tool_end", id: String(b.tool_use_id), output: toolResultText(b.content), isError: !!b.is_error });
    }
  } else if (m.type === "result") {
    const errors = Array.isArray(m.errors) ? (m.errors as unknown[]).map(String).join("\n") : "";
    st.result = { isError: !!m.is_error || (typeof m.subtype === "string" && m.subtype !== "success"), text: String(m.result ?? errors ?? "") };
  }
  if (out.some((e) => e.type === "text" || e.type === "thinking" || e.type === "tool_start")) st.sawOutput = true;
  return out;
}

async function attempt(input: TurnInput, sessionId: string, resume: boolean, prompt: string): Promise<TurnResult & { noSession?: boolean }> {
  const bin = claudeBinary();
  if (!bin) return { status: "error", error: "Claude Code (`claude`) was not found. Install it and sign in, or set CHAT_CLAUDE_BIN.", nativeSessionId: input.nativeSessionId };
  const dir = chatWorkDir(input.chatId);
  const systemPromptFile = path.join(dir, "system-prompt.md");
  writeFileSync(systemPromptFile, input.systemPrompt, { mode: 0o600 });
  const mcpConfig = JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { type: "http", url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } } } });
  const child = launch(bin, claudeArgs({ model: input.model, effort: input.effort, systemPromptFile, mcpConfig, sessionId, resume }), dir, { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" });
  const st: { sessionId?: string; result?: { isError: boolean; text: string }; sawOutput: boolean } = { sawOutput: false };
  let stderr = "";
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (d: string) => (stderr = (stderr + d).slice(-4000)));
  onLines(child.stdout!, (line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    for (const ev of claudeLineEvents(parsed, st)) input.emit(ev);
  });
  const onAbort = () => terminate(child);
  input.signal.addEventListener("abort", onAbort, { once: true });
  child.stdin!.end(prompt);
  const code = await new Promise<number | null>((resolve) => {
    child.on("exit", (c) => resolve(c));
    child.on("error", () => resolve(-1));
  });
  input.signal.removeEventListener("abort", onAbort);
  const nativeSessionId = st.sessionId ?? sessionId;
  if (input.signal.aborted) return { status: "stopped", nativeSessionId };
  if (st.result && !st.result.isError) return { status: "done", nativeSessionId };
  const detail = (st.result?.text || stderr.trim() || `claude exited with code ${code}`).slice(0, 2000);
  const noSession = resume && !st.sawOutput && /no conversation found|session.*not found/i.test(detail + stderr);
  return { status: "error", error: detail, nativeSessionId, noSession };
}

export async function runClaudeTurn(input: TurnInput): Promise<TurnResult> {
  if (input.nativeSessionId) {
    const r = await attempt(input, input.nativeSessionId, true, input.prompt);
    if (!r.noSession) return r;
  }
  // First turn, or the CLI no longer has the session (cleaned up): start a new one with the earlier messages as context.
  const prompt = input.transcript ? `Earlier in this conversation:\n\n${input.transcript}\n\n---\n\n${input.prompt}` : input.prompt;
  return attempt(input, randomUUID(), false, prompt);
}
