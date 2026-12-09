// Guestbook: everyone who can use the app signs one shared list (ctx.shared.db = <app>/data/db.sqlite).
// Every exported function can be called from the frontend with sys.call(name, args).

interface Db {
  run(sql: string, params?: unknown[] | Record<string, unknown>): Promise<{ changes: number; lastInsertRowid: number }>;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[] | Record<string, unknown>): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[] | Record<string, unknown>): Promise<T | null>;
}
interface Ctx {
  me: { handle: string; name: string; db: Db } | null;
  shared: { db: Db };
  app: { name: string; slug: string; owner: string; version: number };
}

interface Entry {
  id: number;
  handle: string;
  name: string;
  message: string;
  createdAt: string;
}

const SCHEMA = `create table if not exists entries (
  id integer primary key,
  handle text not null,
  name text not null,
  message text not null,
  created_at text not null default (datetime('now'))
)`;

/** Newest entries first. */
export async function entries(_args: unknown, ctx: Ctx): Promise<Entry[]> {
  await ctx.shared.db.run(SCHEMA);
  return ctx.shared.db.all<Entry>("select id, handle, name, message, created_at as createdAt from entries order by id desc limit 100");
}

/** Adds an entry and returns the updated list. Visitors through a public link sign as "visitor". */
export async function sign(args: { message?: string }, ctx: Ctx): Promise<Entry[]> {
  const message = String(args.message ?? "").trim();
  if (!message) throw new Error("Write a message first.");
  if (message.length > 500) throw new Error("Keep it under 500 characters.");
  await ctx.shared.db.run(SCHEMA);
  const who = ctx.me ?? { handle: "visitor", name: "A visitor" };
  await ctx.shared.db.run("insert into entries (handle, name, message) values (?, ?, ?)", [who.handle, who.name, message]);
  return entries({}, ctx);
}

/** Removes your own entry. */
export async function remove(args: { id?: number }, ctx: Ctx): Promise<Entry[]> {
  if (!ctx.me) throw new Error("Log in to remove entries.");
  await ctx.shared.db.run(SCHEMA);
  const res = await ctx.shared.db.run("delete from entries where id = ? and handle = ?", [Number(args.id), ctx.me.handle]);
  if (res.changes === 0) throw new Error("You can only remove your own entries.");
  return entries({}, ctx);
}
