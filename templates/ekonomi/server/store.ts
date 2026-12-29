// The database: tables, and saving without duplicates.
import { CASUAL, CATEGORIES, GROCERIES, guessCategory, INCOME, isChain, merchantKey, storeKey, TRANSFER } from "./categories";
import { addDays, norm, type Position, type Trade } from "./parse";
import type { AccountKind, Db, Receipt, TxRow } from "./types";

const TABLES = [
  "create table if not exists accounts (id text primary key, name text not null, kind text not null default 'bank', number text, source text not null, created_at text not null default (datetime('now')))",
  "create table if not exists balances (account_id text not null references accounts(id), date text not null, amount integer not null, source text not null, import_id text, primary key (account_id, date))",
  // n numbers purchases of the same amount on the same day, so two equal coffees are two rows but a re-import adds none.
  "create table if not exists transactions (id integer primary key, account_id text not null references accounts(id), date text not null, amount integer not null, n integer not null, description text not null, merchant text not null, category text not null, category_by text not null, source text not null, import_id text, unique (account_id, date, amount, n))",
  "create index if not exists transactions_date on transactions (date)",
  "create table if not exists holdings (account text not null, date text not null, name text not null, isin text, quantity real, value integer, cost integer, import_id text, primary key (account, date, name))",
  "create table if not exists trades (id integer primary key, account text not null, date text not null, type text not null, name text not null, isin text, quantity real, price real, amount integer, fee integer, n integer not null, import_id text)",
  "create unique index if not exists trades_uq on trades (account, date, type, name, coalesce(quantity, 0), coalesce(amount, 0), n)",
  "create table if not exists receipts (id text primary key, store text not null, store_key text not null, date text not null, time text, total integer not null, transaction_id integer references transactions(id) on delete set null, import_id text)",
  "create table if not exists receipt_items (receipt_id text not null references receipts(id) on delete cascade, line integer not null, name text not null, quantity real, amount integer not null, category text not null, primary key (receipt_id, line))",
  // A loan with known terms needs no files: see loan.ts. Amounts are positive here.
  "create table if not exists loans (account_id text primary key references accounts(id), start_date text not null, start_amount integer not null, pay_day integer not null, from_account text references accounts(id))",
  "create table if not exists loan_terms (account_id text not null references accounts(id), from_date text not null, rate integer not null, amortization integer not null, primary key (account_id, from_date))",
  "create table if not exists rules (merchant text primary key, category text not null)",
  // Purchases the user calls unnecessary, whatever their category.
  "create table if not exists wasted (transaction_id integer primary key references transactions(id) on delete cascade)",
  // Subcategories the user has set: for a shop within a category, or for one purchase. An empty one means none. See subs.ts.
  "create table if not exists goods (name text primary key, path text not null)",
  "create table if not exists merchant_subs (merchant text not null, category text not null, sub text not null, primary key (merchant, category))",
  "create table if not exists transaction_subs (transaction_id integer primary key references transactions(id) on delete cascade, category text not null, sub text not null)",
  // What the user wants to spend per month in a group (BUDGETS in categories.ts). Without a row the average is used.
  "create table if not exists budgets (name text primary key, amount integer not null)",
  // status: done | review (waits for the user) | removed
  "create table if not exists imports (id text primary key, name text not null, source text not null, kind text not null, status text not null, summary text not null, draft text, created_at text not null)",
];

const VERSION = 6;

export async function open(db: Db): Promise<Db> {
  const known = await db.get<{ n: number }>("select count(*) as n from sqlite_master where name = ?", [`schema_v${VERSION}`]);
  if (known?.n) return db;
  for (const sql of TABLES) await db.run(sql);
  await db.run(`create table if not exists schema_v${VERSION} (created_at text)`);
  return db;
}

export async function saveAccount(db: Db, a: { id: string; name: string; kind?: AccountKind; number?: string | null; source: string }): Promise<void> {
  // A name or kind the user has changed stays as it is.
  await db.run("insert into accounts (id, name, kind, number, source) values (?, ?, ?, ?, ?) on conflict (id) do update set number = coalesce(accounts.number, excluded.number)", [a.id, a.name, a.kind ?? "bank", a.number ?? null, a.source]);
}

