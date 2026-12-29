// Ekonomi: one person's accounts, purchases, receipts and holdings. Data comes in as files (onFile) or from
// collectors with a service key (ingest). Everything is stored in data/db.sqlite; amounts are whole öre.
import { BUDGETS, CATEGORIES, GROCERIES, IGNORED, INCOME, storeKey, TRANSFER } from "./categories";
import { loanOverview, rollForward } from "./loan";
import { addDays, norm, parseCsv, type Position, toDate, toOre } from "./parse";
import { matchReceipts, open, receiptProblem, removeImport, saveAccount, saveBalances, saveHoldings, saveImport, saveReceipt, saveTrades, saveTransactions } from "./store";
import { cleanPath, goodsPaths, itemName, toPath } from "./goods";
import { ESTIMATED, type Node, placeName, REST, split, subcategories, type SubTx, tree } from "./subs";
import type { AccountKind, Ctx, Db, Draft, IncomingFile, Receipt, TxRow } from "./types";

/** Private data: only the app's owner may see or change it, even if the app is shared. */
function ownerDb(ctx: Ctx): Promise<Db> {
  if (!ctx.me || ctx.me.handle !== ctx.app.owner) throw new Error("Bara ägaren kan se och ändra den här ekonomin.");
  return open(ctx.shared.db);
}

function senderDb(ctx: Ctx): Promise<Db> {
  return ctx.service ? open(ctx.shared.db) : ownerDb(ctx);
}

const KINDS: AccountKind[] = ["bank", "savings", "isk", "home", "loan"];
const kindOf = (k: unknown): AccountKind => (KINDS.includes(k as AccountKind) ? (k as AccountKind) : "bank");
const kr = (ore: number) => `${(ore / 100).toFixed(2).replace(".", ",")} kr`;
const today = () => new Date().toISOString().slice(0, 10);
/** Debts count against the total whatever sign the source used. */
const signed = (kind: AccountKind, ore: number) => (kind === "loan" ? -Math.abs(ore) : ore);

// ---------------------------------------------------------------- files

/** Called by the platform once for each uploaded file. Safe to run again for the same file. */
export async function onFile(file: IncomingFile, ctx: Ctx) {
  const db = await senderDb(ctx);
  const at = file.receivedAt;
  const day = at.slice(0, 10);
  const before = await db.get<{ status: string; summary: string }>("select status, summary from imports where id = ?", [file.id]);
  if (before && before.status !== "removed") return { status: before.status, summary: before.summary };
  const done = async (kind: string, source: string, summary: string) => {
    await saveImport(db, { id: file.id, name: file.name, source, kind, status: "done", summary, at });
    return { status: "done", summary };
  };
  const review = async (kind: string, draft: Draft, summary: string) => {
    await saveImport(db, { id: file.id, name: file.name, source: "screenshot", kind, status: "review", summary, draft, at });
    return { status: "review", summary };
  };

  if (file.kind === "text") {
    const csv = parseCsv(file.text ?? "");
    const skipped = csv.skipped ? `, ${csv.skipped} rader gick inte att läsa` : "";
    if (csv.type === "trades") {
      const n = await saveTrades(db, csv.trades, file.id);
      return done("trades", "csv", `${n} nya av ${csv.trades.length} händelser på Avanza${skipped}`);
    }
    if (csv.type === "positions") {
      await saveHoldings(db, csv.positions, day, file.id);
      return done("holdings", "csv", `${csv.positions.length} innehav${skipped}`);
    }
    const unknown = csv.accounts.find((a) => !a.number);
    if (unknown) {
      const rows = csv.accounts.flatMap((a) => a.rows.map((r) => ({ ...r, account: a.name || null })));
      if (rows.length > 3000) throw new Error("Filen säger inte vilket konto den gäller och har fler än 3000 rader. Dela upp den.");
      return review("transactions", { note: "Filen säger inte vilket konto den gäller.", date: day, receipt: null, accounts: [], transactions: rows, holdings: [] }, `${rows.length} transaktioner, välj konto`);
    }
    let fresh = 0;
    let total = 0;
    for (const a of csv.accounts) {
      const id = `bank:${a.number}`;
      await saveAccount(db, { id, name: a.name ? `${a.name} ${a.number!.slice(-4)}` : `Konto ${a.number!.slice(-4)}`, number: a.number, source: "csv" });
      await saveBalances(db, id, a.balances, "csv", file.id);
      fresh += await saveTransactions(db, id, a.rows, "csv", file.id);
      total += a.rows.length;
    }
    return done("transactions", "csv", `${fresh} nya av ${total} transaktioner${skipped}`);
  }

  if (!file.data) throw new Error("Filen kunde inte läsas av. Kontrollera att servern kan läsa bilder (AI_CLAUDE_HANDLE eller OPENAI_API_KEY).");
  const draft = toDraft(file.data as Reading, day);
  if (draft.receipt) {
    const problem = receiptProblem(draft.receipt);
    if (problem) return review("receipt", { ...draft, note: problem }, `${draft.receipt.store || "Kvitto"}: ${problem}`);
    return keepReceipt(db, file.id, draft.receipt, (kind, summary) => done(kind, "receipt", summary));
  }
  const found = [
    draft.accounts.length ? `${draft.accounts.length} saldon` : "",
    draft.transactions.length ? `${draft.transactions.length} transaktioner` : "",
    draft.holdings.length ? `${draft.holdings.length} innehav` : "",
  ].filter(Boolean);
  if (!found.length) throw new Error(`Jag hittade inga saldon, köp eller varor i bilden.${draft.note ? ` (${draft.note})` : ""}`);
  return review("screenshot", draft, `${found.join(", ")} att granska`);
}

