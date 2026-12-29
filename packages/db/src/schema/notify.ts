// Owned by @cw/notify. Only that package reads or writes these tables directly.
import { index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";

/** A browser or installed web app that agreed to receive push notifications. */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("push_devices_endpoint_uq").on(t.endpoint), index("push_devices_user_idx").on(t.userId)],
);

export type NotificationStatus = "scheduled" | "sent" | "failed" | "cancelled";

/** A notification to a user, sent now or at a set time (a reminder). */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** Tree path opened when the notification is tapped. */
    path: text("path"),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status").$type<NotificationStatus>().notNull().default("scheduled"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.status, t.dueAt)],
);
