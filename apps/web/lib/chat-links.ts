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

/** Markdown ends a link target at the first space, so paths with spaces are put in <>, and a path alone in <> becomes a link. Code is left alone. */
export function wrapSpacedPaths(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((s, i) => (i % 2 ? s : s.replace(/\]\(((?:fs:)?\/(?:[^()<>"\n]|\([^()<>"\n]*\))*)\)/g, (m, p: string) => (/\s/.test(p.trim()) ? `](<${p.trim()}>)` : m))
        .replace(/(?<!\]\()<(\/[^\s/<>]+\/[^<>\n]+)>/g, (_, p: string) => `[${p.replace(/\/$/, "").split("/").pop()}](<${p}>)`)))
    .join("");
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

/** The tree path that a piece of inline code is, or null. Only the user's own root and /system: `/etc/hosts` is not a file here. */
export function codePath(code: string, handle: string): string | null {
  const path = code.trim().replace(/\/+$/, "");
  const first = path.split("/")[1]?.toLowerCase();
  if (!path.startsWith("/") || (first !== handle.toLowerCase() && first !== "system")) return null;
  // Patterns and placeholders (/olof/notes/*.md, /olof/<name>) name no single file.
  return /[*<>{}\n]|\/\/|\.\.\./.test(path) ? null : path;
}

/** Remark plugin: models often write a path as code instead of linking it, so such code becomes a link, unless it is in one already. */
export function linkCodePaths({ handle }: { handle: string }) {
  const walk = (node: MdNode) => {
    if (node.type === "link" || node.type === "linkReference") return;
    // A node without children must stay without: the field alone makes it another kind of node to those who draw it.
    if (!node.children) return;
    node.children = node.children.map((c) => {
      const path = c.type === "inlineCode" ? codePath(c.value ?? "", handle) : null;
      if (path) return { type: "link", url: `/f${path.split("/").map(encodeURIComponent).join("/")}`, children: [c] };
      walk(c);
      return c;
    });
  };
  return walk;
}
