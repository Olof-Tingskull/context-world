import { aclEntries, type Db, getDb, nodes } from "@cw/db";
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Actor } from "./actor";
import { FsError } from "./errors";
import { isUnder, normalizePath } from "./paths";
import { likePrefix, resolveMany } from "./repo";

export interface SearchHit {
  path: string;
  fileKind: string | null;
  version: number;
  purpose: string;
  snippet: string;
  rank: number;
}

/**
 * Path prefixes worth searching for an actor: own roots, granted subtrees, /system.
 * Keeps candidate sets small; the final permission check happens per hit.
 */
async function scopePrefixes(db: Db, actor: Actor, under: string): Promise<string[] | null> {
  if (actor.kind === "system") return null;
  if (actor.kind === "link") return [actor.nodePath];
  if (actor.kind !== "user") return [];
  const owned = await db
    .select({ path: nodes.path })
    .from(nodes)
    .where(and(isNull(nodes.deletedAt), isNull(nodes.parentId), eq(nodes.ownerId, actor.userId)));
  const granted = await db
    .select({ path: nodes.path })
    .from(aclEntries)
    .innerJoin(nodes, eq(nodes.id, aclEntries.nodeId))
    .where(and(isNull(nodes.deletedAt), or(eq(aclEntries.userId, actor.userId), eq(aclEntries.principalType, "everyone"))));
  const all = [...owned, ...granted].map((r) => r.path);
  // Narrow to the requested folder: keep prefixes inside it, or the folder itself when it lies inside a prefix.
  const out: string[] = [];
  for (const pref of all) {
    if (isUnder(pref, under)) out.push(pref);
    else if (isUnder(under, pref)) out.push(under);
  }
  return [...new Set(out.map((x) => x.toLowerCase()))];
}

function scopeSql(prefixes: string[] | null, under: string): SQL {
  const parts: SQL[] = [];
  if (under !== "/") parts.push(sql`(lower(n.path) = ${under.toLowerCase()} or lower(n.path) like ${likePrefix(under.toLowerCase() + "/")} escape '\\')`);
  if (prefixes) {
    if (prefixes.length === 0) return sql`false`;
    const ors = prefixes.map((p) => sql`lower(n.path) = ${p} or lower(n.path) like ${likePrefix(p + "/")} escape '\\'`);
    parts.push(sql`(${sql.join(ors, sql` or `)})`);
  }
  return parts.length ? sql.join(parts, sql` and `) : sql`true`;
}

const KINDS = ["text", "pdf", "image", "sqlite"];

