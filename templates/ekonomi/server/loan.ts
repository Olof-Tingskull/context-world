// Accounts nobody exports: what happens on them is worked out from what is known. A loan follows its rate and
// amortization, and an account without files of its own follows the transfers to it and the loan payments from it.
// Everything written here has source 'computed', starts after the last real figure and is replaced by real ones.
import { TRANSFER } from "./categories";
import { addDays } from "./parse";
import type { Db } from "./types";

export interface LoanPlan {
  account_id: string;
  start_date: string;
  /** The debt on start_date, in positive öre. */
  start_amount: number;
  pay_day: number;
  from_account: string | null;
}
export interface LoanTerms {
  from_date: string;
  /** Yearly interest in hundredths of a percent: 259 is 2,59 %. */
  rate: number;
  amortization: number;
}
export interface Payment {
  date: string;
  interest: number;
  amortization: number;
  total: number;
  /** The debt after the payment. */
  left: number;
}

const LOAN_MERCHANT = "bolan";

/** The payment day in a month counted from year 0; months without that day use their last one. */
function dueDate(month: number, day: number): string {
  const y = Math.floor(month / 12);
  const m = month % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** Every payment after the start up to and including `until`. `known` are real debts (positive, oldest first), which correct the sum on the way. */
export function payments(plan: LoanPlan, terms: LoanTerms[], known: { date: string; amount: number }[], until: string): Payment[] {
  const sorted = [...terms].sort((a, b) => (a.from_date < b.from_date ? -1 : 1));
  const real = known.filter((k) => k.date > plan.start_date);
  const first = Number(plan.start_date.slice(0, 4)) * 12 + Number(plan.start_date.slice(5, 7)) - 1;
  const out: Payment[] = [];
  let left = plan.start_amount;
  let k = 0;
  for (let i = 0; i < 1200; i++) {
    const date = dueDate(first + i, plan.pay_day);
    if (date <= plan.start_date) continue;
    if (date > until) break;
    while (k < real.length && real[k]!.date < date) left = real[k++]!.amount;
    if (left <= 0) break;
    const term = sorted.filter((t) => t.from_date <= date).pop() ?? sorted[0];
    if (!term) break;
    // Banks charge a twelfth of the yearly interest, in whole kronor.
    const interest = Math.round((left * term.rate) / 10_000 / 12 / 100) * 100;
    const amortization = Math.min(term.amortization, left);
    left -= amortization;
    out.push({ date, interest, amortization, total: interest + amortization, left });
  }
  return out;
}

export async function loanPlans(db: Db): Promise<{ plan: LoanPlan; terms: LoanTerms[]; known: { date: string; amount: number }[] }[]> {
  const out = [];
  for (const plan of await db.all<LoanPlan>("select account_id, start_date, start_amount, pay_day, from_account from loans")) {
    const terms = await db.all<LoanTerms>("select from_date, rate, amortization from loan_terms where account_id = ? order by from_date", [plan.account_id]);
    const known = await db.all<{ date: string; amount: number }>("select date, abs(amount) as amount from balances where account_id = ? and source <> 'computed' order by date", [plan.account_id]);
    out.push({ plan, terms, known });
  }
  return out;
}

/** The own account a transfer text names by number ("9316716 · Överföring"), if any. */
export function namedAccount(description: string, accounts: { id: string; number: string | null }[]): string | null {
  if (!/överföring/i.test(description)) return null;
  for (const digits of description.match(/\d{6,}/g) ?? []) {
    const hit = accounts.find((a) => a.number && a.number.length >= 4 && (a.number.endsWith(digits) || digits.endsWith(a.number)));
    if (hit) return hit.id;
  }
  return null;
}

interface Row {
  account: string;
  date: string;
  amount: number;
}
interface TxDraft extends Row {
  description: string;
  merchant: string;
  category: string;
  by: string;
}
const same = (a: Row[], b: Row[]) => {
  const keys = (rows: Row[]) => rows.map((r) => `${r.account}|${r.date}|${r.amount}`).sort().join("\n");
  return keys(a) === keys(b);
};

/** Brings the computed rows up to `today`. Safe to run at any time: it writes only when something has changed. */
export async function rollForward(db: Db, today: string): Promise<void> {
  const accounts = await db.all<{ id: string; number: string | null }>("select id, number from accounts");
  const transfers = (
    await db.all<{ id: number; account_id: string; date: string; amount: number; description: string; category_by: string }>(
      "select id, account_id, date, amount, description, category_by from transactions where source <> 'computed' and description like '%verf_ring%' order by date, id",
    )
  )
    .map((t) => ({ ...t, to: namedAccount(t.description, accounts) }))
    .filter((t) => t.to && t.to !== t.account_id);
  const unmarked = transfers.filter((t) => t.category_by === "rule").map((t) => t.id);
  if (unmarked.length) await db.run("update transactions set category = ?, category_by = 'transfer' where id in (select value from json_each(?))", [TRANSFER, JSON.stringify(unmarked)]);

  const lastReal = new Map(
    (
      await db.all<{ account_id: string; date: string }>(
        "select account_id, max(date) as date from (select account_id, date from balances where source <> 'computed' union all select account_id, date from transactions where source <> 'computed') group by account_id",
      )
    ).map((r) => [r.account_id, r.date]),
  );
  const isNew = (account: string, date: string) => date <= today && date > (lastReal.get(account) ?? "9999");
  const txs: TxDraft[] = transfers
    .filter((t) => isNew(t.to!, t.date))
    .map((t) => ({ account: t.to!, date: t.date, amount: -t.amount, description: "Överföring (beräknad)", merchant: "overforing beraknad", category: TRANSFER, by: "transfer" }));
  const balances: Row[] = [];

  const housing = (await db.get<{ category: string }>("select category from rules where merchant = ?", [LOAN_MERCHANT]))?.category ?? "Boende";
  for (const { plan, terms, known } of await loanPlans(db)) {
    const real = new Set(known.map((k) => k.date));
    const paid = payments(plan, terms, known, today);
    for (const b of [{ date: plan.start_date, left: plan.start_amount }, ...paid]) if (!real.has(b.date)) balances.push({ account: plan.account_id, date: b.date, amount: -b.left });
    if (!plan.from_account) continue;
    for (const p of paid) {
      if (isNew(plan.from_account, p.date)) txs.push({ account: plan.from_account, date: p.date, amount: -p.total, description: "Bolån, ränta och amortering (beräknad)", merchant: LOAN_MERCHANT, category: housing, by: "rule" });
    }
  }

  for (const account of new Set(txs.map((t) => t.account))) {
    const last = await db.get<{ date: string; amount: number }>("select date, amount from balances where account_id = ? and source <> 'computed' order by date desc limit 1", [account]);
    if (!last || last.date !== lastReal.get(account)) continue;
    const perDay = new Map<string, number>();
    let sum = last.amount;
    for (const t of txs.filter((x) => x.account === account).sort((a, b) => (a.date < b.date ? -1 : 1))) perDay.set(t.date, (sum += t.amount));
    for (const [date, amount] of perDay) balances.push({ account, date, amount });
  }

  if (!same(txs, await db.all<Row>("select account_id as account, date, amount from transactions where source = 'computed'"))) {
    const seen = new Map<string, number>();
    const rows = txs.map((t) => {
      const key = `${t.account}|${t.date}|${t.amount}`;
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      return { ...t, n };
    });
    await db.run("delete from transactions where source = 'computed'");
    await db.run(
      `insert into transactions (account_id, date, amount, n, description, merchant, category, category_by, source)
       select value ->> 'account', value ->> 'date', value ->> 'amount', value ->> 'n', value ->> 'description', value ->> 'merchant', value ->> 'category', value ->> 'by', 'computed' from json_each(?)`,
      [JSON.stringify(rows)],
    );
  }
  if (!same(balances, await db.all<Row>("select account_id as account, date, amount from balances where source = 'computed'"))) {
    await db.run("delete from balances where source = 'computed'");
    await db.run("insert into balances (account_id, date, amount, source) select value ->> 'account', value ->> 'date', value ->> 'amount', 'computed' from json_each(?)", [JSON.stringify(balances)]);
  }
}

/** What the page shows about each loan: the terms now and the payments of the coming year. */
export async function loanOverview(db: Db, today: string) {
  const names = new Map((await db.all<{ id: string; name: string }>("select id, name from accounts")).map((a) => [a.id, a.name]));
  return (await loanPlans(db)).map(({ plan, terms, known }) => {
    const all = payments(plan, terms, known, addDays(today, 370));
    const now = terms.filter((t) => t.from_date <= today).pop() ?? terms[0]!;
    return {
      accountId: plan.account_id,
      name: names.get(plan.account_id) ?? "Lån",
      rate: now.rate,
      amortization: now.amortization,
      payDay: plan.pay_day,
      fromAccount: plan.from_account,
      fromName: plan.from_account ? (names.get(plan.from_account) ?? null) : null,
      upcoming: all.filter((p) => p.date > today).slice(0, 12),
    };
  });
}