export async function saveBalances(db: Db, accountId: string, rows: { date: string; amount: number }[], source: string, importId: string | null): Promise<void> {
  // Real figures replace computed ones, which are worked out again afterwards.
  await db.run("delete from balances where account_id = ? and source = 'computed'", [accountId]);
  // A screenshot never replaces a balance from the bank itself.
  await db.run(
    `insert into balances (account_id, date, amount, source, import_id)
     select ?, value ->> 'date', value ->> 'amount', ?, ? from json_each(?) where true
     on conflict (account_id, date) do update set amount = excluded.amount, source = excluded.source, import_id = excluded.import_id
     where excluded.source <> 'screenshot' or balances.source = 'screenshot'`,
    [accountId, source, importId, JSON.stringify(rows)],
  );
}

/**
 * Saves the transactions that are not already there and returns how many were new. Rows are the same purchase when
 * account, day and amount agree; texts are matched first because sources word them differently.
 */
export async function saveTransactions(db: Db, accountId: string, rows: TxRow[], source: string, importId: string | null): Promise<number> {
  if (!rows.length) return 0;
  await db.run("delete from transactions where account_id = ? and source = 'computed'", [accountId]);
  const dates = rows.map((r) => r.date).sort();
  const existing = await db.all<{ date: string; amount: number; n: number; description: string }>("select date, amount, n, description from transactions where account_id = ? and date between ? and ? order by n", [
    accountId,
    dates[0],
    dates[dates.length - 1],
  ]);
  const group = <T extends { date: string; amount: number }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) {
      const k = `${x.date}|${x.amount}`;
      const g = m.get(k);
      if (g) g.push(x);
      else m.set(k, [x]);
    }
    return m;
  };
  const have = group(existing);
  const rules = new Map((await db.all<{ merchant: string; category: string }>("select merchant, category from rules")).map((r) => [r.merchant, r.category]));
  const fresh: Record<string, unknown>[] = [];
  for (const [key, incoming] of group(rows)) {
    const old = have.get(key) ?? [];
    const texts = old.map((o) => norm(o.description));
    const unmatched = incoming.filter((r) => {
      const i = texts.indexOf(norm(r.description));
      if (i >= 0) texts.splice(i, 1);
      return i < 0;
    });
    // What is left on both sides is the same purchases in other words; only the surplus is new.
    let n = old.reduce((max, o) => Math.max(max, o.n + 1), 0);
    for (const r of unmatched.slice(texts.length)) {
      const merchant = merchantKey(r.description);
      const own = rules.get(merchant);
      const guess = own ?? guessCategory(r.description) ?? (r.amount > 0 ? INCOME : "Övrigt");
      fresh.push({ ...r, n: n++, merchant, category: guess, by: own ? "user" : "rule" });
    }
  }
  if (!fresh.length) return 0;
  const res = await db.run(
    `insert or ignore into transactions (account_id, date, amount, n, description, merchant, category, category_by, source, import_id)
     select ?, value ->> 'date', value ->> 'amount', value ->> 'n', value ->> 'description', value ->> 'merchant', value ->> 'category', value ->> 'by', ?, ? from json_each(?)`,
    [accountId, source, importId, JSON.stringify(fresh)],
  );
  await markTransfers(db, addDays(dates[0]!, -3), addDays(dates[dates.length - 1]!, 3));
  await matchReceipts(db);
  return res.changes;
}

