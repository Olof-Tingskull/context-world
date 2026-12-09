// Copies the examples from /system/examples into a user's root as their own apps:
//   pnpm seed:examples <handle>
// The guestbook is shared with everyone (use): other users can sign it but cannot read its code or data.
import { getUserByHandle } from "@cw/auth";
import { enqueueReconcileAll } from "@cw/controllers";
import { closeDb } from "@cw/db";
import { type Actor, internal, list, mkdir, putFile, share, systemActor, userActor } from "@cw/fs";

const handle = (process.argv[2] ?? "").replace(/^@/, "");
if (!handle) {
  console.error("Usage: pnpm seed:examples <handle>");
  process.exit(1);
}
const user = await getUserByHandle(handle);
if (!user) {
  console.error(`No user @${handle}. Log in once and choose the handle first.`);
  process.exit(1);
}
const actor = userActor(user.id);

async function copyTree(from: string, to: string, purpose: string, as: Actor): Promise<number> {
  await mkdir(as, to, purpose, { via: "web" });
  let n = 0;
  for (const e of (await list(systemActor, from, 1)).entries) {
    const dest = `${to}/${e.name}`;
    if (e.kind === "folder") {
      if (e.name === "data") continue; // the example's own data stays behind
      n += await copyTree(e.path, dest, e.purpose, as);
    } else {
      const node = await internal.getLiveNodeByPath(e.path);
      if (!node) continue;
      const res = await putFile(as, { path: dest, bytes: await internal.readCurrentBytes(node), expectedVersion: "any", via: "web", purpose: e.purpose });
      if (res.changed) n++;
    }
  }
  return n;
}

await mkdir(actor, `/${handle}/examples`, "Copies of the built-in examples (apps and a page)", { via: "web" });
for (const name of ["guestbook", "notes", "three-demo"]) {
  const src = (await list(systemActor, "/system/examples", 1)).entries.find((e) => e.name === name);
  if (!src) continue;
  const n = await copyTree(src.path, `/${handle}/examples/${name}`, src.purpose, actor);
  console.log(`/${handle}/examples/${name}: ${n} file(s) written`);
}
await share(actor, `/${handle}/examples/guestbook`, { type: "everyone" }, "use");
// This process has no change listeners: ask the worker to (re)build every app.
await enqueueReconcileAll();
console.log(`Shared /${handle}/examples/guestbook with everyone (use). The worker builds the apps in a few seconds; see their status in the web UI.`);
await closeDb();