async function keepReceipt(db: Db, id: string, r: Receipt, done: (kind: string, summary: string) => Promise<{ status: string; summary: string }>) {
  const res = await saveReceipt(db, id, r);
  const head = `${r.store.trim()}, ${kr(r.total!)}, ${r.items.length} varor`;
  if (res.duplicateOf) return done("receipt", `${head}: fanns redan`);
  return done("receipt", `${head}${res.linked ? ", kopplat till kortköpet" : ", väntar på kortköpet"}`);
}

/** The shape of files.schema in app.json. Amounts are in kronor. */
interface Reading {
  note?: string;
  receipt?: { store: string; date: string | null; time: string | null; total: number | null; items: { name: string; quantity: number | null; amount: number; category: string }[] } | null;
  accounts?: { name: string; digits: string | null; balance: number; kind: string }[];
  transactions?: { account: string | null; date: string | null; description: string; amount: number }[];
  holdings?: { name: string; quantity: number | null; value: number | null }[];
}

function toDraft(d: Reading, day: string): Draft {
  return {
    note: d.note ?? "",
    date: day,
    receipt: d.receipt
      ? {
          store: d.receipt.store ?? "",
          date: toDate(d.receipt.date),
          time: d.receipt.time,
          total: toOre(d.receipt.total),
          items: (d.receipt.items ?? []).map((i) => ({ ...i, amount: toOre(i.amount) ?? 0 })).filter((i) => i.amount !== 0),
        }
      : null,
    accounts: (d.accounts ?? []).map((a) => ({ name: a.name, digits: a.digits, balance: toOre(a.balance) ?? 0, kind: kindOf(a.kind) })),
    transactions: (d.transactions ?? []).map((t) => ({ account: t.account, date: toDate(t.date), description: t.description, amount: toOre(t.amount) ?? 0 })).filter((t) => t.amount !== 0),
    holdings: (d.holdings ?? []).map((h) => ({ name: h.name, quantity: h.quantity, value: toOre(h.value) })),
  };
}

// ---------------------------------------------------------------- review

const UNKNOWN = "Okänt konto";

/** Imports waiting for the user, with a guess at which account each part belongs to and which purchases exist already. */
export async function reviews(_args: unknown, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const rows = await db.all<{ id: string; name: string; kind: string; summary: string; draft: string }>("select id, name, kind, summary, draft from imports where status = 'review' order by created_at desc limit 20");
  const accounts = await db.all<{ id: string; name: string; number: string | null }>("select id, name, number from accounts");
  const out = [];
  for (const r of rows) {
    const draft = JSON.parse(r.draft) as Draft;
    const labels = [...new Set([...draft.accounts.map((a) => a.name), ...draft.transactions.map((t) => t.account ?? UNKNOWN)])];
    const targets = labels.map((label) => {
      const seen = draft.accounts.find((a) => a.name === label);
      const digits = (seen?.digits ?? "").replace(/\D/g, "");
      const hit = accounts.find((a) => (digits.length >= 3 && a.number?.endsWith(digits)) || norm(a.name) === norm(label));
      return { label, accountId: hit?.id ?? null, kind: seen?.kind ?? "bank" };
    });
    const dates = draft.transactions.map((t) => t.date ?? draft.date).sort();
    const near = dates.length
      ? await db.all<{ date: string; amount: number }>("select date, amount from transactions where date between ? and ? and amount in (select value from json_each(?))", [
          addDays(dates[0]!, -3),
          addDays(dates[dates.length - 1]!, 3),
          JSON.stringify([...new Set(draft.transactions.map((t) => t.amount))]),
        ])
      : [];
    const transactions = draft.transactions.map((t) => {
      const date = t.date ?? draft.date;
      const i = near.findIndex((e) => e.amount === t.amount && Math.abs(Date.parse(e.date) - Date.parse(date)) <= 3 * 86_400_000);
      if (i >= 0) near.splice(i, 1);
      return { ...t, date, account: t.account ?? UNKNOWN, exists: i >= 0 };
    });
    out.push({ id: r.id, name: r.name, kind: r.kind, summary: r.summary, draft: { ...draft, transactions }, targets });
  }
  return { reviews: out, accounts };
}

interface Approval {
  id: string;
  receipt?: { store: string; date: string; total: number };
  /** Label in the draft -> an existing account id, or a new account. */
  accounts?: Record<string, { id: string } | { name: string; kind: AccountKind }>;
  /** Indexes of the draft rows to keep. */
  keep?: { accounts: number[]; transactions: number[]; holdings: number[] };
}

