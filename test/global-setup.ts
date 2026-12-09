import pg from "pg";

const TEST_DB = "postgres://cw:cw@127.0.0.1:5442/cw_test";

/** Recreates the test database from scratch and applies migrations once per test run. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: "postgres://cw:cw@127.0.0.1:5442/postgres" });
  await admin.connect();
  await admin.query("drop database if exists cw_test with (force)");
  await admin.query("create database cw_test");
  await admin.end();
  const { migrate } = await import("../packages/db/src/migrate");
  await migrate(TEST_DB);
}
