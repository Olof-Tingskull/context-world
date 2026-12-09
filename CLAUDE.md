# context-world

A shared, hierarchical file system on a server, built for AI agents to navigate (over MCP) and for people to build things in (pages and apps). One global tree; every user owns a root `/<handle>`. Public is a permission, not a place.

All code, comments, docs and commit messages are in English.

## Layout

- `apps/server` – Hono. Routes by Host: main origin (`/api`, `/auth`, `/mcp`, `/.well-known`), pages origin (`*.pages.localhost`), app origins (`*.apps.localhost`). Also the internal host API for the runner on `127.0.0.1:INTERNAL_PORT`.
- `apps/worker` – job queue consumer (Postgres `jobs`, `FOR UPDATE SKIP LOCKED`): extraction, vision, purposes, app reconciles.
- `apps/runner` – runs app server code in QuickJS. Has no database or bucket credentials (never import `@cw/config` there).
- `apps/web` – Next.js + Tailwind. The main origin; proxies `/api`, `/auth`, `/mcp`, `/.well-known` to the server.
- `packages/*` – domain logic. Apps are thin adapters.
  - `config` env (zod), `db` Drizzle schema + migrations, `storage` S3 bucket, `fs` the file system (paths, permissions, versions, schemas, search, sharing), `auth` Better Auth + handles, `jobs` queue, `ai` OpenAI wrapper + spend log, `extract` PDF/image/purpose jobs, `sqlite` SQLite data files, `mcp` shared operations + MCP tools, `controllers` reconcile loop + app controller, `apps` app calls/sessions/host API, `pages` HTML `fs:` resolution + CSP.
- `system/` – mirrored into `/system` at server start (built-in schemas, docs for agents, examples). Edit files here, not in the tree.

## Core rules

- **Each table is owned by exactly one package** (see the header comment in `packages/db/src/schema/*.ts`). Other packages call that package's API. Exception: test helpers in `test/`.
- Domain functions take an `Actor` (`user`, `system`, `link`, `anonymous`) and check permissions themselves. Functions in `@cw/fs` `internal` skip checks and are for system processes only.
- Errors are written for AI agents: say what went wrong and what to do next (`FsError` with a code). CONFLICT carries the current content.
- Zod schemas for inputs live in `@cw/mcp` (`schemas.ts`) and are shared by REST and MCP; both call `@cw/mcp` `ops`.
- MCP calls never make model calls. Only the worker calls OpenAI (cheap model), and every call is logged in `model_calls`.
- App code never runs in the server process, never gets credentials, and reaches the server only through the internal host API with a short-lived scoped token.
- Pages and apps each get their own origin with CSP headers. The main origin is never framed (`frame-ancestors 'none'`). Raw originals are served with `nosniff`, and as attachments except images and PDFs.
- Only system schemas (`/system/schemas/*`) have controllers. Controllers are idempotent; all controlled nodes are reconciled on worker start.
- Never commit `.env`. `.env.example` lists every variable.

## Permissions (implemented in `packages/fs/src/access.ts`)

1. Owner of the node or any ancestor: full access (and sharing).
2. Otherwise the nearest node upward that has ACL rows decides (rows for other principals still decide: they mean "no"). None: no access.
3. ACL principals: `user` or `everyone` (all logged-in users). Public links (`share_links`) give read (or use, for apps) to a subtree without login.
4. Locked nodes in the chain can only be changed by their own owner (`/system` is locked and owned by the system user).
5. Folders you cannot read but that contain accessible descendants are listed with only those descendants.
- Levels: `use` < `read` < `write`. Read or write imply use. `use` alone never allows reading files through the file system.

## Decisions (where the spec was ambiguous)

