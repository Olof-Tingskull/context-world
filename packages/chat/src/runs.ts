// Running turns: one per chat at a time. Events are buffered for the whole turn so a page that (re)connects
// mid-turn replays them from the start; the finished assistant message is stored when the turn ends.
import { buildInstructions } from "@cw/mcp";
import { getUserById } from "@cw/auth";
import { FsError } from "@cw/fs";
import { openBridge } from "./bridge";
import { CLAUDE_EFFORTS, CLAUDE_MODELS, runClaudeTurn, type TurnInput, type TurnResult } from "./claude";
import { applyEvent, type ChatEvent, type Part, type Provider, transcriptText } from "./events";
import { runGeminiTurn } from "./gemini";
import { addMessage, getChat, listMessages, updateChat, finishMessage, type Chat } from "./store";

export type SeqEvent = ChatEvent & { seq: number };

interface Run {
  chatId: string;
  userId: string;
  messageId: string;
  events: SeqEvent[];
  parts: Part[];
  listeners: Set<(ev: SeqEvent) => void>;
  controller: AbortController;
  done: boolean;
}

const runs = new Map<string, Run>();
const MAX_RUNS_PER_USER = 3;

/** Test seam: replaces the CLI runners. */
export const runners: Record<Provider, (input: TurnInput) => Promise<TurnResult>> = { claude: runClaudeTurn, gemini: runGeminiTurn };

export function isRunning(chatId: string): boolean {
  const r = runs.get(chatId);
  return !!r && !r.done;
}

function emit(run: Run, ev: ChatEvent): void {
  const s = { ...ev, seq: run.events.length + 1 } as SeqEvent;
  run.events.push(s);
  run.parts = applyEvent(run.parts, ev);
  for (const l of run.listeners) l(s);
}

function chatSystemPrompt(handle: string, provider: Provider, instructions: string): string {
  return `You are the assistant in context-world's web chat, talking with @${handle}.

Your only tools are context-world's own (list, read, search, grep, write, edit, mkdir, move, remove, info, history, share, query, execute, notify, reminders, cancel_reminder, from the "cw" MCP server). They work on the shared file tree as @${handle}. Use them whenever the request involves the user's files, pages or apps; otherwise just answer. Do not try to use a shell, a local file system, a browser or any other tool: they are not available here.

Answer in the user's language, in Markdown. Keep answers focused. When you change files, say briefly what you changed and give the paths. Link to files and folders with their absolute tree path, in angle brackets: [notes](</${handle}/my notes.md>). Do so for every file or folder you mention, also when you name several in the same folder; never write a path or file name as code instead.

Write all mathematics as LaTeX, also single symbols and indices in running text: $q_j(x) = -\\Delta f_j(x) / \\Delta g_j(x)$ inline, and $$ on lines of their own around longer formulas. Never write it as plain text (q_j(x)) or code. Write a dollar sign that is not mathematics as \\$.

Files the user attaches are listed by path at the end of the message; read them with read. Images are shown to you as they are. The text of a PDF is extracted in the background right after the upload: if it is not ready, call read again a few times before giving up.${provider === "gemini" ? `\n\n${instructions}` : ""}`;
}

export interface StartInput {
  text: string;
  provider?: Provider;
  model?: string;
  effort?: string | null;
  /** The page the user has open beside the chat (a tree path). The model is told; the stored message is not changed. */
  page?: string;
}

