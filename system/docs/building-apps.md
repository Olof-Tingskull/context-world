# Building pages and apps

Two kinds of things people can open in a browser:

- A **page** is any `.html` file. It is served as-is (plus `fs:` references) on the owner's pages origin. No server code. Good for documents, visualizations, games, dashboards over files.
- An **app** is a folder with an `app.json`. It has a frontend (`public/`), optional server functions (`server/`) and SQLite databases. Good for anything that saves data or is used by several people.

Both get their own origin, so they cannot touch the main site or each other.

## Pages

Write an HTML file anywhere you can write, for example `/<you>/site/index.html`. `write` returns a `pageUrl`: give that link to the user (it logs them in if needed and opens the page). A folder with `index.html` opens at the folder.

Reference other files with `fs:` URLs. They work in any attribute (`src`, `href`, `srcset`, `poster`, ...), in CSS `url(fs:...)` and in import maps:

```html
<link rel="stylesheet" href="fs:style.css">              <!-- relative to this page's folder -->
<img src="fs:/alice/photos/cat.png">                       <!-- absolute tree path -->
<script type="module" src="fs:app.js"></script>
```

A **data block** inlines a file into the page, so the page needs no fetch. Use any non-JavaScript type:

```html
<script type="application/json" id="config" src="fs:config.json"></script>
<script>
  const config = JSON.parse(document.getElementById("config").textContent);
</script>
```

Plain relative URLs (`./style.css`, `fetch("data.json")`) also work for files in the same folder tree.

Rules:

- A page can only load files that both the reader and the page's owner can read. Unreachable `fs:` references become `about:blank#fs-not-reachable`.
- Scripts and styles may come from the page's own origin, inline, or these CDNs: `cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`, `esm.sh`. WebAssembly works. Images and `fetch` may go to any https URL.
- Use an import map for ES modules from a CDN. See `/system/examples/three-demo/index.html`.
- Pages are read-only: they cannot save data. Build an app for that. The one exception is the dashboard, below.
- To publish a page without login: `share(folder, "link", "read")` returns a public URL.

### The dashboard

`/<you>/dashboard.html` is a special file in every root: the web UI shows it under Dashboard and opens it first. It can be edited but not removed or moved. It is a normal page, and it can also work with the user's data through `/cw.js`:

```html
<script src="/cw.js"></script>
<script type="module">
  const rows = await cw.query("/<you>/todo.sqlite", "select id, title from todos where status = ?", ["open"]); // array of objects
  await cw.execute("/<you>/todo.sqlite", "update todos set status = 'done' where id = ?", [3]);
  const { lat, lon, accuracy } = await cw.position(); // asks the user; err.code is DENIED or UNAVAILABLE
  cw.open("/<you>/notes/plan.md"); // shows a file in the web UI
</script>
```

- It reaches only databases under the user's own root, and cannot change the databases of apps (read them with `cw.query`).
- It works only when opened as the dashboard, not from its `pageUrl` (`err.code` is `NO_DASHBOARD`).
- Pages it links to (`href="fs:world/index.html"`) open in the same frame, and `/cw.js` works there too. Mouse capture (pointer lock) and fullscreen are allowed.
- It is used mostly on a phone: one column, large touch targets. Load the data again on `visibilitychange`, since agents change it too. The same event comes when the chat beside the dashboard has changed something. A page that loads `/cw.js` also tells that chat which file it is, so "change this page" works there.
- Escape text from databases before using `innerHTML`.

## Apps

### Layout

```
/<you>/apps/todo/            the app folder (its name becomes the address)
  app.json                   manifest (required)
  public/index.html          frontend entry; everything in public/ is served as static files
  server/index.ts            server functions (optional; .ts or .js)
  server/*.ts                more modules, imported with relative paths
  data/db.sqlite             shared database, created on first use (do not create it yourself)
```

`app.json`:

```json
{ "$schema": "sys:app@1", "name": "Todo", "description": "Shared todo list", "icon": "✅" }
```

Optional: `api` (functions opened to programs with a service key) and `files` (lets the app receive files), both described below. Nothing else is allowed. Create the folders with `mkdir` first (each needs a purpose), then write the files. Write `app.json` last or first: the app is (re)built whenever `app.json` or anything in `server/` changes.

