import type { ListEntry } from "./api";

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const joinTo = (folder: string, name: string) => (folder === "/" ? `/${name}` : `${folder}/${name}`);
export const rootOf = (path: string) => path.split("/")[1]?.toLowerCase() ?? "";
/** Paths are the same whatever the case. */
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const isUnder = (path: string, folder: string) => folder === "/" || same(path, folder) || path.toLowerCase().startsWith(folder.toLowerCase() + "/");
/** `path` as it is called once `from` has become `to`. */
export const renamed = (path: string, from: string, to: string) => (isUnder(path, from) ? to + path.slice(from.length) : path);
export const fileHref = (path: string) => `/f${path.split("/").map(encodeURIComponent).join("/")}`;

/** The two files every root has are found by name, so the server refuses to move them. */
const SPECIAL = /^\/[^/]+\/(memory\.md|dashboard\.html)$/i;

export const canChange = (e: Pick<ListEntry, "access" | "locked">) => (e.access === "owner" || e.access === "write") && !e.locked;
export const canMove = (e: Pick<ListEntry, "access" | "locked" | "path">) => canChange(e) && parentOf(e.path) !== "/" && !SPECIAL.test(e.path);