/** Stores the user message and starts the assistant's turn. Returns at once; follow the turn with subscribe(). */
export async function startTurn(userId: string, chatId: string, input: StartInput): Promise<{ messageId: string; chat: Chat }> {
  const text = input.text?.trim();
  if (!text) throw new FsError("INVALID", "Write a message first.");
  if (text.length > 100_000) throw new FsError("INVALID", "The message is too long (max 100 000 characters).");
  let chat = await getChat(userId, chatId);
  if (isRunning(chatId)) throw new FsError("CONFLICT", "This chat is already answering. Stop it or wait for it to finish.");
  if ([...runs.values()].filter((r) => r.userId === userId && !r.done).length >= MAX_RUNS_PER_USER) {
    throw new FsError("CONFLICT", `You already have ${MAX_RUNS_PER_USER} chats answering. Wait for one to finish.`);
  }
  const history = await listMessages(chatId);
  const patch: Partial<Chat> = {};
  if (input.provider && input.provider !== chat.provider) {
    if (history.length) throw new FsError("INVALID", "A chat keeps its provider once it has messages. Start a new chat to use another provider.");
    patch.provider = input.provider;
  }
  if (input.model && input.model !== chat.model) patch.model = input.model;
  if (input.effort !== undefined && input.effort !== chat.effort) patch.effort = input.effort;
  if (!history.length) patch.title = text.replace(/\s+/g, " ").slice(0, 60) + (text.length > 60 ? "…" : "");
  if (Object.keys(patch).length) chat = await updateChat(userId, chatId, patch);
  validateModel(chat);

  const user = await getUserById(userId);
  if (!user?.handle) throw new FsError("FORBIDDEN", "Choose a handle first.");
  await addMessage(chatId, { role: "user", parts: [{ type: "text", text }] });
  const assistant = await addMessage(chatId, { role: "assistant", parts: [], status: "running", provider: chat.provider, model: chat.model, effort: chat.effort });
  const run: Run = { chatId, userId, messageId: assistant.id, events: [], parts: [], listeners: new Set(), controller: new AbortController(), done: false };
  runs.set(chatId, run);
  emit(run, { type: "run_start", messageId: assistant.id, provider: chat.provider as Provider, model: chat.model, effort: chat.effort });

  void (async () => {
    let result: TurnResult;
    const bridge = await openBridge(userId, chatId);
    try {
      const provider = chat.provider as Provider;
      const instructions = provider === "gemini" ? await buildInstructions(user) : "";
      result = await runners[provider]({
        chatId,
        prompt: input.page ? `<app-context>\nThe page ${input.page} is open beside this chat. "This page", "the dashboard" or "here" most likely means it.\n</app-context>\n\n${text}` : text,
        model: chat.model,
        effort: chat.effort,
        nativeSessionId: chat.nativeSessionId,
        transcript: history.length ? transcriptText(history) : null,
        systemPrompt: chatSystemPrompt(user.handle!, provider, instructions),
        mcp: { url: bridge.url, token: bridge.token },
        emit: (ev) => emit(run, ev),
        signal: run.controller.signal,
      });
    } catch (e) {
      result = { status: run.controller.signal.aborted ? "stopped" : "error", error: (e as Error).message, nativeSessionId: chat.nativeSessionId };
    } finally {
      bridge.revoke();
    }
    if (result.status === "done" && !run.parts.some((p) => p.type === "text" || p.type === "tool")) {
      result = { ...result, status: "error", error: result.error ?? "The model finished without an answer." };
    }
    try {
      if (result.nativeSessionId && result.nativeSessionId !== chat.nativeSessionId) await updateChat(userId, chatId, { nativeSessionId: result.nativeSessionId });
      run.parts = applyEvent(run.parts, { type: "run_end", status: result.status });
      await finishMessage(run.messageId, run.parts, result.status, result.error);
    } catch (e) {
      console.error("[chat] could not store the finished turn", e);
    }
    run.done = true;
    emit(run, { type: "run_end", status: result.status, error: result.error });
    runs.delete(chatId);
  })();
  return { messageId: assistant.id, chat };
}

export function stopTurn(userId: string, chatId: string): boolean {
  const run = runs.get(chatId);
  if (!run || run.userId !== userId || run.done) return false;
  run.controller.abort();
  return true;
}

/** Live events of the chat's running turn after `afterSeq` (buffered ones first). Returns null when nothing is running. */
export function subscribe(userId: string, chatId: string, afterSeq: number, fn: (ev: SeqEvent) => void): (() => void) | null {
  const run = runs.get(chatId);
  if (!run || run.userId !== userId) return null;
  for (const ev of run.events) if (ev.seq > afterSeq) fn(ev);
  if (run.done) return () => {};
  run.listeners.add(fn);
  return () => run.listeners.delete(fn);
}

function validateModel(chat: Chat): void {
  if (chat.provider === "claude") {
    if (!CLAUDE_MODELS.some((m) => m.id === chat.model)) throw new FsError("INVALID", `Unknown Claude model "${chat.model}". Use one of: ${CLAUDE_MODELS.map((m) => m.id).join(", ")}.`);
    if (chat.effort && !CLAUDE_EFFORTS.includes(chat.effort)) throw new FsError("INVALID", `Unknown effort "${chat.effort}". Use one of: ${CLAUDE_EFFORTS.join(", ")}.`);
  } else if (chat.provider === "gemini") {
    if (!/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(chat.model)) throw new FsError("INVALID", `Invalid model id "${chat.model}".`);
    if (chat.effort && !/^[a-z0-9_-]{1,20}$/i.test(chat.effort)) throw new FsError("INVALID", `Invalid effort "${chat.effort}".`);
  } else throw new FsError("INVALID", `Unknown provider "${chat.provider}". Use claude or gemini.`);
}