/** Ranked full-text search (Swedish and English stemming, accents ignored) over the text of current versions. */
export async function search(
  actor: Actor,
  query: string,
  opts: { path?: string; kind?: string; limit?: number } = {},
  db: Db = getDb(),
): Promise<SearchHit[]> {
  const q = (query ?? "").trim();
  if (!q) throw new FsError("INVALID", "query must not be empty.");
  const under = normalizePath(opts.path ?? "/");
  const limit = Math.max(1, Math.min(50, opts.limit ?? 10));
  if (opts.kind && !KINDS.includes(opts.kind)) throw new FsError("INVALID", `kind must be one of ${KINDS.join(", ")}.`);
  const prefixes = await scopePrefixes(db, actor, under);
  const kindSql = opts.kind ? sql`and n.file_kind = ${opts.kind}` : sql``;
  const scope = scopeSql(prefixes, under);
  const res = await db.execute(sql`
    with q as (select (websearch_to_tsquery('cw_sv', ${q}) || websearch_to_tsquery('cw_en', ${q})) as tsq)
    select n.path, n.file_kind, fv.version, fv.purpose,
           ts_rank_cd(to_tsvector('cw_sv', coalesce(fv.text, '')) || to_tsvector('cw_en', coalesce(fv.text, '')), q.tsq) as rank,
           ts_headline('cw_sv', fv.text, q.tsq, 'StartSel=«,StopSel=»,MaxWords=30,MinWords=12,MaxFragments=2,FragmentDelimiter= … ') as snippet
      from file_versions fv
      join nodes n on n.id = fv.node_id
      cross join q
     where fv.is_current and n.deleted_at is null
       and (to_tsvector('cw_sv', coalesce(fv.text, '')) || to_tsvector('cw_en', coalesce(fv.text, ''))) @@ q.tsq
       and ${scope} ${kindSql}
     order by rank desc
     limit 200`);
  type Row = { path: string; file_kind: string | null; version: number; purpose: string; rank: number; snippet: string };
  let rows = res.rows as Row[];

  // Name and purpose matches rank below content matches.
  const nameRes = await db.execute(sql`
    select n.path, n.file_kind, n.current_version as version, n.purpose, 0.01::float as rank, n.purpose as snippet
      from nodes n
     where n.deleted_at is null and n.kind = 'file'
       and (n.name ilike ${"%" + likePrefix(q).slice(0, -1) + "%"} or n.purpose ilike ${"%" + likePrefix(q).slice(0, -1) + "%"})
       and ${scope} ${kindSql}
     limit 100`);
  const seen = new Set(rows.map((r) => r.path));
  rows = rows.concat((nameRes.rows as Row[]).filter((r) => !seen.has(r.path)));

  const access = await resolveMany(db, actor, rows.map((r) => r.path));
  return rows
    .filter((r) => access.get(r.path.toLowerCase())?.eff.canRead)
    .slice(0, limit)
    .map((r) => ({ path: r.path, fileKind: r.file_kind, version: Number(r.version), purpose: r.purpose, snippet: r.snippet ?? "", rank: Number(r.rank) }));
}

export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

/** Exact line matches (literal by default, or a regular expression). Case-sensitive. */
export async function grep(
  actor: Actor,
  pattern: string,
  opts: { path?: string; regex?: boolean; limit?: number } = {},
  db: Db = getDb(),
): Promise<{ hits: GrepHit[]; truncated: boolean }> {
  if (!pattern) throw new FsError("INVALID", "pattern must not be empty.");
  const under = normalizePath(opts.path ?? "/");
  const limit = Math.max(1, Math.min(500, opts.limit ?? 100));
  let matcher: (line: string) => boolean;
  let cond: SQL;
  if (opts.regex) {
    let re: RegExp;
    try {
      re = new RegExp(pattern);
    } catch (err) {
      throw new FsError("INVALID", `Invalid regular expression: ${(err as Error).message}`);
    }
    matcher = (line) => re.test(line);
    cond = sql`fv.text ~ ${pattern}`;
  } else {
    matcher = (line) => line.includes(pattern);
    cond = sql`fv.text like ${"%" + likePrefix(pattern).slice(0, -1) + "%"} escape '\\'`;
  }
  const prefixes = await scopePrefixes(db, actor, under);
  let rows: { path: string; text: string }[];
  try {
    const res = await db.execute(sql`
      select n.path, fv.text
        from file_versions fv join nodes n on n.id = fv.node_id
       where fv.is_current and n.deleted_at is null and fv.text is not null
         and ${cond} and ${scopeSql(prefixes, under)}
       order by n.path
       limit 300`);
    rows = res.rows as { path: string; text: string }[];
  } catch (err) {
    if (opts.regex) throw new FsError("INVALID", `The database rejected the regular expression: ${(err as Error).message}`);
    throw err;
  }
  const access = await resolveMany(db, actor, rows.map((r) => r.path));
  const hits: GrepHit[] = [];
  let truncated = false;
  for (const r of rows) {
    if (!access.get(r.path.toLowerCase())?.eff.canRead) continue;
    const lines = r.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (matcher(lines[i]!)) {
        if (hits.length >= limit) {
          truncated = true;
          break;
        }
        hits.push({ path: r.path, line: i + 1, text: lines[i]!.slice(0, 500) });
      }
    }
    if (truncated) break;
  }
  return { hits, truncated };
}
