"use client";
// What the tree and the opened folder share: the listings, which folders are open, and everything that moves, renames or uploads.
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, type ListEntry } from "./api";
import { fileHref, isUnder, joinTo, nameOf, parentOf, renamed, rootOf, same } from "./paths";
import type { Section } from "./shell";
import { type Selection, uploadAll } from "./upload";

/** Listings by lowercased folder path. */
type Lists = Record<string, ListEntry[]>;

export interface Notice {
  tone: "success" | "error" | "info";
  text: string;
  undo?: () => void;
}

export interface Files {
  lists: Lists;
  load: (folder: string) => void;
  isOpen: (folder: string) => boolean;
  setOpen: (folders: string[], open: boolean) => void;
  /** Counts the changes, for those who show something that is not in `lists`. */
  revision: number;
  /** Something changed: loads again what is shown. */
  refresh: () => void;
  /** Moves or renames. False if it was refused or called off. */
  move: (from: string, to: string) => Promise<boolean>;
  upload: (folder: string, picked: Selection | Promise<Selection>) => Promise<void>;
  /** The file being edited: it is not moved or loaded again meanwhile. */
  editing: RefObject<string | null>;
  /** The last move of what was opened, which is not looked for at its old address while the new one is on its way. */
  moved: RefObject<{ from: string; to: string } | null>;
  notice: Notice | null;
  setNotice: (notice: Notice | null) => void;
  /** The drop target under the pointer (see components/drag.tsx). */
  target: string | null;
  setTarget: (id: string | null) => void;
}

const FilesContext = createContext<Files | null>(null);
export const useFiles = () => useContext(FilesContext)!;

const OPEN_KEY = "cw.files.open";
const byName = (a: ListEntry, b: ListEntry) => a.path.localeCompare(b.path);
const text = (err: unknown) => (err instanceof ApiError ? err.message : String(err));

/** The listings as they will be after a move, so that it shows at once. */
function relocate(lists: Lists, from: string, to: string): Lists {
  const rename = (e: ListEntry): ListEntry => {
    const path = renamed(e.path, from, to);
    return { ...e, path, name: nameOf(path) };
  };
  const moved = lists[parentOf(from).toLowerCase()]?.find((e) => same(e.path, from));
  const next: Lists = {};
  for (const [folder, entries] of Object.entries(lists)) next[renamed(folder, from, to).toLowerCase()] = entries.filter((e) => !same(e.path, from)).map(rename);
  const parent = parentOf(to).toLowerCase();
  if (moved && next[parent]) next[parent] = [...next[parent], rename(moved)].sort(byName);
  return next;
}