- **Node 26** is what is installed; the code targets Node ≥ 24.
- **S3 store: RustFS** instead of MinIO in Docker Compose (MinIO no longer publishes public images). Any S3 endpoint works via `S3_*`.
- **Dev login** (`AUTH_DEV_LOGIN=1`): password-less login by name for local testing without Google/GitHub apps. Off unless set.
- **Better Auth 1.7**: the old `mcp` plugin is gone; we use `@better-auth/oauth-provider` (+ `jwt`) with dynamic client registration and the MCP resource `PUBLIC_URL/mcp` as token audience. Auth tables in `packages/db/src/schema/oauth.ts` are generated with `pnpm dlx auth@1.7.30 generate`.
- **Search configs**: `cw_sv` uses the Swedish stemmer without unaccent (unaccent before the stemmer breaks å/ä/ö stems); `cw_en` uses unaccent + English stemmer. Documents are indexed with both, so accent-free queries still match whole words.
- **`file_versions.is_current`** marks current versions so search indexes can be partial.
- **New nodes are owned by their parent's owner**; moves set the subtree's owner to the destination parent's owner. In practice the root owner owns everything in a root.
- **Schemas**: a `.json` file declares its schema with top-level `"$schema"`: `sys:<name>@<n>` (built-in), an absolute tree path (user schema), or a json-schema.org URL (the file is a schema; validated by the meta-schema `/system/schemas/schema.json`, which points to itself). `.sqlite` files get `sys:sqlite@1` by extension.
- **App status** (`meta.app`) is stored on the app folder node (the folder is the app); `info` on `app.json` shows it too.
- **mkdir** of an existing folder succeeds with `created: false`.
- **Public links** cover the whole subtree of the linked node (deeper ACLs do not restrict them).
- **Jobs** compute `run_after` with the database clock (`now()`), never the app clock: Docker's VM clock can lag, and claims compare with `now()`.
- **Scanned PDF pages**: a page goes to the vision model only if it draws an image and has under 25 non-space characters. Without an API key such pages are counted in `meta.extract.skippedOcr` and the text is marked incomplete.
- **Search** first requires all words; with too few hits it falls back to any word (ranked at half weight), then name/purpose matches. Content hits that also match by name rank higher.
- **Uploads** accept PDFs, PNG/JPEG/WebP/GIF and known text extensions, checked by content sniffing; an upload to an existing path is a new version. Office files are rejected for now.
- **Spend**: `GET /api/usage` shows model calls whose `ref` (file path) is under your own root.
- **Pages origin** (`@cw/pages`): each root has its own origin `<handle>.<PAGES_DOMAIN>`. URLs are `/__u/<reader token>/<tree path>` (HMAC-signed `{reader, origin handle, exp 12h}` from `/api/page-session` or `/api/page-url`; no cookies), `/__s/<share token>/<path relative to the linked folder>` (public links), `/__sys/<path>` (/system for anyone). A file is served only if the reader and the origin's owner can both read it, so a page never reads a reader's private files. HTML documents run only on the origin of their own root (others redirect via page-session); system pages only on `system.<PAGES_DOMAIN>`.
- **fs: references**: absolute or relative to the page's folder. Data blocks (`<script>` with a non-JS type and `src="fs:..."`, e.g. application/json or importmap) are inlined; other attributes, srcset, CSS `url(fs:...)` and import-map strings become URLs on the current origin. Unreachable references become `about:blank#fs-not-reachable`. A value must have a non-space character right after `fs:`.
- **Page CSP**: scripts from self, inline and the CDNs (jsdelivr, unpkg, cdnjs, esm.sh) plus `wasm-unsafe-eval`; images and `connect-src` any https (a page can only read what its author can read, so there is nothing of the reader's to leak); only the web app may frame pages; `Referrer-Policy: no-referrer` keeps tokens out of Referer.
- **Agents get `pageUrl`** (`/api/page-session?path=...` on the main origin) from write and info on HTML files and folders with index.html.
- **Apps**: the folder is the app. Host is `<slug>--<owner>` where slug comes from the folder name (lowercase, hyphens, max 30); `name` in app.json is only the display name. Status lives in `meta.app` on the folder (`live` or `error`, with `error` text naming file:line); `version` increases when the bundle changes.
- **App controller** (`@cw/controllers`): changes to app.json, `server/` or a moved/removed/restored folder queue a debounced `reconcile_app` job (server process); the worker bundles. `public/` is served live and `data/` writes never trigger a rebuild. Bundles: esbuild ESM -> IIFE setting `globalThis.__app`, relative imports inside the app folder only, stored in the bucket as `bundles/<sha256>.js`.
- **Runner**: QuickJS (sync WASM build), a fresh runtime per call (64 MB, 5 s wall time, results up to 1 MB). Host functions return QuickJS deferred promises. The runner has no secrets and no auth of its own: its only authority is the per-call host token it forwards, which app code never sees. It reads only `RUNNER_PORT`/`HOST_API_URL` and must never load `.env`.
- **Host API** (`127.0.0.1:INTERNAL_PORT`, `@cw/apps` host.ts): `POST /db {scope: "shared"|"me", op: run|all|get, sql, params}` with a token `{app, caller, exp 60s}` signed with INTERNAL_SECRET. shared = `<app>/data/db.sqlite`, me = `/<caller>/appdata/<owner>--<slug>/db.sqlite`; folders and databases are created on first use. One statement per call (better-sqlite3 rejects more), guarded by `guardSql`.
- **App sessions**: `/__login` -> main `/api/app-session` (login, then consent in `app_grants` unless owner) -> one-time code (60 s, single use, in-memory) -> `/__session` sets the HttpOnly SameSite=Lax cookie `cw_app` on that app origin. Public links enter with `?link=<token>` (ctx.me is null). `/__call/<fn>` needs a matching Origin and `x-cw-sys: 1`. App CSP allows connect-src only to self and the CDNs.
- **Examples in /system/examples are live apps** (`guestbook--system`, `notes--system`); their shared data lives under /system, which every logged-in user can read.

## Running

```bash
docker compose up -d     # Postgres :5442, S3 (RustFS) :9100
pnpm install
pnpm dev                 # migrate, then server :4100, worker, runner :4200, web :4000
pnpm seed:examples <handle>   # copy /system/examples into /<handle>/examples (guestbook shared everyone:use)
pnpm test                # vitest against a fresh cw_test database
pnpm typecheck
```
