export interface Db {
  run(sql: string, params?: unknown[]): Promise<{ changes: number; lastInsertRowid: number }>;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
}
export interface Ctx {
  me: { handle: string; name: string; db: Db } | null;
  service: { name: string } | null;
  shared: { db: Db };
  app: { name: string; slug: string; owner: string; version: number };
}
/** What the platform passes to onFile. */
export interface IncomingFile {
  id: string;
  name: string;
  kind: "text" | "image" | "pdf";
  receivedAt: string;
  text: string | null;
  data: unknown;
}
export type AccountKind = "bank" | "savings" | "isk" | "home" | "loan";
/** Amounts are always whole öre, never floats. */
export interface TxRow {
  date: string;
  amount: number;
  description: string;
}
export interface ReceiptItem {
  name: string;
  quantity: number | null;
  amount: number;
  category: string;
}
export interface Receipt {
  store: string;
  date: string | null;
  time: string | null;
  total: number | null;
  items: ReceiptItem[];
}
/** Something read from a screenshot (or a file without an account) that the user confirms before it counts. */
export interface Draft {
  note: string;
  date: string;
  receipt: Receipt | null;
  accounts: { name: string; digits: string | null; balance: number; kind: AccountKind }[];
  transactions: { account: string | null; date: string | null; description: string; amount: number }[];
  holdings: { name: string; quantity: number | null; value: number | null }[];
}
