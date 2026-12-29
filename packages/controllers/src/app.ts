// The app controller: a folder with app.json ("$schema": "sys:app@1") is an app. Reconciling bundles server/,
// stores the bundle in the bucket by hash and writes the status to meta.app on the folder. Idempotent.
import { appsOrigin } from "@cw/config";
import { internal, isUnder, type NodeRow, parentPath, rootHandleOf } from "@cw/fs";
import { putIfAbsent, sha256 } from "@cw/storage";
import { BundleError, bundleServer } from "./bundle";

export const APP_SCHEMA_PATH = "/system/schemas/app.json";
export const APP_MANIFEST = "app.json";
const SERVER_ENTRIES = ["/server/index.ts", "/server/index.js", "/server/index.mjs"];
const MAX_SERVER_FILES = 200;

export type AppStatus = "live" | "error";

export interface AppFiles {
  /** Server function the worker calls once per file. */
  handler: string;
  /** What to look for in images and PDFs. */
  prompt: string | null;
  /** JSON Schema the model's reading of an image or PDF must match. Null: the handler gets plain text only. */
  schema: Record<string, unknown> | null;
}

export interface AppMeta {
  status: AppStatus;
  /** Display name from app.json. */
  name: string;
  description: string | null;
  icon: string | null;
  /** URL-safe app id from the folder name; with the owner it forms the host. */
  slug: string;
  owner: string;
  host: string;
  url: string;
  /** Increases whenever the server bundle changes. */
  version: number;
  bundleKey: string | null;
  bundleHash: string | null;
  /** Exported server functions (callable with sys.call). */
  functions: string[];
  /** Functions that programs with a service key may call (POST /__api/<fn>). */
  api: string[];
  /** How files sent to the app are read and which function receives them. */
  files: AppFiles | null;
  error: string | null;
  reconciledAt: string;
}

/** URL-safe slug from a folder name: lowercase letters, digits and single hyphens, at most 30 characters. */
export function appSlug(folderName: string): string {
  return (
    folderName
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30)
      .replace(/-+$/g, "") || "app"
  );
}

export function appHost(slug: string, owner: string): string {
  return `${slug}--${owner}`;
}

function errorMeta(base: Omit<AppMeta, "status" | "error" | "reconciledAt">, error: string): AppMeta {
  return { ...base, status: "error", error, reconciledAt: new Date().toISOString() };
}

/** Reconciles one app folder. Returns the new status, or null when the folder is no longer an app. */
export async function reconcileApp(folderId: string): Promise<AppMeta | null> {
  const folder = await internal.getNodeById(folderId);
  if (!folder || folder.deletedAt || folder.kind !== "folder") return null;
  const previous = (folder.meta as { app?: AppMeta }).app;
  const manifestNode = await internal.getLiveNodeByPath(`${folder.path}/${APP_MANIFEST}`);
  const schemaNode = await internal.getLiveNodeByPath(APP_SCHEMA_PATH);
  if (!manifestNode || !schemaNode || manifestNode.schemaId !== schemaNode.id) {
    if (previous) await internal.setMeta(folder.id, "app", null);
    return null;
  }

  const owner = rootHandleOf(folder.path)!;
  const slug = appSlug(folder.name);
  const host = appHost(slug, owner);
  const base = {
    name: folder.name,
    description: null as string | null,
    icon: null as string | null,
    slug,
    owner,
    host,
    url: appsOrigin(host),
    version: previous?.version ?? 0,
    bundleKey: previous?.bundleKey ?? null,
    bundleHash: previous?.bundleHash ?? null,
    functions: previous?.functions ?? [],
    api: [] as string[],
    files: null as AppFiles | null,
  };

  let meta: AppMeta;
  try {
    const manifest = JSON.parse((await internal.readCurrentBytes(manifestNode)).toString("utf8")) as {
      name?: string;
      description?: string;
      icon?: string;
      api?: string[];
      files?: { handler: string; prompt?: string; schema?: Record<string, unknown> };
    };
    base.name = manifest.name ?? folder.name;
    base.description = manifest.description ?? null;
    base.icon = manifest.icon ?? null;

    const other = await internal.findByMetaField("app", "host", host);
    if (other && other.id !== folder.id && !other.deletedAt) {
      throw new BundleError(`Another app (${other.path}) already uses the address ${host}. Rename one of the app folders.`);
    }
    const built = await buildServer(folder, previous);
    base.api = manifest.api ?? [];
    base.files = manifest.files ? { handler: manifest.files.handler, prompt: manifest.files.prompt ?? null, schema: manifest.files.schema ?? null } : null;
    const missing = [...base.api, ...(base.files ? [base.files.handler] : [])].filter((fn) => !built.functions.includes(fn));
    if (missing.length) throw new BundleError(`${folder.path}/${APP_MANIFEST} names ${missing.join(", ")} (api or files.handler), but server/index.ts does not export it. Exported: ${built.functions.join(", ") || "none"}.`);
    meta = { ...base, ...built, status: "live", error: null, reconciledAt: new Date().toISOString() };
  } catch (err) {
    if (!(err instanceof BundleError) && !(err instanceof SyntaxError)) throw err;
    meta = errorMeta(base, err.message);
  }
  await internal.setMeta(folder.id, "app", meta);
  return meta;
}

