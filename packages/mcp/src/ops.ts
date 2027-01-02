// Operations shared by the MCP tools and the REST API. They return plain data; adapters format it.
import { imageForModel } from "./image";
import { getUserByHandle, getUsersByIds } from "@cw/auth";
import { pageSessionUrl } from "@cw/pages";
import { appsOrigin, env, pagesOrigin } from "@cw/config";
import type { Via } from "@cw/db";
import * as fs from "@cw/fs";
import { type Actor, FsError, internal } from "@cw/fs";
import * as notifications from "@cw/notify";
import * as sqlite from "@cw/sqlite";
import { z } from "zod";
import * as S from "./schemas";

export interface OpsContext {
  actor: Actor;
  userId: string | null;
  via: Via;
}

type In<T extends S.Shape> = z.infer<z.ZodObject<T>>;

function parse<T extends S.Shape>(shape: T, input: unknown): In<T> {
  const res = z.object(shape).safeParse(input ?? {});
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`).join("; ");
    throw new FsError("INVALID", `Invalid input: ${issues}`);
  }
  return res.data as In<T>;
}

export async function list(ctx: OpsContext, input: unknown) {
  const i = parse(S.listInput, input);
  return fs.list(ctx.actor, i.path, i.depth);
}

export async function read(ctx: OpsContext, input: unknown) {
  const i = parse(S.readInput, input);
  const res = await fs.readFile(ctx.actor, i.path, { version: i.version, full: true });
  return { ...res, offset: i.offset, limit: i.limit };
}

/** An image for an agent to look at, or null when the file is something else or cannot be opened. */
export async function readImage(ctx: OpsContext, input: unknown) {
  const i = parse(S.readInput, input);
  const { read: res, data } = await fs.readOriginal(ctx.actor, i.path, { version: i.version });
  return res.node.fileKind === "image" ? imageForModel(data, res.node.mimeType ?? "image/png") : null;
}

export async function search(ctx: OpsContext, input: unknown) {
  const i = parse(S.searchInput, input);
  return fs.search(ctx.actor, i.query, { path: i.path, kind: i.kind, limit: i.limit });
}

export async function grep(ctx: OpsContext, input: unknown) {
  const i = parse(S.grepInput, input);
  return fs.grep(ctx.actor, i.pattern, { path: i.path, regex: i.regex, limit: i.limit });
}

export async function write(ctx: OpsContext, input: unknown) {
  const i = parse(S.writeInput, input);
  const res = await fs.writeText(ctx.actor, i.path, i.content, fs.parseExpectedVersion(i.expectedVersion), { purpose: i.purpose, via: ctx.via });
  // Stable URL for the user (logs in if needed, then opens the page on its own origin).
  return { ...res, pageUrl: res.node.mimeType === "text/html" ? pageSessionUrl(res.node.path) : undefined, appFolder: await appFolderOf(res.node.path) };
}

export async function edit(ctx: OpsContext, input: unknown) {
  const i = parse(S.editInput, input);
  return fs.editText(ctx.actor, i.path, i.oldStr, i.newStr, fs.parseExpectedVersion(i.expectedVersion), { via: ctx.via });
}

export async function mkdir(ctx: OpsContext, input: unknown) {
  const i = parse(S.mkdirInput, input);
  return fs.mkdir(ctx.actor, i.path, i.purpose, { via: ctx.via });
}

export async function move(ctx: OpsContext, input: unknown) {
  const i = parse(S.moveInput, input);
  return fs.move(ctx.actor, i.from, i.to, { via: ctx.via });
}

export async function remove(ctx: OpsContext, input: unknown) {
  const i = parse(S.removeInput, input);
  return fs.remove(ctx.actor, i.path, { via: ctx.via });
}

export async function restore(ctx: OpsContext, input: unknown) {
  const i = parse(S.pathOnlyInput, input);
  return fs.restore(ctx.actor, i.path, { via: ctx.via });
}

export async function history(ctx: OpsContext, input: unknown) {
  const i = parse(S.pathOnlyInput, input);
  const res = await fs.history(ctx.actor, i.path);
  const users = await getUsersByIds(res.versions.map((v) => v.createdBy ?? ""));
  return {
    ...res,
    versions: res.versions.map((v) => ({ ...v, createdBy: v.createdBy ? (users.get(v.createdBy)?.handle ?? v.createdBy) : null })),
  };
}

/** The URL that opens a shared node: HTML pages on the pages origin, apps on their app origin, anything else in the web viewer. */
export function linkUrl(node: fs.NodeInfo, token: string, isPageFolder: boolean): string {
  const handle = node.path.split("/")[1]!;
  const app = node.meta.app as { host?: string } | undefined;
  if (node.kind === "folder" && app?.host) return `${appsOrigin(app.host)}/?link=${token}`;
  if (node.kind === "file" && node.mimeType === "text/html") return `${pagesOrigin(handle)}/__s/${token}/${encodeURIComponent(node.name)}`;
  if (node.kind === "folder" && isPageFolder) return `${pagesOrigin(handle)}/__s/${token}/`;
  return `${env.PUBLIC_URL}/s/${token}`;
}

export async function share(ctx: OpsContext, input: unknown) {
  const i = parse(S.shareInput, input);
  const target = i.target.trim().replace(/^@/, "").toLowerCase();
  if (target === "link") {
    if (i.access === "write") throw new FsError("INVALID", 'Public links allow "read" or "use", not "write".');
    const link = await fs.createShareLink(ctx.actor, i.path, i.access);
    const node = (await fs.info(ctx.actor, link.nodePath)).node;
    const hasIndex = node.kind === "folder" && !!(await internal.getLiveNodeByPath(`${node.path}/index.html`));
    return { kind: "link" as const, url: linkUrl(node, link.token, hasIndex), link };
  }
  if (target === "everyone") {
    await fs.share(ctx.actor, i.path, { type: "everyone" }, i.access);
    return { kind: "acl" as const, path: i.path, principal: "everyone", access: i.access };
  }
  const user = await getUserByHandle(target);
  if (!user) throw new FsError("NOT_FOUND", `No user with handle @${target}.`);
  await fs.share(ctx.actor, i.path, { type: "user", userId: user.id }, i.access);
  return { kind: "acl" as const, path: i.path, principal: `@${user.handle}`, access: i.access };
}

export async function unshare(ctx: OpsContext, input: unknown) {
  const i = parse({ path: S.shareInput.path, target: S.shareInput.target }, input);
  const target = i.target.trim().replace(/^@/, "").toLowerCase();
  if (target === "everyone") return fs.unshare(ctx.actor, i.path, { type: "everyone" });
  const user = await getUserByHandle(target);
  if (!user) throw new FsError("NOT_FOUND", `No user with handle @${target}.`);
  return fs.unshare(ctx.actor, i.path, { type: "user", userId: user.id });
}

export async function info(ctx: OpsContext, input: unknown) {
  const i = parse(S.pathOnlyInput, input);
  const res = await fs.info(ctx.actor, i.path);
  const ids = [res.node.ownerId, ...(res.acl ?? []).map((a) => a.principal)];
  const users = await getUsersByIds(ids);
  const owner = users.get(res.node.ownerId);
  const hasIndex = res.node.kind === "folder" && !!(await internal.getLiveNodeByPath(`${res.node.path}/index.html`));
  return {
    ...res,
    owner: owner?.handle ? `@${owner.handle}` : res.node.ownerId,
    acl: res.acl?.map((a) => ({ ...a, principal: a.principalType === "everyone" ? "everyone" : `@${users.get(a.principal)?.handle ?? a.principal}` })),
    links: res.links?.map((l) => ({ ...l, url: linkUrl(res.node, l.token, hasIndex) })),
    ...(isPage(res.node, hasIndex) ? { pageUrl: pageSessionUrl(res.node.path) } : {}),
  };
}

/** The app folder whose app.json governs a path, if any (writes there trigger a rebuild). */
async function appFolderOf(path: string): Promise<string | undefined> {
  const manifests = await internal.governingManifests(path, "app.json", "/system/schemas/app.json");
  const m = manifests.sort((a, b) => b.path.length - a.path.length)[0];
  return m ? fs.parentPath(m.path) : undefined;
}

/** HTML files and folders with an index.html are pages, opened on the pages origin. */
function isPage(node: fs.NodeInfo, hasIndex: boolean): boolean {
  return (node.kind === "file" && node.mimeType === "text/html") || (node.kind === "folder" && hasIndex);
}

export async function query(ctx: OpsContext, input: unknown) {
  const i = parse(S.queryInput, input);
  return sqlite.query(ctx.actor, i.path, i.sql, i.params);
}

export async function execute(ctx: OpsContext, input: unknown) {
  const i = parse(S.executeInput, input);
  return sqlite.execute(ctx.actor, i.path, i.sql, i.params, i.purpose);
}

export async function notify(ctx: OpsContext, input: unknown) {
  const i = parse(S.notifyInput, input);
  return notifications.notify(ctx.actor, { ...i, at: i.at ? new Date(i.at) : undefined });
}

export async function reminders(ctx: OpsContext) {
  return notifications.scheduled(ctx.actor);
}

export async function cancelReminder(ctx: OpsContext, input: unknown) {
  return notifications.cancel(ctx.actor, parse(S.cancelReminderInput, input).id);
}

/** A browser's PushSubscription.toJSON(). */
export function parseDevice(input: unknown) {
  const i = parse(S.deviceInput, input);
  return { endpoint: i.endpoint, ...i.keys };
}
