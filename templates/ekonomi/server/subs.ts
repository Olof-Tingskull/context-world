// Subcategories: levels of any depth under a category, written "Skidresa > Liftkort". They are free text, so new ones
// need no code.
// For one purchase, the first of these that says something decides: what the user set for just that purchase, the
// loan's terms (a payment is part interest, part amortization), what the user set for the shop, and keyword rules.
// Restaurants are divided by place instead of by keywords. Groceries are divided by what the receipts say (index.ts).
import { CASUAL, FINE } from "./categories";
import { toPath } from "./goods";
import { loanPlans } from "./loan";
import { norm } from "./parse";
import type { Db } from "./types";

const HOME = "Boende";
const DAY = 86_400_000;

const WORDS: Record<string, [string, string[]][]> = {
  [HOME]: [
    ["Försäkring", ["gjensidige", "forsakring", "hemforsakring", "trygg hansa", "folksam", "hedvig", "lansforsakringar"]],
    ["El", ["vattenfall", "ellevio", "eon", "e on", "fortum", "tibber"]],
    ["Bredband", ["bredband", "bahnhof", "telia", "tele2", "comhem", "ownit", "bredband2"]],
    ["Avgift", ["brf", "avgift", "hyra"]],
    ["Hem och inredning", ["ikea", "bauhaus", "hornbach", "jula", "clas ohlson"]],
  ],
};

/** Chains whose bank texts differ from one restaurant to the next. */
const PLACES: [RegExp, string][] = [
  [/^mcd[a-z]{4}/, "McDonald's"],
  [/^max ?burgers|^restaurang max( |$)/, "Max"],
  [/^burger king/, "Burger King"],
];

/** A readable name of a place from its bank text: "Zettle_*Corella" -> "Corella", "ANGELOSSTOCKHOLM" -> "Angelos". */
export function placeName(description: string): string {
  const known = PLACES.find(([re]) => re.test(norm(description)));
  if (known) return known[1];
  const name = description
    .split(" · ")[0]!
    .replace(/^\S+\s?\*\s*/, "")
    .replace(/\s+\d{4,}$/, "")
    .replace(/\s+AB$/i, "")
    .replace(/(.{4,}?)\s*stockh(olm)?$/i, "$1")
    .trim();
  if (!name) return description;
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s&-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : name;
}

export interface SubTx {
  id: number;
  account_id: string;
  date: string;
  amount: number;
  category: string;
  merchant: string;
  description: string;
}
interface Part {
  path: string[];
  amount: number;
}

/** Says for each purchase which parts it has. Most have one; without a subcategory the list is empty. */
export async function subcategories(db: Db): Promise<(t: SubTx) => Part[]> {
  const shops = new Map((await db.all<{ merchant: string; category: string; sub: string }>("select merchant, category, sub from merchant_subs")).map((r) => [`${r.category}|${r.merchant}`, r.sub]));
  const single = new Map((await db.all<{ transaction_id: number; category: string; sub: string }>("select transaction_id, category, sub from transaction_subs")).map((r) => [`${r.category}|${r.transaction_id}`, r.sub]));
  const loans = await loanPlans(db);
  const one = (t: SubTx, name: string) => (name ? [{ path: toPath(name), amount: t.amount }] : []);

  return (t) => {
    const own = single.get(`${t.category}|${t.id}`);
    if (own !== undefined) return one(t, own);
    if (t.category === HOME && t.amount < 0) {
      for (const { plan, terms } of loans) {
        if (plan.from_account !== t.account_id) continue;
        const amortization = (terms.filter((x) => x.from_date <= t.date).pop() ?? terms[0])?.amortization ?? 0;
        // Around the payment day, and more than the amortization but not by more than any interest would be.
        const day = Date.parse(t.date);
        const near = [-1, 0, 1].some((m) => {
          const d = new Date(day);
          const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m + 1, 0)).getUTCDate();
          return Math.abs(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, Math.min(plan.pay_day, last)) - day) <= 4 * DAY;
        });
        const interest = -t.amount - amortization;
        if (near && interest > 0 && interest <= (plan.start_amount * 0.1) / 12) {
          return [{ path: ["Ränta"], amount: -interest }, { path: ["Amortering"], amount: -amortization }].filter((p) => p.amount);
        }
      }
    }
    const shop = shops.get(`${t.category}|${t.merchant}`);
    if (shop !== undefined) return one(t, shop);
    if (t.category === CASUAL || t.category === FINE) return one(t, placeName(t.description));
    const padded = ` ${norm(t.description)} `;
    return one(t, WORDS[t.category]?.find(([, words]) => words.some((w) => padded.includes(` ${w} `)))?.[0] ?? "");
  };
}

/** A part of a category, divided further to any depth. */
export interface Node {
  name: string;
  amount: number;
  parts?: Node[];
  /** The name on the receipt, for a grocery item. */
  item?: string;
}
export const REST = "Ej uppdelat";
export const ESTIMATED = "Uppskattat, utan kvitto";

/** Builds the levels from paths, largest first. What stops at a level where others go on is listed last as the rest. */
export function tree(rows: (Part & { item?: string })[]): Node[] {
  const groups = new Map<string, (Part & { item?: string })[]>();
  for (const r of rows) {
    const [first, ...path] = r.path;
    if (first === undefined) continue;
    groups.set(first, [...(groups.get(first) ?? []), { ...r, path }]);
  }
  return [...groups]
    .map(([name, inside]): Node => {
      const amount = inside.reduce((s, r) => s + r.amount, 0);
      const parts = tree(inside);
      if (!parts.length) return inside[0]!.item ? { name, amount, item: inside[0]!.item } : { name, amount };
      const rest = amount - parts.reduce((s, p) => s + p.amount, 0);
      return { name, amount, parts: rest ? [...parts, { name: REST, amount: rest }] : parts };
    })
    .sort((a, b) => Number(a.name === ESTIMATED) - Number(b.name === ESTIMATED) || b.amount - a.amount);
}

/** Spending per category with its parts. What has no subcategory is listed last, if anything else has one. */
export function split(rows: SubTx[], partsOf: (t: SubTx) => Part[]): Map<string, Node[]> {
  const paths = new Map<string, Part[]>();
  const totals = new Map<string, number>();
  for (const t of rows) {
    totals.set(t.category, (totals.get(t.category) ?? 0) - t.amount);
    paths.set(t.category, [...(paths.get(t.category) ?? []), ...partsOf(t).map((p) => ({ path: p.path, amount: -p.amount }))]);
  }
  const out = new Map<string, Node[]>();
  for (const [category, list] of paths) {
    const parts = tree(list);
    if (!parts.length) continue;
    const rest = totals.get(category)! - parts.reduce((s, p) => s + p.amount, 0);
    out.set(category, rest ? [...parts, { name: REST, amount: rest }] : parts);
  }
  return out;
}