/** Saves a reviewed import. */
export async function approve(args: Approval, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const row = await db.get<{ draft: string; name: string; at: string; kind: string }>("select draft, name, kind, created_at as at from imports where id = ? and status = 'review'", [args.id]);
  if (!row) throw new Error("Den är redan granskad.");
  const draft = JSON.parse(row.draft) as Draft;
  const done = async (kind: string, summary: string) => {
    await saveImport(db, { id: args.id, name: row.name, source: draft.receipt ? "receipt" : "screenshot", kind, status: "done", summary, at: row.at });
    return { status: "done", summary };
  };

  if (draft.receipt) {
    const date = toDate(args.receipt?.date);
    const total = args.receipt?.total;
    const store = args.receipt?.store?.trim();
    if (!store || !date || !Number.isInteger(total) || total! <= 0) throw new Error("Fyll i butik, datum och totalsumma.");
    const sum = draft.receipt.items.reduce((a, i) => a + i.amount, 0);
    // The user vouches for the total; what the items do not explain is kept visible as its own line.
    const items = sum === total ? draft.receipt.items : [...draft.receipt.items, { name: "Ej avläst", quantity: null, amount: total! - sum, category: "Övrigt" }];
    return keepReceipt(db, args.id, { ...draft.receipt, store, date, total: total!, items }, done);
  }

  const keep = args.keep ?? { accounts: [], transactions: [], holdings: [] };
  const balances = draft.accounts.filter((_, i) => keep.accounts.includes(i));
  const txs = draft.transactions.filter((_, i) => keep.transactions.includes(i));
  const holdings = draft.holdings.filter((_, i) => keep.holdings.includes(i));
  const ids = new Map<string, string>();
  for (const label of new Set([...balances.map((b) => b.name), ...txs.map((t) => t.account ?? UNKNOWN)])) {
    const choice = args.accounts?.[label];
    if (!choice) throw new Error(`Välj konto för ${label}.`);
    if ("id" in choice) {
      if (!(await db.get("select id from accounts where id = ?", [choice.id]))) throw new Error("Kontot finns inte längre.");
      ids.set(label, choice.id);
    } else {
      const name = choice.name.trim();
      if (!name) throw new Error("Det nya kontot behöver ett namn.");
      const id = `own:${norm(name).replace(/ /g, "-") || "konto"}`;
      if (await db.get("select id from accounts where id = ?", [id])) throw new Error(`Det finns redan ett konto som heter ${name}. Välj det i listan.`);
      const digits = draft.accounts.find((a) => a.name === label)?.digits?.replace(/\D/g, "");
      await saveAccount(db, { id, name, kind: kindOf(choice.kind), number: digits && digits.length >= 3 ? digits : null, source: "screenshot" });
      ids.set(label, id);
    }
  }
  const kinds = new Map((await db.all<{ id: string; kind: AccountKind }>("select id, kind from accounts")).map((a) => [a.id, a.kind]));
  for (const b of balances) {
    const id = ids.get(b.name)!;
    await saveBalances(db, id, [{ date: draft.date, amount: signed(kinds.get(id) ?? "bank", b.balance) }], "screenshot", args.id);
  }
  const source = row.kind === "transactions" ? "csv" : "screenshot";
  let fresh = 0;
  for (const [label, id] of ids) {
    const rows: TxRow[] = txs.filter((t) => (t.account ?? UNKNOWN) === label).map((t) => ({ date: t.date ?? draft.date, amount: t.amount, description: t.description }));
    fresh += await saveTransactions(db, id, rows, source, args.id);
  }
  if (holdings.length) {
    const account = draft.accounts[0]?.name ?? "Avanza";
    await saveHoldings(db, holdings.map((h): Position => ({ account, name: h.name, isin: null, quantity: h.quantity, value: h.value, cost: null })), draft.date, args.id);
  }
  return done(row.kind, [balances.length ? `${balances.length} saldon` : "", txs.length ? `${fresh} nya transaktioner` : "", holdings.length ? `${holdings.length} innehav` : ""].filter(Boolean).join(", ") || "Inget sparades");
}

/** Throws away a review, or takes back everything an import added. */
export async function undo(args: { id: string }, ctx: Ctx) {
  await removeImport(await ownerDb(ctx), args.id);
  return { ok: true };
}

// ---------------------------------------------------------------- collectors

interface Delivery {
  accounts?: { id: string; name: string; kind?: AccountKind; number?: string; balance?: { date: string; amount: number }; transactions?: { date: string; amount: number; description: string }[] }[];
  holdings?: { account: string; name: string; isin?: string; quantity?: number; value?: number; cost?: number }[];
}

/**
 * POST /__api/ingest with a service key. Amounts in kronor. Sending the same days again adds nothing twice.
 * A key can only touch its own accounts, and accounts that so far were filled by hand.
 */
