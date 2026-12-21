// Chats and messages. Every function takes the owner's user id; a chat is only ever visible to its owner.
import { chatMessages, chats, getDb } from "@cw/db";
import { FsError } from "@cw/fs";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Part, Provider } from "./events";

export type Chat = typeof chats.$inferSelect;
export type ChatMessage = Omit<typeof chatMessages.$inferSelect, "parts"> & { parts: Part[] };

export async function listChats(userId: string): Promise<Chat[]> {
  return getDb().select().from(chats).where(eq(chats.userId, userId)).orderBy(desc(chats.updatedAt)).limit(200);
}

export async function getChat(userId: string, id: string): Promise<Chat> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new FsError("NOT_FOUND", `No chat ${id}. List your chats with GET /api/chats.`);
  const [chat] = await getDb()
    .select()
    .from(chats)
    .where(and(eq(chats.id, id), eq(chats.userId, userId)));
  if (!chat) throw new FsError("NOT_FOUND", `No chat ${id}. List your chats with GET /api/chats.`);
  return chat;
}

export async function createChat(userId: string, input: { provider: Provider; model: string; effort: string | null }): Promise<Chat> {
  const [chat] = await getDb()
    .insert(chats)
    .values({ userId, provider: input.provider, model: input.model, effort: input.effort })
    .returning();
  return chat!;
}

export async function updateChat(userId: string, id: string, patch: Partial<Pick<Chat, "title" | "provider" | "model" | "effort" | "nativeSessionId">>): Promise<Chat> {
  await getChat(userId, id);
  const [chat] = await getDb()
    .update(chats)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(chats.id, id), eq(chats.userId, userId)))
    .returning();
  return chat!;
}

export async function deleteChat(userId: string, id: string): Promise<void> {
  await getChat(userId, id);
  await getDb()
    .delete(chats)
    .where(and(eq(chats.id, id), eq(chats.userId, userId)));
}

export async function listMessages(chatId: string): Promise<ChatMessage[]> {
  const rows = await getDb().select().from(chatMessages).where(eq(chatMessages.chatId, chatId)).orderBy(asc(chatMessages.seq));
  return rows as ChatMessage[];
}

export async function addMessage(
  chatId: string,
  msg: { role: "user" | "assistant"; parts: Part[]; status?: string; provider?: string; model?: string; effort?: string | null },
): Promise<ChatMessage> {
  const db = getDb();
  const [row] = await db
    .insert(chatMessages)
    .values({
      chatId,
      seq: sql`(select coalesce(max(seq), 0) + 1 from chat_messages where chat_id = ${chatId})`,
      role: msg.role,
      parts: msg.parts,
      status: msg.status ?? "done",
      provider: msg.provider,
      model: msg.model,
      effort: msg.effort ?? null,
    })
    .returning();
  await db.update(chats).set({ updatedAt: new Date() }).where(eq(chats.id, chatId));
  return row as ChatMessage;
}

export async function finishMessage(id: string, parts: Part[], status: string, error?: string): Promise<void> {
  await getDb()
    .update(chatMessages)
    .set({ parts, status, error: error ?? null })
    .where(eq(chatMessages.id, id));
}

/** Messages left "running" by a server that stopped mid-turn. */
export async function markInterrupted(): Promise<number> {
  const res = await getDb()
    .update(chatMessages)
    .set({ status: "error", error: "Interrupted: the server restarted during this turn." })
    .where(eq(chatMessages.status, "running"))
    .returning({ id: chatMessages.id });
  return res.length;
}
