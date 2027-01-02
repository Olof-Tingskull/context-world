# context-world for agents

context-world is one shared file tree. Every user has a root (`/<handle>`); `/system` is read-only and holds:

- `/system/README.md`: what context-world is and its five parts (inlets, storage, outlets, manual and automatic processing).
- `/system/schemas`: built-in JSON Schemas. `sys:app@1` (app.json) is the only one with a controller.
- `/system/docs`: these docs. `building-apps.md` explains pages and apps; read it before building either.
- `/system/examples`: working examples to copy from:
  - `guestbook`: an app with server code and a shared SQLite database.
  - `notes`: an app that keeps personal data in each user's appdata folder.
  - `three-demo`: a page (no server) with Three.js from a CDN and settings read from a JSON data block.

## Habits that work well

- Start with `list` on the user's root to see what exists. Purposes tell you what each folder and file is for.
- Search before you create: `search` finds content (Swedish and English stemming), `grep` finds exact lines.
- Give every folder and new file a clear one-line purpose. Others (people and agents) navigate by them.
- Writes are versioned. Pass the version you read as `expectedVersion`; on CONFLICT, merge into the current content you get back and retry.
- Uploaded PDFs are read as extracted text, which the worker fills in a few seconds after an upload. Reading an image shows the image itself.
- `/<handle>/memory.md` is the user's long-term memory for agents. Keep it short and current.
- `/<handle>/dashboard.html` is the user's dashboard, the first thing they see in the web UI. Change it when they ask for something on their dashboard. See "The dashboard" in `building-apps.md`.
- `/<handle>/appdata/` holds data that apps keep for the user, one folder per app (`<owner>--<app>`). Do not edit those databases by hand; read them with `query`.

## Sharing

`share(path, target, access)`: target is a handle, `everyone` (all logged-in users) or `link` (a public URL, no login). Access is `read`, `write` or `use`. `use` is for apps: people can open the app and call its functions, but cannot read its files.
