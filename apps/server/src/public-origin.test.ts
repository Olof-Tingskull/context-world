import { execFileSync } from "node:child_process";
import path from "node:path";
import { linkGithubAccount } from "@cw/auth";
import { originKind, repoRoot } from "@cw/config";
import { accounts, getDb } from "@cw/db";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { mainApp } from "./main";

describe("originKind", () => {
  it("separates the origins on local domains", () => {
    const cfg = { PUBLIC_URL: "http://localhost:4000", PAGES_DOMAIN: "pages.localhost:4100", APPS_DOMAIN: "apps.localhost:4100" };
    expect(originKind("localhost:4100", cfg)).toBe("main");
    expect(originKind("ann.pages.localhost:4100", cfg)).toBe("pages");
    expect(originKind("poll--ann.apps.localhost:4100", cfg)).toBe("apps");
  });

  it("separates them when all share one domain", () => {
    const cfg = { PUBLIC_URL: "https://world.example.com", PAGES_DOMAIN: "example.com", APPS_DOMAIN: "example.com" };
    expect(originKind("world.example.com", cfg)).toBe("main");
    expect(originKind("Ann.example.com", cfg)).toBe("pages");
    expect(originKind("poll--ann.example.com", cfg)).toBe("apps");
    expect(originKind("127.0.0.1:4100", cfg)).toBe("main");
    expect(originKind("evilexample.com", cfg)).toBe("main");
  });
});

describe("a public address", () => {
  const settings = (extra: Record<string, string>) =>
    JSON.parse(
      execFileSync(path.join(repoRoot, "node_modules/.bin/tsx"), ["--input-type=module", "-e", 'import { env } from "@cw/config"; console.log(JSON.stringify([env.AUTH_DEV_LOGIN, env.AUTH_SIGNUP]))'], {
        cwd: path.join(repoRoot, "apps/server"),
        env: { ...process.env, AUTH_DEV_LOGIN: "1", AUTH_SIGNUP: "", ...extra },
        encoding: "utf8",
      }),
    );
  it("never has the password-less login and keeps registration closed", () => {
    expect(settings({ PUBLIC_URL: "http://localhost:4000" })).toEqual([true, true]);
    expect(settings({ PUBLIC_URL: "https://world.example.com" })).toEqual([false, false]);
    expect(settings({ PUBLIC_URL: "https://world.example.com", AUTH_SIGNUP: "1" })).toEqual([false, true]);
  });
});

describe("writes from other sites", () => {
  const post = (origin?: string) =>
    mainApp.request("/api/fs/mkdir", { method: "POST", headers: { "content-type": "text/plain", ...(origin ? { origin } : {}) }, body: "{}" });
  it("are refused before anything else, while the web app gets through", async () => {
    const other = await post("http://ann.pages.localhost:4100");
    expect(other.status).toBe(403);
    expect(((await other.json()) as { error: { message: string } }).error.message).toMatch(/another site/);
    const own = (await (await post("http://localhost:4000")).json()) as { error: { message: string } };
    expect(own.error.message).toMatch(/Log in/);
  });
});

describe("linkGithubAccount", () => {
  let ann: TestUser;
  beforeAll(async () => {
    await resetWorld();
    ann = await createUser("ann");
    await createUser("bob");
  });

  it("links by id, once, and never moves an account to someone else", async () => {
    await linkGithubAccount("ann", "123");
    await linkGithubAccount("ann", "123");
    await linkGithubAccount("ann", "456");
    const rows = await getDb().select().from(accounts);
    expect(rows.map((r) => [r.userId, r.providerId, r.accountId])).toEqual([[ann.id, "github", "456"]]);
    await expect(linkGithubAccount("bob", "456")).rejects.toThrow(/another user/);
    await expect(linkGithubAccount("ann", "olof")).rejects.toThrow(/number/);
    await expect(linkGithubAccount("nobody", "9")).rejects.toThrow(/No user/);
  });
});
