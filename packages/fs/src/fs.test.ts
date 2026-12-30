import { beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import {
  anonymousActor,
  createShareLink,
  editText,
  FsError,
  grep,
  history,
  info,
  list,
  mkdir,
  move,
  normalizePath,
  readFile,
  remove,
  resolveShareLink,
  restore,
  revokeShareLink,
  search,
  share,
  systemActor,
  writeText,
} from "./index";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    if (err instanceof FsError) return err.code;
    throw err;
  }
}

let anna: TestUser;
let bob: TestUser;
let carl: TestUser;

beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
  carl = await createUser("carl");
});

describe("paths", () => {
  it("normalizes and rejects traversal", () => {
    expect(normalizePath("/anna//notes/")).toBe("/anna/notes");
    expect(normalizePath("fs:/anna/a.md")).toBe("/anna/a.md");
    expect(normalizePath("/anna/Café.md")).toBe("/anna/Café.md");
    expect(() => normalizePath("/anna/../bob")).toThrow(FsError);
    expect(() => normalizePath("anna/x")).toThrow(FsError);
  });
});

describe("user roots", () => {
  it("creates root, memory.md and appdata", async () => {
    const { entries } = await list(anna.actor, "/anna");
    const names = entries.map((e) => e.name).sort();
    expect(names).toEqual(["appdata", "dashboard.html", "memory.md"]);
    expect(entries.every((e) => e.access === "owner")).toBe(true);
  });
});

