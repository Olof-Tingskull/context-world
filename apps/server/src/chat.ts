// AI chat routes (logic in @cw/chat). A turn runs in the background; GET /chats/:id/events follows it as Server-Sent Events.
import { catalog, createChat, deleteChat, getChat, isRunning, listChats, listMessages, startTurn, stopTurn, subscribe, updateChat, type SeqEvent } from "@cw/chat";
import { FsError } from "@cw/fs";
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { requireUser, type Vars } from "./context";
import { rateLimited, tooMany } from "./http";

const provider = z.enum(["claude", "gemini"]);
const createInput = z.object({ provider, model: z.string().min(1).max(100), effort: z.string().max(20).nullable().optional() });
const patchInput = z.object({ title: z.string().trim().min(1).max(200).optional(), model: z.string().min(1).max(100).optional(), effort: z.string().max(20).nullable().optional() });
/** `page`: the tree path of the page shown beside the chat. One line, since it is quoted in the prompt. */
const messageInput = z.object({ text: z.string().min(1).max(100_000), page: z.string().regex(/^\/[^\p{Cc}<>]{1,1000}$/u).optional(), provider: provider.optional(), model: z.string().min(1).max(100).optional(), effort: z.string().max(20).nullable().optional() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new FsError("INVALID", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

export function registerChatRoutes(api: Hono<Vars>): void {
  /** Providers, models and effort levels, and whether each CLI is installed on the server. */
  api.get("/chat/catalog", async (c) => {
    requireUser(c);
    return c.json({ providers: await catalog(c.req.query("refresh") === "1") });
  });

  api.get("/chats", async (c) => {
    const user = requireUser(c);
    const chats = await listChats(user.id);
    return c.json({ chats: chats.map((ch) => ({ ...ch, running: isRunning(ch.id) })) });
  });

  api.post("/chats", async (c) => {
    const user = requireUser(c);
    const input = parse(createInput, await c.req.json());
    return c.json({ chat: await createChat(user.id, { provider: input.provider, model: input.model, effort: input.effort ?? null }) });
  });

  api.get("/chats/:id", async (c) => {
    const user = requireUser(c);
    const chat = await getChat(user.id, c.req.param("id"));
    return c.json({ chat: { ...chat, running: isRunning(chat.id) }, messages: await listMessages(chat.id) });
  });

  api.patch("/chats/:id", async (c) => {
    const user = requireUser(c);
    const input = parse(patchInput, await c.req.json());
    return c.json({ chat: await updateChat(user.id, c.req.param("id"), input) });
  });

  api.delete("/chats/:id", async (c) => {
    const user = requireUser(c);
    const id = c.req.param("id");
    stopTurn(user.id, id);
    await deleteChat(user.id, id);
    return c.json({ ok: true });
  });

  /** Sends a message and starts the assistant's turn. */
  api.post("/chats/:id/messages", async (c) => {
    const user = requireUser(c);
    if (rateLimited(`chat:${user.id}`, 30)) return tooMany(c, "chat messages");
    const input = parse(messageInput, await c.req.json());
    const { messageId, chat } = await startTurn(user.id, c.req.param("id"), input);
    return c.json({ messageId, chat: { ...chat, running: true } });
  });

  api.post("/chats/:id/stop", async (c) => {
    const user = requireUser(c);
    await getChat(user.id, c.req.param("id"));
    return c.json({ stopped: stopTurn(user.id, c.req.param("id")) });
  });

  /** The running turn as Server-Sent Events, replayed from the start (or after Last-Event-ID). Ends with run_end. */
  api.get("/chats/:id/events", async (c) => {
    const user = requireUser(c);
    const chat = await getChat(user.id, c.req.param("id"));
    const after = Number(c.req.header("last-event-id") ?? c.req.query("after") ?? 0) || 0;
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      const queue: SeqEvent[] = [];
      let wake: (() => void) | null = null;
      const unsubscribe = subscribe(user.id, chat.id, after, (ev) => {
        queue.push(ev);
        wake?.();
      });
      if (!unsubscribe) {
        await stream.writeSSE({ event: "idle", data: "{}" });
        return;
      }
      let ended = false;
      stream.onAbort(() => {
        ended = true;
        wake?.();
      });
      const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "{}" }).catch(() => {}), 15_000);
      try {
        while (!ended) {
          while (queue.length) {
            const ev = queue.shift()!;
            await stream.writeSSE({ id: String(ev.seq), data: JSON.stringify(ev) });
            if (ev.type === "run_end") ended = true;
          }
          if (!ended) await new Promise<void>((r) => (wake = r));
          wake = null;
        }
      } finally {
        clearInterval(ping);
        unsubscribe();
      }
    });
  });
}
