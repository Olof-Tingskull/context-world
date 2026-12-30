export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? "ERROR", e.message ?? res.statusText, e.details);
  }
  return data as T;
}

function qs(params?: Record<string, string | number | boolean | undefined | null>): string {
  if (!params) return "";
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

export const api = {
  get: <T>(path: string, params?: Record<string, string | number | boolean | undefined | null>) =>
    fetch(`/api${path}${qs(params)}`, { credentials: "same-origin" }).then((r) => handle<T>(r)),
  send: <T>(method: string, path: string, body?: unknown) =>
    fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => handle<T>(r)),
  upload: <T>(path: string, form: FormData) => fetch(`/api${path}`, { method: "POST", credentials: "same-origin", body: form }).then((r) => handle<T>(r)),
};

/** What the file picker offers; the server decides what it accepts. */
export const UPLOAD_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.gif,.md,.txt,.csv,.json,.html,.css,.js,.ts";

export function rawUrl(path: string, version?: number, download = false): string {
  return `/api/fs/raw${qs({ path, version, download: download ? 1 : undefined })}`;
}

export interface Me {
  user: { id: string; handle: string | null; name: string; email: string; avatarUrl: string | null } | null;
  providers: string[];
  devLogin: boolean;
  publicUrl: string;
}

/** Who else reaches something of yours (see packages/fs/src/sharing.ts). */
export interface Sharing {
  level: "public" | "shared";
  own: boolean;
  from: string;
  everyone: boolean;
  people: number;
}

export interface ListEntry {
  path: string;
  name: string;
  kind: "folder" | "file";
  purpose: string;
  fileKind?: string | null;
  version?: number;
  bytes?: number;
  access: "owner" | "write" | "read" | "use" | "none";
  locked?: boolean;
  /** Yours, and reached by others too. */
  sharing?: Sharing;
  updatedAt: string;
  app?: { status?: string; url?: string; error?: string };
  children?: ListEntry[];
}

export interface NodeInfo {
  id: string;
  path: string;
  name: string;
  kind: "folder" | "file";
  purpose: string;
  fileKind: string | null;
  mimeType: string | null;
  version: number;
  locked: boolean;
  meta: Record<string, unknown>;
  updatedAt: string;
}

export interface Info {
  node: NodeInfo;
  access: ListEntry["access"];
  canWrite: boolean;
  schema: string | null;
  app: { status?: string; url?: string; error?: string; version?: number; name?: string; builtAt?: string; api?: string[]; files?: { handler: string } | null } | null;
  owner: string;
  acl?: { principal: string; principalType: string; access: string }[];
  sharing?: Sharing;
  links?: { id: string; token: string; access: string; url: string; createdAt: string }[];
}

export interface ReadResult {
  node: NodeInfo;
  version: number;
  text: string | null;
  textComplete: boolean;
  purpose: string;
  bytes: number;
}

export function formatBytes(n?: number): string {
  if (n === undefined) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
