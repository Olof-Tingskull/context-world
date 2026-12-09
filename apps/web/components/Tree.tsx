"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, type ListEntry } from "@/lib/api";

function icon(e: ListEntry, open: boolean): string {
  if (e.kind === "folder") return e.app ? "▣" : open ? "▾" : "▸";
  switch (e.fileKind) {
    case "pdf":
      return "📄";
    case "image":
      return "🖼";
    case "sqlite":
      return "🗄";
    default:
      return e.name.endsWith(".html") ? "🌐" : "·";
  }
}

function Node({ entry, selected, depth, refreshKey }: { entry: ListEntry; selected: string; depth: number; refreshKey: number }) {
  const isAncestor = selected.toLowerCase() === entry.path.toLowerCase() || selected.toLowerCase().startsWith(entry.path.toLowerCase() + "/");
  const [open, setOpen] = useState(isAncestor);
  const [children, setChildren] = useState<ListEntry[] | null>(null);
  const canOpen = entry.kind === "folder" && entry.access !== "use";

  const load = useCallback(() => {
    if (!canOpen) return;
    api
      .get<{ entries: ListEntry[] }>("/fs/list", { path: entry.path, depth: 1 })
      .then((r) => setChildren(r.entries))
      .catch(() => setChildren([]));
  }, [entry.path, canOpen]);

  useEffect(() => {
    if (isAncestor) setOpen(true);
  }, [isAncestor]);
  useEffect(() => {
    if (open) load();
  }, [open, load, refreshKey]);

  const isSel = selected.toLowerCase() === entry.path.toLowerCase();
  return (
    <div>
      <div className={`flex items-center gap-1 rounded px-1 py-0.5 text-sm ${isSel ? "bg-stone-200 font-medium" : "hover:bg-stone-100"}`} style={{ paddingLeft: depth * 12 + 4 }}>
        <button className="w-4 shrink-0 text-center text-xs text-stone-500" onClick={() => canOpen && setOpen(!open)} aria-label="toggle">
          {icon(entry, open)}
        </button>
        <Link href={`/f${entry.path}`} className={`truncate ${entry.access === "none" ? "text-stone-400" : ""}`} title={entry.purpose}>
          {entry.name}
        </Link>
        {entry.access !== "owner" && entry.access !== "none" && <span className="ml-auto shrink-0 text-[10px] uppercase text-stone-400">{entry.access}</span>}
      </div>
      {open && children && children.map((c) => <Node key={c.path} entry={c} selected={selected} depth={depth + 1} refreshKey={refreshKey} />)}
    </div>
  );
}

export function Tree({ selected, refreshKey }: { selected: string; refreshKey: number }) {
  const [roots, setRoots] = useState<ListEntry[] | null>(null);
  useEffect(() => {
    api.get<{ entries: ListEntry[] }>("/fs/list", { path: "/", depth: 1 }).then((r) => setRoots(r.entries));
  }, [refreshKey]);
  if (!roots) return <div className="p-2 text-sm text-stone-400">Loading…</div>;
  return (
    <div className="py-1">
      {roots.map((r) => (
        <Node key={r.path} entry={r} selected={selected} depth={0} refreshKey={refreshKey} />
      ))}
    </div>
  );
}
