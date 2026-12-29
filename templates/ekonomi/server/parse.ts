// Reading amounts, dates and CSV exports. Pure functions: no database.
import type { TxRow } from "./types";

/** Lowercase words without accents or punctuation: "Hemköp, UPPSALA 12" -> "hemkop uppsala 12". */
export function norm(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Parses "1 234,56", "-1234.56", "1.234,56 kr" to öre. Null when it is not a number. */
export function toOre(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw * 100) : null;
  let s = String(raw ?? "").replace(/[\s\u00a0\u202f]/g, "").replace(/[−–]/g, "-").replace(/(kr|sek|:-)$/i, "");
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma > dot) s = s.replace(/\./g, "").replace(",", ".");
  else if (comma >= 0) s = s.replace(/,/g, "");
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function toNumber(raw: unknown): number | null {
  const s = String(raw ?? "").replace(/[\s\u00a0\u202f]/g, "").replace(/[−–]/g, "-").replace(",", ".");
  return /^[+-]?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

/** ISO date from 2026-12-03, 20261203, 03/12/2026 or 3.12.2026. Null when it is not a real date. */
export function toDate(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:[T ].*)?$/);
  let iso = m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  if (!iso) {
    m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
    if (m) iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  }
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Splits delimited text into rows, honouring "quoted; values" and doubled quotes. */
export function splitCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim())) rows.push(row.map((c) => c.trim()));
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  endRow();
  return rows;
}

// Column names in exports from Swedish banks and Avanza, normalized with norm(). The first match wins.
const COLUMNS = {
  date: ["bokforingsdag", "bokfdag", "bokf datum", "bokforingsdatum", "bokford", "datum", "transaktionsdag", "transaktionsdatum", "date", "booking date"],
  amount: ["belopp", "belopp sek", "amount"],
  balance: ["bokfort saldo", "saldo", "balance"],
  clearing: ["clearingnummer", "clnr", "clearing"],
  number: ["kontonummer", "kontonr"],
  product: ["produkt", "kontonamn"],
  account: ["konto"],
  tradeType: ["typ av transaktion"],
  security: ["vardepapper beskrivning", "vardepapper", "namn"],
  quantity: ["antal", "volym"],
  price: ["kurs"],
  fee: ["courtage", "courtage sek"],
  value: ["marknadsvarde", "marknadsvarde sek", "varde"],
  cost: ["gav sek", "gav"],
  isin: ["isin"],
} as const;
const TEXT_COLUMNS = ["referens", "beskrivning", "text", "transaktion", "meddelande", "mottagare", "rubrik", "titel", "reference", "description"];
type Column = keyof typeof COLUMNS;

interface Table {
  cols: Partial<Record<Column, number>>;
  text: number[];
  rows: string[][];
  /** Digits of the account number when a line above the header names it (Skandia: "Kontonummer;9159-123.456-7"). */
  accountNumber: string | null;
}

/** Finds the header row (banks put a title line first) and the delimiter that explains it best. */
function readTable(text: string): Table | null {
  const clean = text.replace(/^\ufeff/, "");
  const known = new Set<string>([...Object.values(COLUMNS).flat(), ...TEXT_COLUMNS]);
  let best: { rows: string[][]; at: number; hits: number } | null = null;
  for (const delimiter of [";", ",", "\t"]) {
    const rows = splitCsv(clean, delimiter);
    for (let at = 0; at < Math.min(rows.length, 12); at++) {
      const hits = rows[at]!.filter((c) => known.has(norm(c))).length;
      if (hits >= 3 && hits > (best?.hits ?? 0)) best = { rows, at, hits };
    }
  }
  if (!best) return null;
  const header = best.rows[best.at]!.map(norm);
  const cols: Table["cols"] = {};
  for (const [col, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) {
        cols[col] = i;
        break;
      }
    }
  }
  const text2 = TEXT_COLUMNS.map((n) => header.indexOf(n)).filter((i) => i >= 0);
  const named = best.rows.slice(0, best.at).find((r) => (COLUMNS.number as readonly string[]).includes(norm(r[0] ?? "")));
  return { cols, text: text2, rows: best.rows.slice(best.at + 1), accountNumber: (named?.[1] ?? "").replace(/\D/g, "") || null };
}

export interface Trade {
  account: string;
  date: string;
  type: string;
  name: string;
  isin: string | null;
  quantity: number | null;
  price: number | null;
  amount: number | null;
  fee: number | null;
}
export interface Position {
  account: string;
  name: string;
  isin: string | null;
  quantity: number | null;
  value: number | null;
  cost: number | null;
}
export interface BankAccountRows {
  /** Digits of clearing and account number; null when the file does not say which account it is. */
  number: string | null;
  name: string;
  rows: TxRow[];
  /** End-of-day balances. */
  balances: { date: string; amount: number }[];
}
export type ParsedCsv =
  | { type: "bank"; accounts: BankAccountRows[]; skipped: number }
  | { type: "trades"; trades: Trade[]; skipped: number }
  | { type: "positions"; positions: Position[]; skipped: number };