/** Money moved between two of the user's own accounts is neither income nor spending. */
async function markTransfers(db: Db, from: string, to: string): Promise<void> {
  const rows = await db.all<{ id: number; account_id: string; date: string; amount: number; category: string; category_by: string; description: string }>(
    "select id, account_id, date, amount, category, category_by, description from transactions where date between ? and ? and category_by not in ('user', 'single') order by date",
    [from, to],
  );
  // A purchase in a known shop is never one side of a transfer.
  const free = rows.filter((r) => r.category_by !== "transfer" && [null, TRANSFER].includes(guessCategory(r.description)));
  const used = new Set<number>();
  for (const plus of free) {
    if (plus.amount <= 0) continue;
    const minus = free.find((r) => !used.has(r.id) && r.amount === -plus.amount && r.account_id !== plus.account_id && Math.abs(Date.parse(r.date) - Date.parse(plus.date)) <= 3 * 86_400_000);
    if (minus) {
      used.add(minus.id);
      used.add(plus.id);
    }
  }
  if (used.size) await db.run("update transactions set category = ?, category_by = 'transfer' where id in (select value from json_each(?))", [TRANSFER, JSON.stringify([...used])]);
}

/** Links receipts to the card purchase with the same amount: the day of the receipt or up to five days later. */
export async function matchReceipts(db: Db): Promise<void> {
  const open = await db.all<{ id: string; store_key: string; date: string; total: number }>("select id, store_key, date, total from receipts where transaction_id is null order by date desc limit 60");
  for (const r of open) {
    const candidates = await db.all<{ id: number; date: string; description: string }>(
      `select id, date, description from transactions where amount = ? and date between ? and ?
         and id not in (select transaction_id from receipts where transaction_id is not null) order by date`,
      [-r.total, addDays(r.date, -1), addDays(r.date, 5)],
    );
    const same = candidates.filter((c) => storeKey(c.description) === r.store_key);
    // Without the shop's name in the bank text, link only when there is no doubt which purchase it is.
    // A photo often lacks the logo ("Skanstull"): then the purchase says which chain it was.
    const only = candidates.length === 1 ? candidates[0]! : undefined;
    const hit = same[0] ?? (only && (guessCategory(only.description) === null || !isChain(r.store_key)) ? only : undefined);
    const chain = hit && !isChain(r.store_key) && isChain(storeKey(hit.description)) ? storeKey(hit.description) : r.store_key;
    if (hit) await db.run("update receipts set transaction_id = ?, store_key = ? where id = ?", [hit.id, chain, r.id]);
  }
  await sortBuffets(db);
}

/** Lunch from the buffet of a grocery shop is eating out: the purchase moves when most of its receipt is buffet food. */
async function sortBuffets(db: Db): Promise<void> {
  const lunches = await db.all<{ id: number; store_key: string }>(
    `select t.id, r.store_key from transactions t join receipts r on r.transaction_id = t.id
     where t.category = ? and t.category_by <> 'single'
       and (select coalesce(sum(amount), 0) from receipt_items where receipt_id = r.id and (lower(name) like 'buffemat%' or lower(name) like 'salladsbuff%' or lower(name) like 'salladsbar%')) * 2 > r.total`,
    [GROCERIES],
  );
  const shops: Record<string, string> = { hemkop: "Hemköp", ica: "ICA" };
  for (const l of lunches) {
    const shop = shops[l.store_key] ?? l.store_key.charAt(0).toUpperCase() + l.store_key.slice(1);
    await db.run("update transactions set category = ?, category_by = 'single' where id = ?", [CASUAL, l.id]);
    await db.run("insert or ignore into transaction_subs (transaction_id, category, sub) values (?, ?, ?)", [l.id, CASUAL, `${shop}-buffé`]);
  }
}

/** Problems that make a receipt unusable without a look from the user. */
export function receiptProblem(r: Receipt): string | null {
  if (!r.store.trim()) return "Butikens namn saknas.";
  if (!r.date) return "Datumet saknas.";
  if (r.total === null || r.total <= 0) return "Totalsumman saknas.";
  if (!r.items.length) return "Inga varor hittades.";
  const sum = r.items.reduce((a, i) => a + i.amount, 0);
  // Up to 1 kr of rounding is normal.
  return Math.abs(sum - r.total) > 100 ? `Varorna blir ${(sum / 100).toFixed(2)} kr men totalsumman är ${(r.total / 100).toFixed(2)} kr.` : null;
}

