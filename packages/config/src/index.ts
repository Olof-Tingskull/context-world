import { existsSync } from "node:fs";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";

/** Walks up from the current directory to the workspace root (where pnpm-workspace.yaml lives). */
export function findRepoRoot(start = process.cwd()): string {
  let dir = start;
  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

export const repoRoot = findRepoRoot();
// Values already in process.env win over .env (tests rely on this).
loadDotenv({ path: path.join(repoRoot, ".env"), quiet: true });

const bool = z
  .string()
  .optional()
  .transform((v) => v === "1" || v === "true");

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  DATABASE_URL: z.string().default("postgres://cw:cw@127.0.0.1:5442/cw"),
  S3_ENDPOINT: z.string().default("http://127.0.0.1:9100"),
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY: z.string().default("cws3"),
  S3_SECRET_KEY: z.string().default("cws3-secret"),
  S3_BUCKET: z.string().default("context-world"),
  /** Main origin (the web app). Auth, API and MCP are reached through it. */
  PUBLIC_URL: z.string().default("http://localhost:4000"),
  SERVER_PORT: z.coerce.number().default(4100),
  /** Internal host API for the runner. Bound to 127.0.0.1 only. */
  INTERNAL_PORT: z.coerce.number().default(4101),
  RUNNER_URL: z.string().default("http://127.0.0.1:4200"),
  /** Pages are served at http://<handle>.<PAGES_DOMAIN>. */
  PAGES_DOMAIN: z.string().default("pages.localhost:4100"),
  /** Apps are served at http://<name>--<owner>.<APPS_DOMAIN>. */
  APPS_DOMAIN: z.string().default("apps.localhost:4100"),
  ORIGIN_SCHEME: z.string().default("http"),
  BETTER_AUTH_SECRET: z.string().default("dev-only-insecure-secret-change-me-0123456789"),
  /** HMAC key for page tokens, app session cookies and runner tokens. */
  INTERNAL_SECRET: z.string().default("dev-only-internal-secret-change-me-0123456789"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  /** Enables a password-less "dev login" by handle. Never enable outside local development. */
  AUTH_DEV_LOGIN: bool,
  /** Lets anyone with a Google/GitHub account register. Always on when PUBLIC_URL is on this computer. */
  AUTH_SIGNUP: bool,
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL_CHEAP: z.string().default("gpt-5.4-mini"),
  /**
   * Files sent to this user's apps are read by Claude Code on the server's own sign-in (their subscription), not by OpenAI.
   * Only for the person whose subscription it is: nobody else's files may go through it.
   */
  AI_CLAUDE_HANDLE: z.string().optional(),
  AI_CLAUDE_MODEL: z.string().default("haiku"),
  /** AI chat: the installed Claude Code and Antigravity CLIs (found on PATH and common install folders when unset). They use their own sign-in. */
  CHAT_CLAUDE_BIN: z.string().optional(),
  CHAT_AGY_BIN: z.string().optional(),
  /** Who gets a notification when backups stop working (deploy/backup). Unset: nobody. */
  BACKUP_ALERT_HANDLE: z.string().optional(),
  /** Local data volume: open SQLite files, model call log. */
  DATA_DIR: z.string().default(".data"),
});

const parsed = schema.parse(process.env);

/** True when the main origin is only reachable from this computer. */
export function isLocalUrl(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost");
}
const isLocal = isLocalUrl(parsed.PUBLIC_URL);

export const env = {
  ...parsed,
  // On a public address the password-less login stays off whatever .env says, and registration is opt-in.
  AUTH_DEV_LOGIN: parsed.AUTH_DEV_LOGIN && isLocal,
  AUTH_SIGNUP: parsed.AUTH_SIGNUP || isLocal,
  DATA_DIR: path.resolve(repoRoot, parsed.DATA_DIR),
  isTest: parsed.NODE_ENV === "test" || !!process.env.VITEST,
};
export type Env = typeof env;

export function pagesOrigin(handle: string): string {
  return `${env.ORIGIN_SCHEME}://${handle}.${env.PAGES_DOMAIN}`;
}

export function appsOrigin(host: string): string {
  return `${env.ORIGIN_SCHEME}://${host}.${env.APPS_DOMAIN}`;
}

export type OriginKind = "main" | "pages" | "apps";

/**
 * Which origin a Host header belongs to. PAGES_DOMAIN and APPS_DOMAIN may be the same domain, and the main origin
 * may live under it too: app hosts always contain "--" and handles never do.
 */
export function originKind(hostHeader: string, cfg: Pick<Env, "PUBLIC_URL" | "PAGES_DOMAIN" | "APPS_DOMAIN"> = env): OriginKind {
  const host = domainHost(hostHeader).toLowerCase();
  if (host === new URL(cfg.PUBLIC_URL).hostname) return "main";
  const pages = `.${domainHost(cfg.PAGES_DOMAIN)}`;
  const apps = `.${domainHost(cfg.APPS_DOMAIN)}`;
  if (host.endsWith(apps) && (apps !== pages || host.slice(0, -apps.length).includes("--"))) return "apps";
  return host.endsWith(pages) ? "pages" : "main";
}

/** Host without port, for matching incoming Host headers. */
export function domainHost(domain: string): string {
  return domain.split(":")[0]!;
}
