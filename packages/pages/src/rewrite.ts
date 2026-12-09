// fs: references in HTML pages. `fs:/abs/path` or `fs:relative/path` (relative to the page's folder).
// - <script type="application/json" src="fs:..."></script> (any non-JavaScript type) is inlined: a data block.
// - Any other attribute value starting with fs:, srcset entries, CSS url(fs:...) and fs: strings in import maps
//   become URLs on the current pages origin. Those URLs are permission-checked when fetched.
import { normalizePath } from "@cw/fs";

export interface RewriteContext {
  /** Folder of the HTML file (absolute tree path), for relative references. */
  dir: string;
  /** URL for an absolute tree path, or null when this reader can never reach it from here. */
  url(path: string): string | null;
  /** Text of a file for a data block, or null when it cannot be read. */
  data(path: string): Promise<string | null>;
}

const JS_TYPES = new Set(["", "module", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript", "text/jsx"]);
/** Where an unreachable reference points: a harmless URL that says why. */
export const UNREACHABLE = "about:blank#fs-not-reachable";

/** Absolute tree path for an fs: reference, or null if it is malformed. */
export function resolveFsRef(ref: string, dir: string): string | null {
  let p = ref.replace(/^fs:/, "").trim();
  if (!p) return null;
  const hashAt = p.search(/[?#]/);
  if (hashAt >= 0) p = p.slice(0, hashAt);
  try {
    p = decodeURIComponent(p);
  } catch {
    return null;
  }
  const joined = p.startsWith("/") ? p : `${dir}/${p}`;
  const parts: string[] = [];
  for (const seg of joined.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  try {
    return normalizePath(`/${parts.join("/")}`);
  } catch {
    return null;
  }
}

/** Keeps ?query and #hash of a reference on the rewritten URL. */
function suffixOf(ref: string): string {
  const i = ref.search(/[?#]/);
  return i >= 0 ? ref.slice(i) : "";
}

function urlFor(ref: string, ctx: RewriteContext): string {
  const path = resolveFsRef(ref, ctx.dir);
  if (!path) return UNREACHABLE;
  const url = ctx.url(path);
  return url ? url + suffixOf(ref.replace(/^fs:/, "")) : UNREACHABLE;
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function attr(attrs: string, name: string): string | null {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function withoutAttr(attrs: string, name: string): string {
  return attrs.replace(new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+)`, "i"), "");
}

/** Text safe inside a <script> element. JSON gets < escaped as \u003c (still valid JSON). */
function scriptSafe(text: string, type: string): string {
  if (/json|importmap/i.test(type)) return text.replace(/</g, "\\u003c");
  return text.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

function rewriteImportMap(json: string, ctx: RewriteContext): string {
  return json.replace(/"fs:([^"\\]*)"/g, (_m, ref: string) => JSON.stringify(urlFor(`fs:${ref}`, ctx)));
}

function rewriteCss(css: string, ctx: RewriteContext): string {
  // Single quotes, so the result also fits inside a double-quoted style attribute. URLs never contain ' (see encodeTreePath).
  return css.replace(/url\(\s*(['"]?)fs:([^'")\s][^'")]*)\1\s*\)/gi, (_m, _q, ref: string) => `url('${urlFor(`fs:${ref}`, ctx).replace(/'/g, "%27")}')`);
}

function rewriteAttrs(attrs: string, ctx: RewriteContext): string {
  let out = attrs.replace(
    /(\s[^\s=/>"']+\s*=\s*)(?:"(fs:[^"\s][^"]*)"|'(fs:[^'\s][^']*)'|(fs:[^\s"'>]+))/gi,
    (_m, head: string, a?: string, b?: string, c?: string) => `${head}"${escapeAttr(urlFor((a ?? b ?? c)!, ctx))}"`,
  );
  // srcset="fs:a.png 1x, fs:b.png 2x" (entries after the first)
  out = out.replace(/(\s(?:image)?srcset\s*=\s*")([^"]*)"/gi, (_m, head: string, v: string) => `${head}${v.replace(/fs:[^\s,]+/g, (r) => escapeAttr(urlFor(r, ctx)))}"`);
  if (/\sstyle\s*=/i.test(out) && out.includes("fs:")) out = out.replace(/(\sstyle\s*=\s*")([^"]*)"/i, (_m, head: string, v: string) => `${head}${rewriteCss(v, ctx)}"`);
  return out;
}

export async function rewriteHtml(html: string, ctx: RewriteContext): Promise<string> {
  // 1. Data blocks and import maps.
  const blocks: { start: number; end: number; replacement: Promise<string> }[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    const type = (attr(attrs, "type") ?? "").trim().toLowerCase();
    const src = attr(attrs, "src");
    const start = m.index!;
    const end = start + m[0].length;
    if (src?.startsWith("fs:") && !JS_TYPES.has(type)) {
      const path = resolveFsRef(src, ctx.dir);
      const rest = withoutAttr(attrs, "src");
      blocks.push({
        start,
        end,
        replacement: (async () => {
          const text = path ? await ctx.data(path) : null;
          if (text === null) return `<script${rest} data-fs="${escapeAttr(path ?? src)}" data-fs-error="not found or not readable here"></script>`;
          const content = type === "importmap" ? rewriteImportMap(text, ctx) : text;
          return `<script${rest} data-fs="${escapeAttr(path!)}">${scriptSafe(content, type)}</script>`;
        })(),
      });
    } else if (type === "importmap" && body.includes('"fs:')) {
      blocks.push({ start, end, replacement: Promise.resolve(`<script${rewriteAttrs(attrs, ctx)}>${rewriteImportMap(body, ctx)}</script>`) });
    } else if (src?.startsWith("fs:")) {
      blocks.push({ start, end, replacement: Promise.resolve(`<script${rewriteAttrs(attrs, ctx)}>${body}</script>`) });
    }
  }
  let out = "";
  let at = 0;
  for (const b of blocks) {
    out += rewriteRest(html.slice(at, b.start), ctx) + (await b.replacement);
    at = b.end;
  }
  return out + rewriteRest(html.slice(at), ctx);
}

/** Rewrites tags and <style> blocks outside the handled <script> elements. Script bodies are left alone. */
function rewriteRest(html: string, ctx: RewriteContext): string {
  if (!html.includes("fs:")) return html;
  const parts = html.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/i);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) {
        // An untouched script element: only its opening tag's attributes are rewritten.
        return part.replace(/^<script\b([^>]*)>/i, (_m, a: string) => `<script${rewriteAttrs(a, ctx)}>`);
      }
      return part
        .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_m, open: string, css: string, close: string) => open + rewriteCss(css, ctx) + close)
        .replace(/<([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*?)(\/?)>/g, (m, tag: string, attrs: string, slash: string) =>
          attrs.includes("fs:") ? `<${tag}${rewriteAttrs(attrs, ctx)}${slash}>` : m,
        );
    })
    .join("");
}
