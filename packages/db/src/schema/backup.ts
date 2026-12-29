import { boolean, index, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

/** Results of deploy/backup/backup.sh, which writes here itself. The worker warns when there has been no success for a while. */
export const backupRuns = pgTable(
  "backup_runs",
  {
    id: serial("id").primaryKey(),
    /** "run" (a backup) or "verify" (the restore test). */
    kind: text("kind").notNull(),
    ok: boolean("ok").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("backup_runs_idx").on(t.kind, t.createdAt)],
);