describe("owner: files and versions", () => {
  it("writes, reads, edits with expectedVersion", async () => {
    await mkdir(anna.actor, "/anna/notes", "Anna's notes", { via: "mcp" });
    const w = await writeText(anna.actor, "/anna/notes/a.md", "hello world\n", "new", { via: "mcp", purpose: "Test note" });
    expect(w.version).toBe(1);
    expect(w.created).toBe(true);
    const r = await readFile(anna.actor, "/anna/notes/a.md");
    expect(r.text).toBe("hello world\n");
    expect(r.purpose).toBe("Test note");

    // identical content: no new version
    const same = await writeText(anna.actor, "/anna/notes/a.md", "hello world\n", 1, { via: "mcp" });
    expect(same.changed).toBe(false);
    expect(same.version).toBe(1);

    const e = await editText(anna.actor, "/anna/notes/a.md", "world", "there", 1, { via: "mcp" });
    expect(e.version).toBe(2);
    expect((await readFile(anna.actor, "/anna/notes/a.md")).text).toBe("hello there\n");
    expect((await readFile(anna.actor, "/anna/notes/a.md", { version: 1 })).text).toBe("hello world\n");
    const h = await history(anna.actor, "/anna/notes/a.md");
    expect(h.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(h.versions[0]!.purpose).toBe("Test note");
  });

  it("returns CONFLICT with current content on a stale version", async () => {
    try {
      await writeText(anna.actor, "/anna/notes/a.md", "stale", 1, { via: "mcp" });
      throw new Error("expected conflict");
    } catch (err) {
      expect(err).toBeInstanceOf(FsError);
      const fe = err as FsError;
      expect(fe.code).toBe("CONFLICT");
      expect(fe.details?.currentVersion).toBe(2);
      expect(fe.details?.currentContent).toBe("hello there\n");
    }
    expect(await code(writeText(anna.actor, "/anna/notes/a.md", "x", "new", { via: "mcp", purpose: "p" }))).toBe("CONFLICT");
    expect(await code(writeText(anna.actor, "/anna/notes/missing.md", "x", 3, { via: "mcp" }))).toBe("NOT_FOUND");
  });

  it("requires purpose for new files and folders, and an existing parent", async () => {
    expect(await code(writeText(anna.actor, "/anna/notes/b.md", "x", "new", { via: "mcp" }))).toBe("INVALID");
    expect(await code(mkdir(anna.actor, "/anna/empty", "", { via: "mcp" }))).toBe("INVALID");
    expect(await code(writeText(anna.actor, "/anna/nope/b.md", "x", "new", { via: "mcp", purpose: "p" }))).toBe("NOT_FOUND");
  });

  it("names are unique per folder, case-insensitive", async () => {
    expect(await code(writeText(anna.actor, "/anna/notes/A.md", "x", "new", { via: "mcp", purpose: "p" }))).toBe("CONFLICT");
  });

  it("moves rewrite the subtree and remove/restore works", async () => {
    await mkdir(anna.actor, "/anna/proj", "Project", { via: "mcp" });
    await mkdir(anna.actor, "/anna/proj/sub", "Sub", { via: "mcp" });
    await writeText(anna.actor, "/anna/proj/sub/x.md", "deep", "new", { via: "mcp", purpose: "deep file" });
    await move(anna.actor, "/anna/proj", "/anna/notes/project", { via: "mcp" });
    expect((await readFile(anna.actor, "/anna/notes/project/sub/x.md")).text).toBe("deep");
    expect(await code(readFile(anna.actor, "/anna/proj/sub/x.md"))).toBe("NOT_FOUND");
    expect(await code(move(anna.actor, "/anna/notes", "/anna/notes/project/inside", { via: "mcp" }))).toBe("INVALID");

    await remove(anna.actor, "/anna/notes/project", { via: "mcp" });
    expect(await code(readFile(anna.actor, "/anna/notes/project/sub/x.md"))).toBe("NOT_FOUND");
    await restore(anna.actor, "/anna/notes/project", { via: "mcp" });
    expect((await readFile(anna.actor, "/anna/notes/project/sub/x.md")).text).toBe("deep");
    expect(await code(remove(anna.actor, "/anna", { via: "mcp" }))).toBe("INVALID");
  });
});

describe("permissions", () => {
  beforeAll(async () => {
    await mkdir(anna.actor, "/anna/private", "Private stuff", { via: "mcp" });
    await writeText(anna.actor, "/anna/private/diary.md", "secret diary", "new", { via: "mcp", purpose: "Diary" });
    await mkdir(anna.actor, "/anna/shared", "Shared with Bob", { via: "mcp" });
    await writeText(anna.actor, "/anna/shared/plan.md", "the plan", "new", { via: "mcp", purpose: "Plan" });
    await share(anna.actor, "/anna/shared", { type: "user", userId: bob.id }, "read");
    await mkdir(anna.actor, "/anna/pub", "Public to all users", { via: "mcp" });
    await writeText(anna.actor, "/anna/pub/hello.md", "hello everyone", "new", { via: "mcp", purpose: "Hello" });
    await share(anna.actor, "/anna/pub", { type: "everyone" }, "read");
    await mkdir(anna.actor, "/anna/pub/bobonly", "Only Bob", { via: "mcp" });
    await writeText(anna.actor, "/anna/pub/bobonly/b.md", "for bob", "new", { via: "mcp", purpose: "For Bob" });
    await share(anna.actor, "/anna/pub/bobonly", { type: "user", userId: bob.id }, "write");
  });

  it("owner has full access to the subtree", async () => {
    expect(await code(readFile(anna.actor, "/anna/private/diary.md"))).toBe("OK");
    expect(await code(writeText(anna.actor, "/anna/pub/bobonly/b.md", "changed by anna", 1, { via: "mcp" }))).toBe("OK");
  });

  it("no ACL means no access", async () => {
    expect(await code(readFile(bob.actor, "/anna/private/diary.md"))).toBe("NOT_FOUND");
    expect(await code(list(bob.actor, "/anna/private"))).toBe("NOT_FOUND");
  });

  it("shared read: can read, cannot write or share", async () => {
    expect((await readFile(bob.actor, "/anna/shared/plan.md")).text).toBe("the plan");
    expect(await code(writeText(bob.actor, "/anna/shared/plan.md", "hacked", 1, { via: "mcp" }))).toBe("FORBIDDEN");
    expect(await code(share(bob.actor, "/anna/shared", { type: "user", userId: carl.id }, "read"))).toBe("FORBIDDEN");
    expect(await code(readFile(carl.actor, "/anna/shared/plan.md"))).toBe("NOT_FOUND");
  });

  it("everyone means all logged-in users, not anonymous", async () => {
    expect((await readFile(carl.actor, "/anna/pub/hello.md")).text).toBe("hello everyone");
    expect(await code(readFile(anonymousActor, "/anna/pub/hello.md"))).toBe("NOT_FOUND");
  });

  it("the nearest node with ACL rows decides", async () => {
    expect(await code(readFile(carl.actor, "/anna/pub/bobonly/b.md"))).toBe("NOT_FOUND");
    expect(await code(readFile(bob.actor, "/anna/pub/bobonly/b.md"))).toBe("OK");
    expect(await code(writeText(bob.actor, "/anna/pub/bobonly/b.md", "bob was here", 2, { via: "mcp" }))).toBe("OK");
    expect(await code(writeText(bob.actor, "/anna/pub/hello.md", "nope", 1, { via: "mcp" }))).toBe("FORBIDDEN");
  });

  it("lists traversable folders with only the visible children", async () => {
    const root = await list(bob.actor, "/");
    const top = Object.fromEntries(root.entries.map((e) => [e.name, e.access]));
    expect(top.bob).toBe("owner");
    expect(top.anna).toBe("none");
    expect(top.system).toBe("read");
    expect(top.carl).toBeUndefined();

    const annaList = await list(bob.actor, "/anna");
    expect(annaList.entries.map((e) => e.name).sort()).toEqual(["pub", "shared"]);

    const carlView = await list(carl.actor, "/anna", 2);
    const pub = carlView.entries.find((e) => e.name === "pub")!;
    expect(pub.children!.map((c) => c.name)).toEqual(["hello.md"]);
  });

  it("locked system content can be read but not changed", async () => {
    expect(await code(readFile(bob.actor, "/system/schemas/app.json"))).toBe("OK");
    expect(await code(writeText(bob.actor, "/system/schemas/app.json", "{}", 1, { via: "mcp" }))).toBe("FORBIDDEN");
    // Even an explicit write grant cannot unlock it.
    await share(systemActor, "/system/docs", { type: "user", userId: bob.id }, "write");
    expect(await code(writeText(bob.actor, "/system/docs/x.md", "x", "new", { via: "mcp", purpose: "p" }))).toBe("LOCKED");
    expect(await code(mkdir(bob.actor, "/top-level", "nope", { via: "mcp" }))).toBe("FORBIDDEN");
  });

  it("use grants app use but not reading files", async () => {
    await mkdir(anna.actor, "/anna/apps", "Anna's apps", { via: "mcp" });
    await mkdir(anna.actor, "/anna/apps/guest", "A guestbook", { via: "mcp" });
    await writeText(anna.actor, "/anna/apps/guest/app.json", JSON.stringify({ $schema: "sys:app@1", name: "Guest" }), "new", {
      via: "mcp",
      purpose: "Manifest",
    });
    await share(anna.actor, "/anna/apps/guest", { type: "user", userId: carl.id }, "use");
    const i = await info(carl.actor, "/anna/apps/guest");
    expect(i.access).toBe("use");
    expect(await code(readFile(carl.actor, "/anna/apps/guest/app.json"))).toBe("FORBIDDEN");
    expect(await code(list(carl.actor, "/anna/apps/guest"))).toBe("FORBIDDEN");
    const apps = await list(carl.actor, "/anna/apps");
    expect(apps.entries.map((e) => [e.name, e.access])).toEqual([["guest", "use"]]);
  });

  it("public links give read access to a subtree without login", async () => {
    await mkdir(anna.actor, "/anna/site", "A small site", { via: "mcp" });
    await writeText(anna.actor, "/anna/site/index.html", "<h1>Hi</h1>", "new", { via: "mcp", purpose: "Home page" });
    const link = await createShareLink(anna.actor, "/anna/site");
    const resolved = await resolveShareLink(link.token);
    expect(resolved).not.toBeNull();
    expect((await readFile(resolved!.actor, "/anna/site/index.html")).text).toBe("<h1>Hi</h1>");
    expect(await code(readFile(resolved!.actor, "/anna/private/diary.md"))).toBe("NOT_FOUND");
    expect(await code(writeText(resolved!.actor, "/anna/site/index.html", "x", 1, { via: "web" }))).toBe("FORBIDDEN");
    await revokeShareLink(anna.actor, link.id);
    expect(await resolveShareLink(link.token)).toBeNull();
    expect(await code(createShareLink(bob.actor, "/anna/shared"))).toBe("FORBIDDEN");
  });
});

describe("schemas", () => {
  it("validates files against user schemas and app manifests", async () => {
    await mkdir(anna.actor, "/anna/schemas", "My schemas", { via: "mcp" });
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["title", "minutes"],
      properties: { title: { type: "string" }, minutes: { type: "integer", minimum: 1 } },
    };
    await writeText(anna.actor, "/anna/schemas/recipe.json", JSON.stringify(schema), "new", { via: "mcp", purpose: "Recipe schema" });
    expect((await info(anna.actor, "/anna/schemas/recipe.json")).schema).toBe("/system/schemas/schema.json");

    const ok = await writeText(
      anna.actor,
      "/anna/notes/pancakes.json",
      JSON.stringify({ $schema: "/anna/schemas/recipe.json", title: "Pancakes", minutes: 20 }),
      "new",
      { via: "mcp", purpose: "Recipe" },
    );
    expect(ok.node.schemaId).not.toBeNull();
    try {
      await writeText(anna.actor, "/anna/notes/bad.json", JSON.stringify({ $schema: "/anna/schemas/recipe.json", minutes: 0 }), "new", {
        via: "mcp",
        purpose: "Bad recipe",
      });
      throw new Error("expected schema error");
    } catch (err) {
      expect((err as FsError).code).toBe("SCHEMA_INVALID");
      expect((err as FsError).message).toContain("title");
      expect((err as FsError).message).toContain("minutes");
    }
    expect(
      await code(writeText(anna.actor, "/anna/notes/badschema.json", JSON.stringify({ $schema: "https://json-schema.org/draft/2020-12/schema", type: 5 }), "new", { via: "mcp", purpose: "x" })),
    ).toBe("SCHEMA_INVALID");
    expect(
      await code(writeText(anna.actor, "/anna/notes/app-bad.json", JSON.stringify({ $schema: "sys:app@1" }), "new", { via: "mcp", purpose: "x" })),
    ).toBe("SCHEMA_INVALID");
    // The meta-schema points to itself.
    const meta = await info(anna.actor, "/system/schemas/schema.json");
    expect(meta.node.schemaId).toBe(meta.node.id);
  });
});