function savedOpen(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export function FilesProvider({ section, children }: { section: Section; children: ReactNode }) {
  const router = useRouter();
  const [lists, setLists] = useState<Lists>({});
  const [open, setOpenPaths] = useState<string[]>(savedOpen);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const editing = useRef<string | null>(null);
  const moved = useRef<{ from: string; to: string } | null>(null);
  const now = useRef({ lists, open });
  now.current = { lists, open };
  /** Answers asked for before a move are about what was. */
  const epoch = useRef(0);

  const load = useCallback((folder: string) => {
    const asked = epoch.current;
    api
      .get<{ entries: ListEntry[] }>("/fs/list", { path: folder, depth: 1 })
      .then((r) => r.entries)
      // Gone, or no longer ours to see. Anything else passes, and what was shown stays.
      .catch((err) => (err instanceof ApiError && [400, 403, 404].includes(err.status) ? [] : null))
      .then((entries) => {
        if (entries && asked === epoch.current) setLists((l) => ({ ...l, [folder.toLowerCase()]: entries }));
      });
  }, []);

  useEffect(() => localStorage.setItem(OPEN_KEY, JSON.stringify(open)), [open]);
  const setOpen = useCallback((folders: string[], on: boolean) => {
    const keys = folders.map((f) => f.toLowerCase());
    setOpenPaths((all) => (keys.every((k) => all.includes(k) === on) ? all : on ? [...new Set([...all, ...keys])] : all.filter((p) => !keys.includes(p))));
  }, []);
  const isOpen = useCallback((folder: string) => open.includes(folder.toLowerCase()), [open]);

  const refresh = useCallback(() => {
    // Only what has been shown; a tree nobody has opened loads nothing.
    for (const folder of Object.keys(now.current.lists)) if (folder === "/" || now.current.open.includes(folder)) load(folder);
    setRevision((n) => n + 1);
  }, [load]);

  // Agents change files too: look again when the files or the app are shown again.
  const first = useRef(true);
  useEffect(() => {
    if (section !== "files") return;
    if (first.current) first.current = false;
    else refresh();
  }, [section, refresh]);
  useEffect(() => {
    const seen = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [refresh]);

  // Good news goes away by itself.
  useEffect(() => {
    if (notice?.tone !== "success") return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  const move = useCallback(
    async (from: string, to: string, asked = false): Promise<boolean> => {
      if (from === to) return true;
      const find = (path: string) => now.current.lists[parentOf(path).toLowerCase()]?.find((e) => same(e.path, path));
      const folder = parentOf(to);
      const renames = same(folder, parentOf(from));
      if (editing.current && isUnder(editing.current, from)) {
        setNotice({ tone: "error", text: `Save or cancel your changes in ${nameOf(editing.current)} first.` });
        return false;
      }
      if (!asked) {
        const into = find(folder)?.sharing;
        const question = renames
          ? find(from)?.app && !same(from, to) && "Renaming an app changes its address: links, bookmarks and home screen icons to it stop working. Rename it?"
          : rootOf(from) !== rootOf(to)
            ? `Move ${nameOf(from)} to ${folder}? It will then belong to @${rootOf(to)}.`
            : into && into.from !== find(from)?.sharing?.from && `${folder} is ${into.level}, so others will also reach ${nameOf(from)}. Move it there?`;
        if (question && !confirm(question)) return false;
      }
      epoch.current++;
      setLists((l) => relocate(l, from, to));
      setOpenPaths((all) => all.map((p) => renamed(p, from, to).toLowerCase()));
      try {
        await api.send("POST", "/fs/move", { from, to });
      } catch (err) {
        epoch.current++;
        setLists((l) => relocate(l, to, from));
        setOpenPaths((all) => all.map((p) => renamed(p, to, from).toLowerCase()));
        refresh();
        setNotice({ tone: "error", text: text(err) });
        return false;
      }
      const at = "/" + window.location.pathname.split("/").slice(2).map(decodeURIComponent).join("/");
      if (window.location.pathname.startsWith("/f/") && isUnder(at, from)) {
        moved.current = { from, to };
        router.replace(fileHref(renamed(at, from, to)) + window.location.search);
      }
      refresh();
      setNotice({
        tone: "success",
        text: renames ? `Renamed ${nameOf(from)} to ${nameOf(to)}.` : `Moved ${nameOf(from)} to ${folder}.`,
        undo: () => void move(to, from, true),
      });
      return true;
    },
    [refresh, router],
  );

  const upload = useCallback(
    async (folder: string, picked: Selection | Promise<Selection>) => {
      try {
        const { files, skipped } = await picked;
        const left = skipped.length ? ` Left out: ${skipped.join(", ")}.` : "";
        if (!files.length) return setNotice(left ? { tone: "info", text: `Nothing to upload.${left}` } : null);
        const progress = (done: number) => setNotice({ tone: "info", text: files.length === 1 ? `Uploading ${files[0]!.path}…` : `Uploading to ${folder}: ${done} of ${files.length} files…` });
        progress(0);
        const { done, failed } = await uploadAll(folder, files, progress);
        const why = failed.slice(0, 5).map((f) => `\n${f.path}: ${f.error}`);
        if (failed.length > 5) why.push(`\n… and ${failed.length - 5} more.`);
        const count = `${done} file${done === 1 ? "" : "s"}`;
        setNotice(
          failed.length
            ? { tone: "error", text: `Uploaded ${count} to ${folder}. ${failed.length} could not be uploaded:${why.join("")}${left && `\n${left.trim()}`}` }
            : { tone: "success", text: `Uploaded ${count} to ${folder}.${left}` },
        );
      } catch (err) {
        setNotice({ tone: "error", text: text(err) });
      }
      refresh();
    },
    [refresh],
  );

  const value = useMemo<Files>(
    () => ({ lists, load, isOpen, setOpen, revision, refresh, move: (from, to) => move(from, to), upload, editing, moved, notice, setNotice, target, setTarget }),
    [lists, load, isOpen, setOpen, revision, refresh, move, upload, notice, target],
  );
  return <FilesContext value={value}>{children}</FilesContext>;
}

/** Puts `path` into `folder` under the same name. */
export const moveInto = (files: Files, path: string, folder: string) => files.move(path, joinTo(folder, nameOf(path)));