/** Reads a CSV export. Throws an Error whose message is shown to the user. */
export function parseCsv(text: string): ParsedCsv {
  const t = readTable(text);
  if (!t) throw new Error("Jag känner inte igen kolumnerna i filen. Den behöver minst datum, belopp och en text, som i Swedbanks eller Avanzas CSV-export.");
  const { cols } = t;
  const cell = (r: string[], c: Column) => (cols[c] === undefined ? "" : (r[cols[c]!] ?? ""));
  let skipped = 0;

  if (cols.tradeType !== undefined && cols.date !== undefined) {
    const trades: Trade[] = [];
    for (const r of t.rows) {
      const date = toDate(cell(r, "date"));
      if (!date) {
        skipped++;
        continue;
      }
      trades.push({
        account: cell(r, "account") || cell(r, "number") || "Avanza",
        date,
        type: cell(r, "tradeType"),
        name: cell(r, "security"),
        isin: cell(r, "isin").replace(/^-$/, "") || null,
        quantity: toNumber(cell(r, "quantity")),
        price: toNumber(cell(r, "price")),
        amount: toOre(cell(r, "amount")),
        fee: toOre(cell(r, "fee")),
      });
    }
    if (!trades.length) throw new Error("Filen ser ut som en transaktionslista från Avanza men har inga läsbara rader.");
    return { type: "trades", trades, skipped };
  }

  if (cols.value !== undefined && cols.quantity !== undefined) {
    const positions: Position[] = [];
    for (const r of t.rows) {
      const name = cell(r, "security");
      const value = toOre(cell(r, "value"));
      if (!name || value === null) {
        skipped++;
        continue;
      }
      positions.push({ account: cell(r, "number") || cell(r, "account") || "Avanza", name, isin: cell(r, "isin") || null, quantity: toNumber(cell(r, "quantity")), value, cost: toOre(cell(r, "cost")) });
    }
    if (!positions.length) throw new Error("Filen ser ut som en innehavslista men har inga läsbara rader.");
    return { type: "positions", positions, skipped };
  }

  if (cols.date === undefined || cols.amount === undefined) throw new Error("Filen saknar en kolumn för datum eller belopp.");
  const byAccount = new Map<string, { number: string | null; name: string; rows: (TxRow & { balance: number | null })[] }>();
  for (const r of t.rows) {
    const date = toDate(cell(r, "date"));
    const amount = toOre(cell(r, "amount"));
    if (!date || amount === null) {
      skipped++;
      continue;
    }
    const number = `${cell(r, "clearing")}${cell(r, "number")}`.replace(/\D/g, "") || t.accountNumber;
    const name = cell(r, "product") || cell(r, "account");
    const key = number ?? name;
    let acc = byAccount.get(key);
    if (!acc) byAccount.set(key, (acc = { number, name, rows: [] }));
    const words = [...new Set(t.text.map((i) => (r[i] ?? "").replace(/\s+/g, " ").trim()).filter(Boolean))];
    acc.rows.push({ date, amount, description: words.join(" · ") || "Okänd", balance: toOre(cell(r, "balance")) });
  }
  if (!byAccount.size) throw new Error("Jag hittade kolumnerna men inga läsbara rader i filen.");
  return {
    type: "bank",
    skipped,
    accounts: [...byAccount.values()].map((a) => ({ number: a.number, name: a.name, rows: a.rows.map(({ balance: _b, ...tx }) => tx), balances: dayBalances(a.rows) })),
  };
}

/** The last balance of each day. Exports run newest or oldest first; the running balance tells which. */
function dayBalances(rows: (TxRow & { balance: number | null })[]): { date: string; amount: number }[] {
  if (!rows.length || rows.some((r) => r.balance === null)) return [];
  let newestFirst = 0;
  let oldestFirst = 0;
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i]!;
    const b = rows[i + 1]!;
    if (a.balance! - a.amount === b.balance) newestFirst++;
    if (b.balance! - b.amount === a.balance) oldestFirst++;
  }
  const newest = newestFirst === oldestFirst ? rows[0]!.date >= rows[rows.length - 1]!.date : newestFirst > oldestFirst;
  const out = new Map<string, number>();
  for (const r of newest ? [...rows].reverse() : rows) out.set(r.date, r.balance!);
  return [...out].map(([date, amount]) => ({ date, amount }));
}
