// Notes: personal data. ctx.me.db is /<you>/appdata/<owner>--notes/db.sqlite, a database only you can read.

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

interface Note {
  id: number;
  text: string;
  done: number;
  updatedAt: string;
}

const SCHEMA = `create table if not exists notes (
  id integer primary key,
  text text not null,
  done integer not null default 0,
  updated_at text not null default (datetime('now'))
)`;

async function myDb(ctx: Ctx): Promise<Db> {
  if (!ctx.me) throw new Error("Log in to keep notes.");
  await ctx.me.db.run(SCHEMA);
  return ctx.me.db;
}

export async function list(_args: unknown, ctx: Ctx): Promise<Note[]> {
  const db = await myDb(ctx);
  return db.all<Note>("select id, text, done, updated_at as updatedAt from notes order by done, id desc");
}

export async function add(args: { text?: string }, ctx: Ctx): Promise<Note[]> {
  const text = String(args.text ?? "").trim();
  if (!text) throw new Error("A note needs some text.");
  const db = await myDb(ctx);
  await db.run("insert into notes (text) values (?)", [text.slice(0, 2000)]);
  return list({}, ctx);
}

export async function toggle(args: { id?: number }, ctx: Ctx): Promise<Note[]> {
  const db = await myDb(ctx);
  await db.run("update notes set done = 1 - done, updated_at = datetime('now') where id = ?", [Number(args.id)]);
  return list({}, ctx);
}

export async function remove(args: { id?: number }, ctx: Ctx): Promise<Note[]> {
  const db = await myDb(ctx);
  await db.run("delete from notes where id = ?", [Number(args.id)]);
  return list({}, ctx);
}
