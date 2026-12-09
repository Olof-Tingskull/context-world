// Owned by @cw/ai. Only that package reads or writes these tables directly.
import { doublePrecision, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Every model call, so spend is visible. */
export const modelCalls = pgTable(
  "model_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    ref: text("ref"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("model_calls_created_idx").on(t.createdAt)],
);

/** Vision results cached by content hash, so identical inputs are never processed twice. */
export const visionCache = pgTable(
  "vision_cache",
  {
    contentHash: text("content_hash").notNull(),
    kind: text("kind").notNull(),
    model: text("model").notNull(),
    result: text("result").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.contentHash, t.kind] })],
);
