// Owned by @cw/chat. Only that package reads or writes these tables directly.
import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";

/** A chat with an AI model that runs on the user's own CLI subscription (Claude Code or Antigravity). */
export const chats = pgTable(
  "chats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New chat"),
    /** "claude" or "gemini". Fixed once the chat has messages. */
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    effort: text("effort"),
    /** The CLI's own session id, used to continue the conversation natively. */
    nativeSessionId: text("native_session_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chats_user_idx").on(t.userId, t.updatedAt)],
);

/** One user or assistant turn. Assistant parts are text, thinking and tool calls in order. */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role").notNull(),
    parts: jsonb("parts").notNull().default([]),
    /** running, done, stopped or error. */
    status: text("status").notNull().default("done"),
    error: text("error"),
    provider: text("provider"),
    model: text("model"),
    effort: text("effort"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chat_messages_chat_idx").on(t.chatId, t.seq)],
);
