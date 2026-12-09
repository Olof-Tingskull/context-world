// Owned by @cw/apps. Only that package reads or writes these tables directly.
import { boolean, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { nodes } from "./fs";

/** Audit log of every app server function call. */
export const appCalls = pgTable(
  "app_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appNodeId: uuid("app_node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    callerId: text("caller_id").references(() => users.id, { onDelete: "set null" }),
    fn: text("fn").notNull(),
    ok: boolean("ok").notNull(),
    ms: integer("ms").notNull(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("app_calls_app_idx").on(t.appNodeId, t.createdAt)],
);

/** Consent: a user agreed that an app may store data in their appdata folder. */
export const appGrants = pgTable(
  "app_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appNodeId: uuid("app_node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("app_grants_uq").on(t.appNodeId, t.userId)],
);