export async function ingest(args: Delivery, ctx: Ctx) {
  if (!ctx.service) throw new Error("ingest is for programs with a service key.");
  const db = await open(ctx.shared.db);
  const source = ctx.service.name;
  let transactions = 0;
  let balances = 0;
  for (const [i, a] of (args.accounts ?? []).entries()) {
    if (!a.id || !a.name) throw new Error(`accounts[${i}] needs id and name.`);
    const digits = String(a.number ?? "").replace(/\D/g, "");
    // The same id as a CSV export of the account gets, so history from both ends up together.
    const id = digits ? `bank:${digits}` : `${source}:${a.id}`;
    const existing = await db.get<{ source: string }>("select source from accounts where id = ?", [id]);
    if (existing && ![source, "csv", "screenshot"].includes(existing.source)) throw new Error(`Account ${a.name} is delivered by ${existing.source}, not ${source}.`);
    const rows = (a.transactions ?? []).map((t, j): TxRow => {
      const date = toDate(t.date);
      const amount = typeof t.amount === "number" ? toOre(t.amount) : null;
      if (!date || amount === null) throw new Error(`accounts[${i}].transactions[${j}] needs date (YYYY-MM-DD) and amount (a number in kronor).`);
      return { date, amount, description: String(t.description ?? "").trim() || "Okänd" };
    });
    const kind = kindOf(a.kind);
    await saveAccount(db, { id, name: a.name, kind, number: digits || null, source });
    if (existing && existing.source !== source) await db.run("update accounts set source = ? where id = ?", [source, id]);
    if (a.balance) {
      const date = toDate(a.balance.date);
      const amount = toOre(a.balance.amount);
      if (!date || amount === null) throw new Error(`accounts[${i}].balance needs date and amount.`);
      await saveBalances(db, id, [{ date, amount: signed(kind, amount) }], source, null);
      balances++;
    }
    transactions += await saveTransactions(db, id, rows, source, null);
  }
  const holdings = (args.holdings ?? []).map((h, i): Position => {
    if (!h.name || !h.account) throw new Error(`holdings[${i}] needs account and name.`);
    return { account: h.account, name: h.name, isin: h.isin ?? null, quantity: h.quantity ?? null, value: h.value === undefined ? null : toOre(h.value), cost: h.cost === undefined ? null : toOre(h.cost) };
  });
  if (holdings.length) await saveHoldings(db, holdings, today(), null);
  return { newTransactions: transactions, balances, holdings: holdings.length };
}

// ---------------------------------------------------------------- the page

interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  source: string;
  balance: number | null;
  date: string | null;
  /** 1 when the balance is worked out, not read from the bank. */
  computed: number | null;
}

export async function overview(args: { month?: string }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  await rollForward(db, today());
  const accounts = await db.all<Account>(
    `select a.id, a.name, a.kind, a.source, b.amount as balance, b.date, b.source = 'computed' as computed from accounts a
     left join balances b on b.account_id = a.id and b.date = (select max(date) from balances where account_id = a.id)
     order by a.kind = 'loan', b.amount desc`,
  );
  const months = (await db.all<{ m: string }>("select distinct substr(date, 1, 7) as m from transactions order by m desc")).map((r) => r.m);
  // Opens on the current month, to be compared with its budget. Banks can date a purchase after today.
  const month = args.month && /^\d{4}-\d{2}$/.test(args.month) ? args.month : (months.find((m) => m <= today().slice(0, 7)) ?? months[0] ?? today().slice(0, 7));
  const byCategory = await db.all<{ category: string; amount: number; count: number }>(
    "select category, sum(amount) as amount, count(*) as count from transactions where substr(date, 1, 7) = ? group by category",
    [month],
  );
  const parts = split(
    await db.all<SubTx>("select id, account_id, date, amount, category, merchant, description from transactions where substr(date, 1, 7) = ?", [month]),
    await subcategories(db),
  );
  // Groceries are divided by what was bought: read from the receipts, estimated for purchases without one.
  const food = await groceries(db, month);
  const foodTotal = -(byCategory.find((c) => c.category === GROCERIES)?.amount ?? 0);
  if (food.rows.length) {
    const rows = food.rows.map((r) => groceryNode(r, food.items.filter((i) => i.path[0] === r.category))).filter((r) => r.amount);
    const rest = foodTotal - rows.reduce((s, r) => s + r.amount, 0);
    // A few öre are rounding.
    parts.set(GROCERIES, Math.abs(rest) >= 100 ? [...rows, { name: REST, amount: rest }] : rows);
  }
  const perMonth = await db.all<{ month: string; spent: number; income: number }>(
    `select substr(date, 1, 7) as month, -sum(case when category not in (?, ?, ?) then amount else 0 end) as spent, sum(case when category = ? then amount else 0 end) as income
     from transactions group by 1 order by 1 desc limit 12`,
    [INCOME, TRANSFER, IGNORED, INCOME],
  );
  const wasted = await db.get<{ amount: number; count: number }>(
    `select coalesce(-sum(t.amount), 0) as amount, count(*) as count from wasted w join transactions t on t.id = w.transaction_id
     where substr(t.date, 1, 7) = ? and t.category not in (?, ?, ?)`,
    [month, INCOME, TRANSFER, IGNORED],
  );
  return {
    accounts,
    wasted,
    ...(await netWorth(db, accounts)),
    loans: await loanOverview(db, today()),
    month,
    months,
    income: byCategory.find((c) => c.category === INCOME)?.amount ?? 0,
    categories: byCategory.filter((c) => ![INCOME, TRANSFER, IGNORED].includes(c.category)).map((c) => ({ ...c, amount: -c.amount, parts: parts.get(c.category) ?? [] })).sort((a, b) => b.amount - a.amount),
    perMonth: perMonth.reverse(),
    today: today(),
    budgets: await budgets(db),
    ...(await spending(db)),
    groceries: { rows: food.rows, unknown: food.unknown, purchases: food.purchases, withReceipt: food.withReceipt },
    todo: await todo(db, accounts),
    holdings: await db.all("select h.account, h.name, h.quantity, h.value, h.cost, h.date from holdings h where h.date = (select max(date) from holdings where account = h.account) order by h.value desc"),
    imports: await db.all("select id, name, kind, status, summary, created_at as at from imports where status <> 'review' order by created_at desc limit 15"),
    allCategories: CATEGORIES,
  };
}