describe("special files", () => {
  it("memory.md and dashboard.html can be edited but not removed or moved", async () => {
    for (const name of ["memory.md", "dashboard.html"]) {
      const path = `/anna/${name}`;
      expect(await code(remove(anna.actor, path, { via: "mcp" }))).toBe("INVALID");
      expect(await code(move(anna.actor, path, `/anna/notes/${name}`, { via: "mcp" }))).toBe("INVALID");
      const { node } = await info(anna.actor, path);
      await writeText(anna.actor, path, "<p>mine</p>", node.version!, { via: "mcp" });
    }
    // The same name elsewhere is an ordinary file.
    await writeText(anna.actor, "/anna/notes/dashboard.html", "<p>x</p>", "new", { via: "mcp", purpose: "x" });
    await remove(anna.actor, "/anna/notes/dashboard.html", { via: "mcp" });
  });
});

describe("search and grep", () => {
  it("finds readable content only", async () => {
    await writeText(anna.actor, "/anna/private/kvitto.md", "Kvitto från Ica: mjölk och smörgåsar", "new", { via: "mcp", purpose: "Receipt" });
    await writeText(anna.actor, "/anna/pub/cats.md", "Cats are running around the garden", "new", { via: "mcp", purpose: "Cats" });

    const annaHits = await search(anna.actor, "smörgås");
    expect(annaHits.map((h) => h.path)).toContain("/anna/private/kvitto.md");
    expect(annaHits[0]!.snippet).toContain("«");
    // accent-insensitive and stemmed
    expect((await search(anna.actor, "smorgasar")).map((h) => h.path)).toContain("/anna/private/kvitto.md");
    expect((await search(carl.actor, "run")).map((h) => h.path)).toContain("/anna/pub/cats.md");
    expect((await search(carl.actor, "smörgås")).length).toBe(0);

    const g = await grep(bob.actor, "plan");
    expect(g.hits.map((h) => h.path)).toContain("/anna/shared/plan.md");
    expect((await grep(carl.actor, "secret")).hits.length).toBe(0);
    expect((await grep(anna.actor, "^secret", { regex: true })).hits[0]?.path).toBe("/anna/private/diary.md");
  });

  it("falls back to any word, ranks all-word matches first and matches names", async () => {
    await writeText(anna.actor, "/anna/private/fika.md", "Kanelbulle och kaffe på Kafé Linden", "new", { via: "mcp", purpose: "Fika notes" });
    await writeText(anna.actor, "/anna/private/te.md", "Grönt te och en kanelbulle", "new", { via: "mcp", purpose: "Tea" });
    // "kvitto" is only in the other file's name: no file has all words, so any word counts.
    const hits = (await search(anna.actor, "Linden kvitto")).map((h) => h.path);
    expect(hits).toContain("/anna/private/fika.md");
    expect(hits).toContain("/anna/private/kvitto.md");
    // Both words in one file beat one word.
    const both = (await search(anna.actor, "kanelbulle kaffe")).map((h) => h.path);
    expect(both[0]).toBe("/anna/private/fika.md");
    expect(both).toContain("/anna/private/te.md");
  });
});

