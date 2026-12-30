// Links in chat answers. Models link files by tree path (/olof/notes/a b.pdf), which is not a URL of the web app.
import { defaultUrlTransform } from "react-markdown";

/** First segments that are the web app's own pages; every other absolute path is a tree path. */
const ROUTES = new Set(["f", "s", "chat", "dashboard", "settings", "login"]);
const SERVER = new Set(["api", "auth", "mcp", "oauth", "apps", ".well-known", "_next"]);

/** Lets fs: links through; react-markdown otherwise empties unknown protocols. */
export const chatUrl = (url: string) => (url.startsWith("fs:/") ? url : defaultUrlTransform(url));

/** The web app's address for a link, or null when it leads elsewhere. `href` is already percent-encoded by the Markdown parser. */
export function internalHref(href: string): string | null {
  const path = href.startsWith("fs:/") ? href.slice(3) : href;
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const first = path.split(/[/?#]/)[1] ?? "";
  if (SERVER.has(first)) return null;
  return ROUTES.has(first) ? path : `/f${path}`;
}

/** Markdown ends a link target at the first space, so paths with spaces are put in <>. Code is left alone. */
export function wrapSpacedPaths(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((s, i) => (i % 2 ? s : s.replace(/\]\(((?:fs:)?\/(?:[^()<>"\n]|\([^()<>"\n]*\))*)\)/g, (m, p: string) => (/\s/.test(p.trim()) ? `](<${p.trim()}>)` : m))))
    .join("");
}