async function budgets(db: Db) {
  const set = new Map((await db.all<{ name: string; amount: number }>("select name, amount from budgets")).map((r) => [r.name, r.amount]));
  return BUDGETS.map((b) => ({ ...b, fixed: !!b.fixed, amount: set.get(b.name) ?? null }));
}

/** Sets the monthly budget of groups. Null goes back to following the average. */
export async function saveBudgets(args: { amounts: Record<string, number | null> }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const rows = Object.entries(args.amounts ?? {});
  for (const [name, amount] of rows) {
    if (!BUDGETS.some((b) => b.name === name && !b.fixed)) throw new Error("Okänd budget.");
    if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) throw new Error(`Budgeten för ${name} är inte ett belopp.`);
  }
  for (const [name, amount] of rows) {
    if (amount === null) await db.run("delete from budgets where name = ?", [name]);
    else await db.run("insert into budgets (name, amount) values (?, ?) on conflict (name) do update set amount = excluded.amount", [name, amount]);
  }
  return { ok: true };
}

/** Every purchase of the last 13 months, for the analyses the page makes (public/calc.js), and how far the bank's files reach. */
async function spending(db: Db) {
  const rows = await db.all<{ date: string; category: string; amount: number; description: string }>(
    `select date, category, -amount as amount, description from transactions
     where category not in (?, ?, ?) and date >= (select date(max(date), 'start of month', '-12 months') from transactions) order by date`,
    [INCOME, TRANSFER, IGNORED],
  );
  const last = await db.get<{ date: string | null }>("select max(date) as date from transactions where source <> 'computed'");
  return { spending: rows.map((r) => ({ date: r.date, category: r.category, amount: r.amount, place: placeName(r.description) })), bankTo: last?.date ?? null };
}

/**
 * Total of all accounts per day. It starts when every account from a bank file has a balance, and accounts entered by
 * hand or from a screenshot count with their first balance before that too, so a newly added one is not a jump.
 */
async function netWorth(db: Db, accounts: Account[]) {
  const withBalance = accounts.filter((a) => a.balance !== null);
  const total = withBalance.reduce((s, a) => s + a.balance!, 0);
  const rows = await db.all<{ account_id: string; date: string; amount: number; source: string }>("select account_id, date, amount, source from balances order by date");
  const last = new Map<string, number>();
  const first = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!first.has(r.account_id)) first.set(r.account_id, r);
  for (const r of first.values()) if (r.source === "screenshot" || r.source === "manual") last.set(r.account_id, r.amount);
  const series: { date: string; amount: number }[] = [];
  for (let i = 0; i < rows.length; i++) {
    last.set(rows[i]!.account_id, rows[i]!.amount);
    if (rows[i + 1]?.date === rows[i]!.date || last.size < withBalance.length) continue;
    series.push({ date: rows[i]!.date, amount: [...last.values()].reduce((a, b) => a + b, 0) });
  }
  return { total, series };
}

/**
 * What was bought in grocery shops. Purchases with a receipt are measured. The rest is estimated from the
 * receipts of the same chain, or of all grocery shops when that chain has too few to say what is usual.
 */