/** Saves a complete receipt. Returns the id of an earlier copy of the same receipt instead, if there is one. */
export async function saveReceipt(db: Db, id: string, r: Receipt): Promise<{ duplicateOf: string | null; linked: boolean }> {
  const key = storeKey(r.store);
  const same = await db.all<{ id: string; time: string | null; store_key: string }>("select id, time, store_key from receipts where date = ? and total = ? and id <> ?", [r.date, r.total, id]);
  // The same minute and amount is the same receipt even when one copy lacks the shop's name.
  const dup = same.find((s) => (s.time && r.time ? s.time.slice(0, 5) === r.time.slice(0, 5) && (s.store_key === key || !isChain(s.store_key) || !isChain(key)) : s.store_key === key));
  if (dup) return { duplicateOf: dup.id, linked: false };
  await db.run("delete from receipt_items where receipt_id = ?", [id]);
  await db.run("delete from receipts where id = ?", [id]);
  await db.run("insert into receipts (id, store, store_key, date, time, total, import_id) values (?, ?, ?, ?, ?, ?, ?)", [id, r.store.trim(), key, r.date, r.time, r.total, id]);
  await db.run(
    `insert into receipt_items (receipt_id, line, name, quantity, amount, category)
     select ?, key, value ->> 'name', value ->> 'quantity', value ->> 'amount', value ->> 'category' from json_each(?)`,
    [id, JSON.stringify(r.items)],
  );
  await matchReceipts(db);
  const row = await db.get<{ transaction_id: number | null }>("select transaction_id from receipts where id = ?", [id]);
  return { duplicateOf: null, linked: !!row?.transaction_id };
}

export async function saveTrades(db: Db, trades: Trade[], importId: string | null): Promise<number> {
  const seen = new Map<string, number>();
  const rows = trades.map((t) => {
    const k = JSON.stringify([t.account, t.date, t.type, t.name, t.quantity, t.amount]);
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return { ...t, n };
  });
  const res = await db.run(
    `insert or ignore into trades (account, date, type, name, isin, quantity, price, amount, fee, n, import_id)
     select value ->> 'account', value ->> 'date', value ->> 'type', value ->> 'name', value ->> 'isin', value ->> 'quantity', value ->> 'price', value ->> 'amount', value ->> 'fee', value ->> 'n', ? from json_each(?)`,
    [importId, JSON.stringify(rows)],
  );
  return res.changes;
}

/** A snapshot of holdings replaces the same account's snapshot from the same day. */
export async function saveHoldings(db: Db, positions: Position[], date: string, importId: string | null): Promise<void> {
  await db.run("delete from holdings where date = ? and account in (select value ->> 'account' from json_each(?))", [date, JSON.stringify(positions)]);
  await db.run(
    `insert or replace into holdings (account, date, name, isin, quantity, value, cost, import_id)
     select value ->> 'account', ?, value ->> 'name', value ->> 'isin', value ->> 'quantity', value ->> 'value', value ->> 'cost', ? from json_each(?)`,
    [date, importId, JSON.stringify(positions)],
  );
}

export async function saveImport(db: Db, i: { id: string; name: string; source: string; kind: string; status: "done" | "review"; summary: string; draft?: unknown; at: string }): Promise<void> {
  await db.run("insert or replace into imports (id, name, source, kind, status, summary, draft, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)", [
    i.id,
    i.name,
    i.source,
    i.kind,
    i.status,
    i.summary,
    i.draft === undefined ? null : JSON.stringify(i.draft),
    i.at,
  ]);
}

/** Removes everything an import added. */
export async function removeImport(db: Db, id: string): Promise<void> {
  await db.run("update receipts set transaction_id = null where transaction_id in (select id from transactions where import_id = ?)", [id]);
  await db.run("delete from receipt_items where receipt_id in (select id from receipts where import_id = ?)", [id]);
  for (const t of ["receipts", "transactions", "balances", "holdings", "trades"]) await db.run(`delete from ${t} where import_id = ?`, [id]);
  await db.run("update imports set status = 'removed', draft = null where id = ?", [id]);
  await matchReceipts(db);
}

export { CATEGORIES, GROCERIES };