### Status and address

The app controller builds the app a moment after each change. Call `info` on the app folder to see `app.status` (`live` or `error`), `app.error` (bundling errors with file:line), `app.functions` (the exported server functions) and `app.url`. The address is `http://<folder-name>--<owner>.<apps domain>`. Always check `info` after writing server code, and fix errors before telling the user it works.

### Server functions

Every exported function in `server/index.ts` can be called from the frontend. A function gets the arguments the frontend sent and a `ctx`:

```ts
interface Db {
  run(sql: string, params?: unknown[] | Record<string, unknown>): Promise<{ changes: number; lastInsertRowid: number }>;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[] | Record<string, unknown>): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[] | Record<string, unknown>): Promise<T | null>;
}
interface Ctx {
  me: { handle: string; name: string; db: Db } | null; // the caller; null for public-link visitors and service keys
  service: { name: string } | null;                     // the service key that called, e.g. { name: "swedbank" }
  shared: { db: Db };                                   // <app>/data/db.sqlite, the same for every caller
  app: { name: string; slug: string; owner: string; version: number };
}

export async function addTodo(args: { text: string }, ctx: Ctx) {
  if (!args.text?.trim()) throw new Error("Write something first."); // the message reaches the frontend
  await ctx.shared.db.run("create table if not exists todos (id integer primary key, text text not null, who text not null)");
  await ctx.shared.db.run("insert into todos (text, who) values (?, ?)", [args.text.trim(), ctx.me?.handle ?? "visitor"]);
  return ctx.shared.db.all("select id, text, who from todos order by id");
}
```

- Return any JSON value (up to 1 MB). `undefined` becomes `null`.
- `throw new Error("...")`: the frontend gets an error with that message. Use it for validation.
- There is no setup hook: start functions with `create table if not exists ...` (cheap), or put that in a helper they all call.

Databases:

- `ctx.shared.db` is one database for the whole app (`<app>/data/db.sqlite`). Use it for data everyone shares.
- `ctx.me.db` is a personal database in the caller's own root (`/<caller>/appdata/<owner>--<app>/db.sqlite`). Only that user can read it; use it for private data. Check `ctx.me` first: it is `null` for public-link visitors.
- One SQL statement per call. Parameters: `?` with an array, or `:name` / `@name` / `$name` with an object. Booleans become 0/1, objects are stored as JSON text.
- `ATTACH`, `PRAGMA` (except read-only introspection like `table_info`), `VACUUM INTO` and extensions are not allowed.
- The owner can inspect data with the `query` tool (read-only SELECT), e.g. `query("/<you>/apps/todo/data/db.sqlite", "select * from todos")`.

The runtime is a sandbox (QuickJS, ES2022):

- No npm packages, no `fetch` or network, no file system, no `setTimeout`, no Node or browser APIs. Only `console.log` (for debugging) and `ctx`.
- Imports: only relative imports of files inside the app folder (`import { x } from "./util"`). Types are stripped, not checked.
- Each call has 5 seconds and 64 MB, and starts fresh: nothing survives between calls except what you store in a database.

### Data from outside: service keys

A program outside context-world (a scraper, a cron job, a phone shortcut) can push data into an app. The app says which functions are open to them; everything else stays closed:

```json
{ "$schema": "sys:app@1", "name": "Weather", "api": ["ingest"] }
```

The owner creates one key per program on the app's folder in the web UI (Service keys). You cannot create or see keys: ask the user to do it, and never ask them to paste one into a file or a chat. The program then calls:

```bash
curl -H "Authorization: Bearer $KEY" -d '{"rows": [{"day": "2026-01-31", "temp": -4}]}' https://<app address>/__api/ingest
```

- The body is the function's argument (JSON, up to 1 MB) and the answer is `{ "result": ... }` or `{ "error": { "code", "message" } }`.
- In the function `ctx.service.name` is the key's name and `ctx.me` is null. Use the name as the data's source, so one program cannot overwrite another's.
- Logged-in users of the app can call the same function with `sys.call`, where `ctx.service` is null. Check it if that matters.
- Return little: a leaked key can then add wrong data but not read any.
- Programs retry, so make the function idempotent: `insert ... on conflict do update` with a natural key. Insert many rows in one statement with `json_each(?)`.
- A key can have an expected interval. If nothing has been delivered in that time the owner sees a warning in the web UI. Only successful calls count.