const ENOUGH_RECEIPTS = 5;
async function groceries(db: Db, month: string) {
  const purchases = await db.all<{ amount: number; description: string; receipt: string | null }>(
    "select -t.amount as amount, t.description, r.id as receipt from transactions t left join receipts r on r.transaction_id = t.id where t.category = ? and t.amount < 0 and substr(t.date, 1, 7) = ?",
    [GROCERIES, month],
  );
  // Receipts from restaurants and other shops say nothing about groceries: use those linked to grocery purchases and those from the same chains.
  const goods = await goodsPaths(db);
  const all = (
    await db.all<{ id: string; store_key: string; name: string; category: string; amount: number; linked: string | null; month: string | null }>(
      "select r.id, r.store_key, i.name, i.category, i.amount, t.category as linked, substr(t.date, 1, 7) as month from receipts r join receipt_items i on i.receipt_id = r.id left join transactions t on t.id = r.transaction_id order by r.id, i.line",
    )
  ).map((l) => ({ ...l, path: goods(l.name, l.category) }));
  // Per receipt and place in the levels, "Dryck > Läsk", so that estimates reach as deep as the groups do.
  const sums = new Map<string, { id: string; store_key: string; place: string; amount: number; linked: string | null }>();
  for (const l of all) {
    const place = l.path.join(" > ");
    const key = `${l.id}|${place}`;
    const sum = sums.get(key) ?? { id: l.id, store_key: l.store_key, place, amount: 0, linked: l.linked };
    sum.amount += l.amount;
    sums.set(key, sum);
  }
  const lines = [...sums.values()];
  const chains = new Set([...purchases.map((p) => storeKey(p.description)), ...lines.filter((l) => l.linked === GROCERIES).map((l) => l.store_key)]);
  const mix = (keep: (l: (typeof lines)[number]) => boolean) => {
    const m = new Map<string, number>();
    // A receipt whose purchase was moved to another category, such as a lunch, says nothing about groceries.
    for (const l of lines) if (keep(l) && l.amount > 0 && (l.linked === null || l.linked === GROCERIES)) m.set(l.place, (m.get(l.place) ?? 0) + l.amount);
    return m;
  };
  // What does not fit any kind of goods is bought now and then: it says nothing about other purchases.
  const usual = (m: Map<string, number>) => {
    const known = new Map([...m].filter(([place]) => toPath(place)[0] !== "Övrigt"));
    return known.size ? known : m;
  };
  const measured = new Map<string, number>();
  const estimated = new Map<string, number>();
  const spread = (into: Map<string, number>, shares: Map<string, number>, amount: number) => {
    const sum = [...shares.values()].reduce((a, b) => a + b, 0);
    for (const [c, v] of shares) into.set(c, (into.get(c) ?? 0) + (amount * v) / sum);
  };
  let unknown = 0;
  let withReceipt = 0;
  for (const p of purchases) {
    if (p.receipt) {
      const own = mix((l) => l.id === p.receipt);
      if (own.size) {
        withReceipt++;
        spread(measured, own, p.amount);
        continue;
      }
    }
    const key = storeKey(p.description);
    const enough = new Set(lines.filter((l) => l.store_key === key).map((l) => l.id)).size >= ENOUGH_RECEIPTS;
    const like = usual(enough ? mix((l) => l.store_key === key) : mix((l) => chains.has(l.store_key)));
    if (like.size) spread(estimated, like, p.amount);
    else unknown += p.amount;
  }
  const kinds = (m: Map<string, number>) => {
    const out = new Map<string, number>();
    for (const [place, v] of m) out.set(toPath(place)[0]!, (out.get(toPath(place)[0]!) ?? 0) + v);
    return out;
  };
  const [seen, guessed] = [kinds(measured), kinds(estimated)];
  const rows = [...new Set([...seen.keys(), ...guessed.keys()])]
    .map((category) => ({ category, measured: Math.round(seen.get(category) ?? 0), estimated: Math.round(guessed.get(category) ?? 0) }))
    .sort((a, b) => b.measured + b.estimated - (a.measured + a.estimated));
  const items: GroceryItem[] = [
    ...all.filter((l) => l.linked === GROCERIES && l.month === month).map((l) => ({ path: [...l.path, itemName(l.name)], amount: l.amount, item: l.name })),
    ...[...estimated].map(([place, v]) => ({ path: [...toPath(place), ESTIMATED], amount: Math.round(v) })).filter((e) => e.amount),
  ];
  return { rows, unknown, purchases: purchases.length, withReceipt, items };
}

interface GroceryItem {
  path: string[];
  amount: number;
  item?: string;
}

/** One kind of goods with its groups and the items that receipts show. Estimates are spread over the groups, never over items. */
function groceryNode(row: { category: string; measured: number; estimated: number }, items: GroceryItem[]): Node {
  const amount = row.measured + row.estimated;
  const parts = tree(items.map((i) => ({ ...i, path: i.path.slice(1) })));
  const rest = amount - parts.reduce((s, p) => s + p.amount, 0);
  // A few öre are rounding.
  return { name: row.category, amount, parts: Math.abs(rest) >= 100 ? [...parts, { name: REST, amount: rest }] : parts };
}

/** Says where a grocery item belongs, "Dryck > Energidryck", on every receipt. An empty path goes back to the rules. */
export async function setGoods(args: { name: string; path: string }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const name = norm(String(args.name ?? ""));
  if (!name) throw new Error("Varans namn saknas.");
  const path = cleanPath(args.path);
  if (path) await db.run("insert into goods (name, path) values (?, ?) on conflict (name) do update set path = excluded.path", [name, path]);
  else await db.run("delete from goods where name = ?", [name]);
  return { ok: true };
}

