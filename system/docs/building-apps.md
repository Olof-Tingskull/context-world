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
- Pages are read-only: they cannot save data. Build an app for that.
- To publish a page without login: `share(folder, "link", "read")` returns a public URL.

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

Only `$schema`, `name`, `description` and `icon` are allowed. Create the folders with `mkdir` first (each needs a purpose), then write the files. Write `app.json` last or first: the app is (re)built whenever `app.json` or anything in `server/` changes.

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
  me: { handle: string; name: string; db: Db } | null; // the caller; null for visitors via a public link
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
- `sys.login()`: sends a public-link visitor through login and back.
- Keep the frontend in `public/` (more files are fine: `public/app.js`, `public/style.css`, referenced with relative URLs). The same CDNs as for pages are allowed; the frontend may not call other servers (`connect-src` is limited to the app's own origin and the CDNs).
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