async function buildServer(folder: NodeRow, previous: AppMeta | undefined): Promise<Pick<AppMeta, "version" | "bundleKey" | "bundleHash" | "functions">> {
  const all = await internal.subtreeFiles(folder.path);
  const sourceFiles = all.filter((f) => f.fileKind === "text" && !isUnder(f.path, `${folder.path}/data`) && !isUnder(f.path, `${folder.path}/public`));
  const rel = (p: string) => p.slice(folder.path.length);
  const entry = SERVER_ENTRIES.find((e) => sourceFiles.some((f) => rel(f.path).toLowerCase() === e));
  if (!entry) return { version: previous?.bundleHash ? (previous.version ?? 0) + 1 : (previous?.version ?? 0), bundleKey: null, bundleHash: null, functions: [] };
  if (sourceFiles.length > MAX_SERVER_FILES) throw new BundleError(`Too many source files in ${folder.path} (${sourceFiles.length}); the limit is ${MAX_SERVER_FILES}.`);

  const files = new Map<string, string>();
  for (const f of sourceFiles) {
    const node = await internal.getNodeById(f.id);
    if (node) files.set(rel(f.path), (await internal.readCurrentBytes(node)).toString("utf8"));
  }
  const { code, exports } = await bundleServer(files, entry, folder.path);
  if (exports.length === 0) throw new BundleError(`${folder.path}${entry} exports no functions. Export the functions the frontend calls, e.g. export async function hello(args, ctx) { ... }`);
  const hash = sha256(code);
  const key = `bundles/${hash}.js`;
  await putIfAbsent(key, Buffer.from(code, "utf8"), "text/javascript");
  const changed = previous?.bundleHash !== hash;
  return { version: changed ? (previous?.version ?? 0) + 1 : previous!.version, bundleKey: key, bundleHash: hash, functions: exports };
}

/** App folders whose app should be reconciled after a change to `path`. */
export async function appsAffectedBy(path: string, isFolderEvent: boolean): Promise<string[]> {
  const ids = new Set<string>();
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name === APP_MANIFEST) {
    const parent = await internal.getLiveNodeByPath(parentPath(path));
    if (parent) ids.add(parent.id);
  }
  for (const m of await internal.governingManifests(path, APP_MANIFEST, APP_SCHEMA_PATH)) {
    const folderPath = parentPath(m.path);
    // Only the manifest and server code change the build; public/ is served live and data/ is the app's own writes.
    if (m.path.toLowerCase() === path.toLowerCase() || isUnder(path, `${folderPath}/server`) || path.toLowerCase() === folderPath.toLowerCase()) {
      const folder = await internal.getLiveNodeByPath(folderPath);
      if (folder) ids.add(folder.id);
    }
  }
  if (isFolderEvent) {
    // A moved, restored or removed folder may contain apps: their host (owner) can change.
    for (const m of await internal.nodesWithSchema(APP_SCHEMA_PATH)) {
      if (isUnder(m.path, path) && m.parentId) ids.add(m.parentId);
    }
    for (const n of await internal.nodesWithMetaKey("app")) if (isUnder(n.path, path)) ids.add(n.id);
  }
  return [...ids];
}