/** Things worth fixing: gaps in the data, and recent purchases and receipts that miss their other half. */
async function todo(db: Db, accounts: Account[]) {
  const since = addDays(today(), -120);
  const gaps: { account: string; from: string; to: string; missing: number }[] = [];
  for (const a of accounts.filter((x) => x.kind === "bank" || x.kind === "savings")) {
    // Balances from screenshots can include reserved amounts, so only the bank's own balances are compared.
    const rows = await db.all<{ date: string; amount: number; moved: number | null }>(
      `select b.date, b.amount, (select sum(t.amount) from transactions t where t.account_id = b.account_id and t.date <= b.date
          and t.date > (select max(p.date) from balances p where p.account_id = b.account_id and p.date < b.date and p.source not in ('screenshot', 'manual'))) as moved
       from balances b where b.account_id = ? and b.source not in ('screenshot', 'manual') and b.date >= ? order by b.date`,
      [a.id, since],
    );
    for (let i = 1; i < rows.length; i++) {
      const missing = rows[i]!.amount - rows[i - 1]!.amount - (rows[i]!.moved ?? 0);
      if (missing !== 0) gaps.push({ account: a.name, from: rows[i - 1]!.date, to: rows[i]!.date, missing });
    }
  }
  return {
    reviews: (await db.get<{ n: number }>("select count(*) as n from imports where status = 'review'"))?.n ?? 0,
    gaps: gaps.slice(-10).reverse(),
    missingReceipts: await db.all(
      "select t.id, t.date, t.description, -t.amount as amount from transactions t where t.category = ? and t.amount < 0 and t.date >= ? and not exists (select 1 from receipts r where r.transaction_id = t.id) order by t.date desc limit 5",
      [GROCERIES, addDays(today(), -7)],
    ),
    waitingReceipts: await db.all("select id, store, date, total from receipts where transaction_id is null order by date desc limit 5"),
  };
}

export async function transactions(args: { month: string; category?: string; search?: string; wasted?: boolean }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const rows = await db.all<SubTx>(
    `select t.id, t.account_id, t.date, t.amount, t.description, t.merchant, t.category, a.name as account, r.id as receipt, w.transaction_id is not null as wasted
     from transactions t join accounts a on a.id = t.account_id left join receipts r on r.transaction_id = t.id left join wasted w on w.transaction_id = t.id
     where substr(t.date, 1, 7) = ? and (? = '' or t.category = ?) and (? = 0 or w.transaction_id is not null) order by t.date desc, t.id limit 2000`,
    [args.month, args.category ?? "", args.category ?? "", args.wasted ? 1 : 0],
  );
  const q = norm(args.search ?? "");
  const partsOf = await subcategories(db);
  return (q ? rows.filter((r) => norm(r.description).includes(q)) : rows).map((r) => ({ ...r, sub: partsOf(r).map((p) => p.path.join(" › ")).join(" och ") }));
}

/** Sets the subcategory for the shop within its category, or with `only` for this purchase. An empty one takes it away. */
export async function setSub(args: { id: number; sub: string; only?: boolean }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const sub = cleanPath(args.sub);
  const tx = await db.get<{ merchant: string; category: string }>("select merchant, category from transactions where id = ?", [args.id]);
  if (!tx) throw new Error("Transaktionen finns inte längre.");
  if (args.only) await db.run("insert into transaction_subs (transaction_id, category, sub) values (?, ?, ?) on conflict (transaction_id) do update set category = excluded.category, sub = excluded.sub", [args.id, tx.category, sub]);
  else {
    await db.run("delete from transaction_subs where transaction_id = ?", [args.id]);
    await db.run("insert into merchant_subs (merchant, category, sub) values (?, ?, ?) on conflict (merchant, category) do update set sub = excluded.sub", [tx.merchant, tx.category, sub]);
  }
  return { ok: true };
}

/** Stamps one purchase as unnecessary, or takes the stamp off. Its category stays, so the stamp cuts across all of them. */
export async function setWasted(args: { id: number; wasted: boolean }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  if (!(await db.get("select 1 from transactions where id = ?", [args.id]))) throw new Error("Transaktionen finns inte längre.");
  await db.run(args.wasted ? "insert or ignore into wasted (transaction_id) values (?)" : "delete from wasted where transaction_id = ?", [args.id]);
  return { ok: true };
}

/**
 * Sorts every purchase from the same shop, now and later. With `only`, or when it is not to be counted, just this one:
 * such a purchase keeps its category when the shop is sorted again.
 */
