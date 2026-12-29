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
    /** Name of the service key that made the call, when no user did. */
    keyName: text("key_name"),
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

/**
 * Service keys: let a program outside context-world (a bank collector, a phone shortcut) call the functions an app
 * lists under "api" in app.json, and send it files. A key belongs to one app and never acts as a user.
 */
export const appKeys = pgTable(
  "app_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appNodeId: uuid("app_node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    /** The app sees this as ctx.service.name. */
    name: text("name").notNull(),
    /** SHA-256 of the key; the key itself is shown once and never stored. */
    keyHash: text("key_hash").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    /** The key is silent when it has had no successful call for this long. Null: not watched. */
    expectEveryHours: integer("expect_every_hours"),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** Set once when the key goes silent, cleared by the next successful call. */
    silentSince: timestamp("silent_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("app_keys_name_uq").on(t.appNodeId, t.name), unique("app_keys_hash_uq").on(t.keyHash)],
);
