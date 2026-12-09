// The job queue: a Postgres table consumed with FOR UPDATE SKIP LOCKED. Owns the `jobs` table.
import { type Db, getDb, jobs } from "@cw/db";
import { and, eq, sql } from "drizzle-orm";

export type Job = typeof jobs.$inferSelect;

export interface EnqueueOptions {
  /** Dedupe key: while a job with this key is pending, enqueue updates it instead of adding another. */
  key?: string;
  /** Run no earlier than this many ms from now. With a key, a repeated enqueue pushes run_after out (debounce). */
  delayMs?: number;
  maxAttempts?: number;
}

export async function enqueue(kind: string, payload: Record<string, unknown>, opts: EnqueueOptions = {}, db: Db = getDb()): Promise<void> {
  // run_after is computed by the database clock, the same clock claim() compares with (app and DB clocks can differ).
  const runAfter = sql`now() + (${Math.max(0, Math.round(opts.delayMs ?? 0))} || ' milliseconds')::interval`;
  const maxAttempts = opts.maxAttempts ?? 3;
  if (opts.key) {
    await db.execute(sql`
      insert into jobs (kind, key, payload, run_after, max_attempts)
      values (${kind}, ${opts.key}, ${JSON.stringify(payload)}::jsonb, ${runAfter}, ${maxAttempts})
      on conflict (key) where status = 'pending'
      do update set payload = excluded.payload, run_after = greatest(jobs.run_after, excluded.run_after), updated_at = now()`);
  } else {
    await db.execute(sql`
      insert into jobs (kind, payload, run_after, max_attempts)
      values (${kind}, ${JSON.stringify(payload)}::jsonb, ${runAfter}, ${maxAttempts})`);
  }
}

/** Claims the next due job (optionally of given kinds). Returns undefined when none is due. */
export async function claim(kinds?: string[], db: Db = getDb()): Promise<Job | undefined> {
  const kindFilter = kinds?.length ? sql`and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})` : sql``;
  const res = await db.execute(sql`
    update jobs set status = 'running', attempts = attempts + 1, locked_at = now(), updated_at = now()
     where id = (
       select id from jobs
        where status = 'pending' and run_after <= now() ${kindFilter}
        order by run_after
        limit 1
        for update skip locked)
    returning *`);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return {
    id: row.id as string,
    kind: row.kind as string,
    key: (row.key as string) ?? null,
    payload: row.payload as Record<string, unknown>,
    status: row.status as Job["status"],
    attempts: row.attempts as number,
    maxAttempts: row.max_attempts as number,
    runAfter: new Date(row.run_after as string),
    lockedAt: row.locked_at ? new Date(row.locked_at as string) : null,
    error: (row.error as string) ?? null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

export async function complete(job: Job, db: Db = getDb()): Promise<void> {
  await db.update(jobs).set({ status: "done", error: null, updatedAt: new Date() }).where(eq(jobs.id, job.id));
}

/** Marks a failure: retried with exponential backoff until max attempts, then failed. */
export async function fail(job: Job, error: unknown, db: Db = getDb()): Promise<void> {
  const message = (error as Error)?.stack ?? String(error);
  if (job.attempts >= job.maxAttempts) {
    await db.update(jobs).set({ status: "failed", error: message.slice(0, 4000), updatedAt: new Date() }).where(eq(jobs.id, job.id));
    return;
  }
  const backoffMs = 2000 * 2 ** (job.attempts - 1);
  try {
    await db
      .update(jobs)
      .set({ status: "pending", error: message.slice(0, 4000), runAfter: sql`now() + (${backoffMs} || ' milliseconds')::interval`, updatedAt: new Date() })
      .where(eq(jobs.id, job.id));
  } catch {
    // Another pending job with the same key exists: this attempt is superseded.
    await db.update(jobs).set({ status: "failed", error: `superseded after: ${message.slice(0, 3900)}`, updatedAt: new Date() }).where(eq(jobs.id, job.id));
  }
}

/** Returns running jobs whose worker died (locked for too long) to the queue. */
export async function releaseStale(olderThanMs = 10 * 60_000, db: Db = getDb()): Promise<number> {
  const res = await db.execute(sql`
    update jobs set status = 'pending', updated_at = now()
     where status = 'running' and locked_at < now() - (${olderThanMs} || ' milliseconds')::interval
       and not exists (select 1 from jobs j2 where j2.key = jobs.key and j2.status = 'pending')`);
  return res.rowCount ?? 0;
}

export async function countPending(kind?: string, db: Db = getDb()): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(kind ? and(eq(jobs.status, "pending"), eq(jobs.kind, kind)) : eq(jobs.status, "pending"));
  return rows[0]?.n ?? 0;
}

export type Handler = (job: Job) => Promise<void>;

/** Runs one due job with the matching handler. Returns false when nothing was due. */
export async function runOnce(handlers: Record<string, Handler>, db: Db = getDb()): Promise<boolean> {
  const job = await claim(Object.keys(handlers), db);
  if (!job) return false;
  const handler = handlers[job.kind]!;
  try {
    await handler(job);
    await complete(job, db);
  } catch (err) {
    console.error(`[jobs] ${job.kind} ${job.id} failed (attempt ${job.attempts}/${job.maxAttempts}):`, (err as Error)?.message ?? err);
    await fail(job, err, db);
  }
  return true;
}

/** Drains all due jobs (used in tests). */
export async function drain(handlers: Record<string, Handler>, maxJobs = 100): Promise<number> {
  let n = 0;
  while (n < maxJobs && (await runOnce(handlers))) n++;
  return n;
}