export async function setCategory(args: { id: number; category: string; only?: boolean }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  if (!CATEGORIES.includes(args.category)) throw new Error("Okänd kategori.");
  const tx = await db.get<{ merchant: string }>("select merchant from transactions where id = ?", [args.id]);
  if (!tx) throw new Error("Transaktionen finns inte längre.");
  if (args.only || args.category === IGNORED) {
    await db.run("update transactions set category = ?, category_by = 'single' where id = ?", [args.category, args.id]);
    await matchReceipts(db);
    return { changed: 1, merchant: tx.merchant };
  }
  await db.run("insert into rules (merchant, category) values (?, ?) on conflict (merchant) do update set category = excluded.category", [tx.merchant, args.category]);
  const res = await db.run("update transactions set category = ?, category_by = 'user' where id = ? or (merchant = ? and category_by <> 'single')", [args.category, args.id, tx.merchant]);
  await matchReceipts(db);
  return { changed: res.changes, merchant: tx.merchant };
}

export async function receipt(args: { id: string }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const r = await db.get("select id, store, date, time, total, transaction_id from receipts where id = ?", [args.id]);
  if (!r) throw new Error("Kvittot finns inte längre.");
  return { ...r, items: await db.all("select name, quantity, amount, category from receipt_items where receipt_id = ? order by line", [args.id]) };
}

export async function updateAccount(args: { id: string; name: string; kind: AccountKind }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const name = args.name.trim();
  if (!name || !KINDS.includes(args.kind)) throw new Error("Kontot behöver ett namn och en typ.");
  await db.run("update accounts set name = ?, kind = ? where id = ?", [name, args.kind, args.id]);
  // Debts are stored as negative balances.
  if (args.kind === "loan") await db.run("update balances set amount = -abs(amount) where account_id = ?", [args.id]);
  return { ok: true };
}

/** Sets a balance by hand, for accounts and homes that no file covers. Without an id a new account is made. */
export async function setBalance(args: { id?: string; name?: string; kind?: AccountKind; date: string; amount: number }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const date = toDate(args.date);
  if (!date || date > today() || !Number.isInteger(args.amount)) throw new Error("Fyll i ett belopp och ett datum som har varit.");
  let account = args.id ? await db.get<{ id: string; kind: AccountKind }>("select id, kind from accounts where id = ?", [args.id]) : null;
  if (args.id && !account) throw new Error("Kontot finns inte längre.");
  if (!account) {
    const name = args.name?.trim();
    if (!name || !KINDS.includes(args.kind as AccountKind)) throw new Error("Kontot behöver ett namn och en typ.");
    const id = `own:${norm(name).replace(/ /g, "-") || "konto"}`;
    if (await db.get("select id from accounts where id = ?", [id])) throw new Error(`Det finns redan ett konto som heter ${name}.`);
    account = { id, kind: args.kind! };
    await saveAccount(db, { id, name, kind: account.kind, source: "manual" });
  }
  await saveBalances(db, account.id, [{ date, amount: signed(account.kind, args.amount) }], "manual", null);
  return { id: account.id };
}

/**
 * Lets a loan be worked out instead of read. The first call starts from `start`, or else the latest known debt; later
 * calls change the terms from a date, and payments before it stay as they were. Rate is in percent, amortization in öre.
 */
export async function saveLoan(args: { accountId: string; from: string; rate: number; amortization: number; payDay: number; fromAccount: string | null; start?: { date: string; amount: number } }, ctx: Ctx) {
  const db = await ownerDb(ctx);
  const from = toDate(args.from);
  const rate = Math.round(args.rate * 100);
  if (!from || !Number.isFinite(rate) || rate < 0 || rate > 3000) throw new Error("Fyll i räntan i procent och från vilket datum den gäller.");
  if (!Number.isInteger(args.amortization) || args.amortization < 0) throw new Error("Amorteringen är inte ett belopp.");
  if (!Number.isInteger(args.payDay) || args.payDay < 1 || args.payDay > 31) throw new Error("Betaldagen ska vara mellan 1 och 31.");
  const account = await db.get<{ kind: AccountKind }>("select kind from accounts where id = ?", [args.accountId]);
  if (account?.kind !== "loan") throw new Error("Kontot är inte ett lån.");
  if (args.fromAccount && (args.fromAccount === args.accountId || !(await db.get("select id from accounts where id = ?", [args.fromAccount])))) throw new Error("Välj vilket konto lånet betalas från.");
  if (await db.get("select account_id from loans where account_id = ?", [args.accountId])) {
    await db.run("update loans set pay_day = ?, from_account = ? where account_id = ?", [args.payDay, args.fromAccount, args.accountId]);
  } else {
    const start = args.start ?? (await db.get<{ date: string; amount: number }>("select date, amount from balances where account_id = ? order by date desc limit 1", [args.accountId]));
    if (!start || !toDate(start.date) || !Number.isInteger(start.amount)) throw new Error("Lånet behöver ett saldo att räkna från.");
    await db.run("insert into loans (account_id, start_date, start_amount, pay_day, from_account) values (?, ?, ?, ?, ?)", [args.accountId, toDate(start.date), Math.abs(start.amount), args.payDay, args.fromAccount]);
  }
  await db.run("insert into loan_terms (account_id, from_date, rate, amortization) values (?, ?, ?, ?) on conflict (account_id, from_date) do update set rate = excluded.rate, amortization = excluded.amortization", [args.accountId, from, rate, args.amortization]);
  await rollForward(db, today());
  return { ok: true };
}
