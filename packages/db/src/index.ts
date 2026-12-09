import { env } from "@cw/config";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index";

export * as schema from "./schema/index";
export * from "./schema/index";

export type Db = NodePgDatabase<typeof schema>;
/** A database handle or a transaction: domain functions accept either. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;

let pool: pg.Pool | undefined;
let instance: Db | undefined;

export function getPool(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
  return pool;
}

export function getDb(): Db {
  if (!instance) instance = drizzle(getPool(), { schema });
  return instance;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  instance = undefined;
}

export { migrate } from "./migrate";
