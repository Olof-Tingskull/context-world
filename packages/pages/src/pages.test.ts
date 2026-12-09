import { createShareLink, mkdir, share, writeText } from "@cw/fs";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { handlePagesRequest, readerPageUrl, resolveFsRef, rewriteHtml, signReaderToken, UNREACHABLE, verifyReaderToken } from "./index";

const ctx = (dir: string) => ({
  dir,
  url: (p: string) => (p.startsWith("/secret") ? null : `/__u/T${p}`),
  data: async (p: string) => (p === "/a/site/data.json" ? '{"msg":"</script><b>hi</b>"}' : null),
});

describe("fs: rewriting", () => {
  it("resolves absolute and relative references", () => {
    expect(resolveFsRef("fs:/a/b.js", "/x")).toBe("/a/b.js");
    expect(resolveFsRef("fs:b.js", "/a/site")).toBe("/a/site/b.js");
    expect(resolveFsRef("fs:../lib/c.js?v=2#x", "/a/site")).toBe("/a/lib/c.js");
    expect(resolveFsRef("fs:", "/a")).toBeNull();
  });

  it("rewrites attributes, srcset, css, import maps and inlines data blocks", async () => {
    const html = `<!doctype html><html><head>
<link rel="stylesheet" href="fs:style.css">
<style>body{background:url('fs:/a/img/bg.png')}</style>
<script type="importmap">{"imports":{"three":"https://esm.sh/three","lib":"fs:/a/lib/lib.js"}}</script>
<script type="application/json" id="d" src="fs:data.json"></script>
<script type="application/json" id="missing" src="fs:nope.json"></script>
<script type="module" src="fs:app.js?v=3"></script>
<script>const s = "fs:not-touched";</script>
</head><body>
<img src='fs:/a/img/x.png' srcset="fs:/a/img/x.png 1x, fs:/a/img/x2.png 2x" alt="fs: in text stays">
<a href=fs:/secret/plan.md>secret</a>
<div style="background-image:url(fs:bg2.png)"></div>
</body></html>`;
    const out = await rewriteHtml(html, ctx("/a/site"));
    expect(out).toContain('href="/__u/T/a/site/style.css"');
    expect(out).toContain("url('/__u/T/a/img/bg.png')");
    expect(out).toContain('"lib":"/__u/T/a/lib/lib.js"');
    expect(out).toContain('"three":"https://esm.sh/three"');
    expect(out).toContain('<script type="application/json" id="d" data-fs="/a/site/data.json">{"msg":"\\u003c/script>\\u003cb>hi\\u003c/b>"}</script>');
    expect(out).toContain('data-fs-error="not found or not readable here"');
    expect(out).toContain('src="/__u/T/a/site/app.js?v=3"');
    expect(out).toContain('const s = "fs:not-touched";');
    expect(out).toContain('src="/__u/T/a/img/x.png"');
    expect(out).toContain('srcset="/__u/T/a/img/x.png 1x, /__u/T/a/img/x2.png 2x"');
    expect(out).toContain('alt="fs: in text stays"');
    expect(out).toContain(`href="${UNREACHABLE}"`);
    expect(out).toContain(`style="background-image:url('/__u/T/a/site/bg2.png')"`);
  });
});

describe("reader tokens", () => {
  it("verifies signature, origin and expiry", () => {
    const t = signReaderToken("u1", "anna");
    const ok = verifyReaderToken(t);
    expect(ok.ok && ok.token.o).toBe("anna");
    expect(verifyReaderToken(t.slice(0, -2) + "xx").ok).toBe(false);
    const expired = verifyReaderToken(signReaderToken("u1", "anna", -1000));
    expect(expired).toEqual({ ok: false, expired: true });
  });
});

let anna: TestUser;
let bob: TestUser;

function get(handle: string, path: string) {
  return handlePagesRequest(new Request(`http://${handle}.pages.localhost:4100${path}`), handle);
}

function readerPath(readerId: string, path: string): { handle: string; path: string } {
  const url = new URL(readerPageUrl(readerId, path));
  return { handle: url.hostname.split(".")[0]!, path: url.pathname };
}

beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
  await mkdir(anna.actor, "/anna/site", "Anna's site", { via: "mcp" });
  await mkdir(anna.actor, "/anna/private", "Private", { via: "mcp" });
  await mkdir(bob.actor, "/bob/private", "Private", { via: "mcp" });
  await mkdir(bob.actor, "/bob/site", "Bob's site", { via: "mcp" });
  const w = (actor: TestUser, path: string, content: string) => writeText(actor.actor, path, content, "new", { via: "mcp", purpose: "test" });
  await w(anna, "/anna/site/index.html", '<html><head><link rel="stylesheet" href="fs:style.css"><script type="application/json" id="d" src="fs:data.json"></script></head><body><img src="fs:/bob/private/secret.png"><a href="fs:/system/schemas/app.json">schema</a></body></html>');
  await w(anna, "/anna/site/style.css", "body { color: red }");
  await w(anna, "/anna/site/data.json", '{"n": 42}');
  await w(anna, "/anna/site/single.html", "<p>single</p>");
  await w(anna, "/anna/private/diary.md", "dear diary");
  await w(bob, "/bob/private/secret.md", "bob's secret");
  await w(bob, "/bob/site/page.html", "<p>bob</p>");
  await share(anna.actor, "/anna/site", { type: "user", userId: bob.id }, "read");
});