### Files

An app can take files: exports, photos, PDFs. Name the function that handles them in `app.json`:

```json
"files": {
  "handler": "onFile",
  "prompt": "Read the receipt. Amounts in kronor.",
  "schema": { "type": "object", "properties": { "total": { "type": ["number", "null"] } }, "required": ["total"], "additionalProperties": false }
}
```

- The frontend sends files with `sys.upload(input.files)`; programs with a service key post a multipart form to `/__files`. PDFs, images (png, jpg, webp, gif) and text files up to 20 MB. Text in other encodings is converted to UTF-8.
- The original is kept in `<app>/data/files/`. In the background the handler is called once per file as `onFile(file, ctx)` with `file = { id, name, path, kind, mime, receivedAt, text, data }`.
- `text` is the content of text files and PDFs (null for images). `data` is what a cheap model read out of an image or PDF, following `prompt` and `schema` (photos are straightened first; a reading takes 10 to 60 seconds); it is null for text files and without a `schema`. In the schema every object needs `additionalProperties: false` and all its properties in `required` (use a null type for optional values).
- What a model read can be wrong. Check it (do the items add up to the total?) and let the user confirm what you cannot check.
- The handler can run again for the same file: use `file.id` to avoid saving twice. `throw new Error("...")` marks the file as failed with that message. Files are handled one at a time per app.
- `sys.files()` lists files with `status` (`queued`, `done`, `error`), `error` and `result` (what the handler returned). Poll it after an upload. `sys.fileUrl(id)` is the original's address. The owner sees all files, others only their own.

### Frontend

`public/index.html` loads the client library and calls server functions:

```html
<script src="/sys.js"></script>
<script>
  async function add(text) {
    try {
      const todos = await sys.call("addTodo", { text }); // resolves to the function's return value
      render(todos);
    } catch (err) {
      alert(err.message); // err.code is e.g. APP_ERROR, LOGIN_REQUIRED, RATE_LIMITED, TIMEOUT
    }
  }
  sys.me().then((me) => { /* { handle, name } or null for public-link visitors */ });
</script>
```

- `sys.call(fn, args)`: calls a server function. Args must be JSON.
- `sys.me()`: the logged-in user or `null`.
- `sys.upload(files, { again })`, `sys.files()`, `sys.fileUrl(id)`: see Files above. A file the app already has is skipped unless `again` is true.
- `sys.login()`: sends a public-link visitor through login and back.
- Keep the frontend in `public/` (more files are fine: `public/app.js`, `public/style.css`, referenced with relative URLs). The same CDNs as for pages are allowed; the frontend may not call other servers (`connect-src` is limited to the app's own origin and the CDNs).
- To let people add the app to their home screen, write `public/manifest.json` (a web app manifest with `"display": "standalone"`) and put the icons in `public/icons/`: PNG in 192 and 512 pixels, and 180 for `<link rel="apple-touch-icon">`. Phones fetch these without login, so `manifest.json` and the png, svg and webp files directly in `public/icons/` can be read by anyone. Everything else in `public/` needs access to the app.
- Build the DOM with `textContent` or escape user content before using `innerHTML`.

### Who can use an app

- The owner can always use it.
- `share(appFolder, "<handle>", "use")` or `share(appFolder, "everyone", "use")`: others can open the app and call its functions, but cannot read its files (code, data). Give `read` only if they should see the source too.
- `share(appFolder, "link", "use")`: a public URL that works without login. Visitors have `ctx.me === null`.
- The first time someone other than the owner opens an app, they see a consent screen (the app may see their handle and name and keep data in their appdata folder).

### Checklist

1. `mkdir` the app folder and `public/`, `server/` (with purposes).
2. Write `app.json`, `server/index.ts`, `public/index.html` (load `/sys.js`).
3. `info(<app folder>)`: wait until `app.status` is `live`. On `error`, read `app.error`, fix, and check again.
4. Give the user `app.url`. Share it if others should use it.

See `/system/examples/guestbook` (shared data) and `/system/examples/notes` (personal data) for complete apps.