describe("sharing, as the owner sees it", () => {
  const entry = async (path: string) => (await list(anna.actor, path.slice(0, path.lastIndexOf("/")))).entries.find((e) => e.path === path);

  it("says nothing about what only the owner reaches", async () => {
    await mkdir(anna.actor, "/anna/open", "Test", { via: "web" });
    await mkdir(anna.actor, "/anna/open/deep", "Test", { via: "web" });
    await writeText(anna.actor, "/anna/open/deep/a.md", "a", "new", { via: "web", purpose: "Test" });
    expect((await entry("/anna/open"))?.sharing).toBeUndefined();
    expect((await info(anna.actor, "/anna/open")).sharing).toBeUndefined();
  });

  it("tells shared from public, and where it is set", async () => {
    await share(anna.actor, "/anna/open", { type: "user", userId: bob.id }, "read");
    expect((await entry("/anna/open"))?.sharing).toEqual({ level: "shared", own: true, from: "/anna/open", everyone: false, people: 1 });
    expect((await entry("/anna/open/deep/a.md"))?.sharing).toMatchObject({ level: "shared", own: false, from: "/anna/open" });

    const link = await createShareLink(anna.actor, "/anna/open/deep");
    expect((await entry("/anna/open"))?.sharing?.level).toBe("shared");
    expect((await entry("/anna/open/deep"))?.sharing).toMatchObject({ level: "public", own: true, from: "/anna/open/deep", people: 1 });
    expect((await info(anna.actor, "/anna/open/deep/a.md")).sharing).toMatchObject({ level: "public", own: false, from: "/anna/open/deep" });

    await revokeShareLink(anna.actor, link.id);
    expect((await entry("/anna/open/deep"))?.sharing).toMatchObject({ level: "shared", own: false });
  });

  it("does not count a link that has expired, and tells only the owner", async () => {
    await createShareLink(anna.actor, "/anna/open/deep", "read", { expiresAt: new Date(Date.now() - 1000) });
    expect((await entry("/anna/open/deep"))?.sharing?.level).toBe("shared");
    const seen = (await list(bob.actor, "/anna/open")).entries[0];
    expect(seen?.access).toBe("read");
    expect(seen?.sharing).toBeUndefined();
    expect((await info(bob.actor, "/anna/open")).sharing).toBeUndefined();
  });
});