describe("pages origin with reader tokens", () => {
  it("serves a page with inlined data and safe headers", async () => {
    const { handle, path } = readerPath(anna.id, "/anna/site/index.html");
    expect(handle).toBe("anna");
    const res = await get(handle, path);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-fs="/anna/site/data.json">{"n": 42}</script>');
    expect(html).toMatch(/href="\/__u\/[^/]+\/anna\/site\/style.css"/);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("frame-ancestors 'self' http://localhost:4000");
    expect(csp).toContain("https://esm.sh");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const css = await get(handle, path.replace("index.html", "style.css"));
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
  });

  it("serves folders through index.html, with a trailing slash", async () => {
    const { handle, path } = readerPath(anna.id, "/anna/site");
    const res = await get(handle, path);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${path}/`);
    expect((await get(handle, `${path}/`)).status).toBe(200);
  });

  it("only reaches files that both the reader and the page's author can read", async () => {
    // Bob reads Anna's shared page on Anna's origin.
    const { handle, path } = readerPath(bob.id, "/anna/site/index.html");
    expect(handle).toBe("anna");
    expect((await get(handle, path)).status).toBe(200);
    const prefix = path.slice(0, path.indexOf("/anna/"));
    // Bob's own private file is not reachable from Anna's origin (Anna cannot read it).
    expect((await get(handle, `${prefix}/bob/private/secret.md`)).status).toBe(404);
    // Anna's private file is not reachable for Bob.
    expect((await get(handle, `${prefix}/anna/private/diary.md`)).status).toBe(404);
    // /system is readable by both.
    expect((await get(handle, `${prefix}/system/schemas/app.json`)).status).toBe(200);
  });

  it("never runs another root's page on this origin", async () => {
    const { path } = readerPath(bob.id, "/bob/site/page.html");
    const t = path.split("/")[2];
    const res = await get("anna", `/__u/${t}/bob/site/page.html`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/api/page-session?path=%2Fbob%2Fsite%2Fpage.html");
  });

  it("sends expired or foreign tokens back to the main origin", async () => {
    const expired = signReaderToken(anna.id, "anna", -1);
    const res = await get("anna", `/__u/${expired}/anna/site/index.html`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/api/page-session");
    expect((await get("anna", "/__u/garbage/anna/site/index.html")).status).toBe(403);
    expect((await get("anna", "/")).status).toBe(404);
    expect((await handlePagesRequest(new Request("http://anna.pages.localhost:4100/__u/x/y", { method: "POST" }), "anna")).status).toBe(405);
  });
});

describe("pages origin with public links", () => {
  it("serves a linked folder without login and keeps references inside the link", async () => {
    const link = await createShareLink(anna.actor, "/anna/site", "read");
    const res = await get("anna", `/__s/${link.token}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`href="/__s/${link.token}/style.css"`);
    expect(html).toContain('{"n": 42}');
    expect(html).toContain(`src="${UNREACHABLE}"`);
    expect(html).toContain('href="/__sys/schemas/app.json"');
    expect((await get("anna", `/__s/${link.token}/style.css`)).status).toBe(200);
    // The URL parser resolves %2e%2e itself (the link token is then wrong); an encoded slash is rejected.
    expect((await get("anna", `/__s/${link.token}/%2e%2e/private/diary.md`)).status).toBe(404);
    expect((await get("anna", `/__s/${link.token}/..%2Fprivate%2Fdiary.md`)).status).toBe(400);
    // Wrong origin for the link.
    expect((await get("bob", `/__s/${link.token}/`)).status).toBe(404);
  });

  it("limits a link to a single file to that file", async () => {
    const link = await createShareLink(anna.actor, "/anna/site/single.html", "read");
    const res = await get("anna", `/__s/${link.token}/`);
    expect(res.headers.get("location")).toBe(`/__s/${link.token}/single.html`);
    expect((await get("anna", `/__s/${link.token}/single.html`)).status).toBe(200);
    expect((await get("anna", `/__s/${link.token}/style.css`)).status).toBe(404);
  });

  it("serves /system files to anyone, but runs system pages only on the system origin", async () => {
    expect((await get("anna", "/__sys/schemas/app.json")).status).toBe(200);
    expect((await get("anna", "/__sys/nope.json")).status).toBe(404);
  });
});
