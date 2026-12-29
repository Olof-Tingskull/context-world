// Installs or updates an app from templates/ in a user's root:
//   pnpm install:app <template> <handle>       e.g. pnpm install:app ekonomi olof
// Code is overwritten (older versions stay in history); the app's data/ folder is never touched.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { getUserByHandle } from "@cw/auth";
import { repoRoot } from "@cw/config";
import { enqueueReconcileAll } from "@cw/controllers";
import { closeDb } from "@cw/db";
import { mkdir, putFile, userActor } from "@cw/fs";

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const [template = "", rawHandle = ""] = process.argv.slice(2);
const handle = rawHandle.replace(/^@/, "");
const templates = readdirSync(path.join(repoRoot, "templates"));
if (!templates.includes(template) || !handle) stop(`Usage: pnpm install:app <template> <handle>\nTemplates: ${templates.join(", ")}`);
const user = await getUserByHandle(handle);
if (!user) stop(`No user @${handle}. Log in once and choose the handle first.`);

const actor = userActor(user.id);
const from = path.join(repoRoot, "templates", template);
const to = `/${handle}/apps/${template}`;
const manifest = JSON.parse(readFileSync(path.join(from, "app.json"), "utf8")) as { name: string; description?: string };

await mkdir(actor, `/${handle}/apps`, "My apps", { via: "web" });
await mkdir(actor, to, manifest.description ?? manifest.name, { via: "web" });
let written = 0;
for (const [folder, purpose] of [
  ["server", `Server functions of the app ${manifest.name}`],
  ["public", `Frontend of the app ${manifest.name}`],
  ["public/icons", `Icons of the app ${manifest.name}`],
  ["", ""],
] as const) {
  if (folder && !existsSync(path.join(from, folder))) continue;
  if (folder) await mkdir(actor, `${to}/${folder}`, purpose, { via: "web" });
  for (const e of readdirSync(path.join(from, folder), { withFileTypes: true })) {
    if (!e.isFile()) continue;
    const rel = folder ? `${folder}/${e.name}` : e.name;
    const res = await putFile(actor, { path: `${to}/${rel}`, bytes: readFileSync(path.join(from, rel)), expectedVersion: "any", via: "web", purpose: `${manifest.name}: ${rel}` });
    if (res.changed) written++;
  }
}
// This process has no change listeners: ask the worker to (re)build every app.
await enqueueReconcileAll();
console.log(`${to}: ${written} file(s) written. The worker builds the app in a few seconds; open the folder in the web UI to see its status.`);
await closeDb();
