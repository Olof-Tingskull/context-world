"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, type ListEntry } from "@/lib/api";
import { ChevronIcon, EntryIcon } from "./Icons";
import { Skeleton } from "./ui";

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
      <div
        className={`group flex h-7 items-center gap-1.5 rounded-md pr-2 text-[13px] ${isSel ? "bg-white font-medium text-stone-900 shadow-xs ring-1 ring-stone-200" : "text-stone-700 hover:bg-stone-200/60"}`}
        style={{ paddingLeft: depth * 14 + 4 }}
      >
        {canOpen ? (
          <button className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-stone-400 hover:bg-stone-200 hover:text-stone-700" onClick={() => setOpen(!open)} aria-label={open ? "Collapse" : "Expand"} aria-expanded={open}>
            <ChevronIcon open={open} />
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <Link href={`/f${entry.path}`} className={`flex min-w-0 flex-1 items-center gap-1.5 self-stretch ${entry.access === "none" ? "text-stone-400" : ""}`} title={entry.purpose || entry.name}>
          <EntryIcon entry={entry} />
          <span className="truncate">{entry.name}</span>
        </Link>
        {entry.access !== "owner" && entry.access !== "none" && <span className="ml-auto shrink-0 rounded px-1 text-[10px] font-medium tracking-wide text-stone-400 uppercase">{entry.access}</span>}
      </div>
      {open && children && children.length > 0 && (
        <div className="mt-px flex flex-col gap-px">
          {children.map((c) => (
            <Node key={c.path} entry={c} selected={selected} depth={depth + 1} refreshKey={refreshKey} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Tree({ selected, refreshKey }: { selected: string; refreshKey: number }) {
  const [roots, setRoots] = useState<ListEntry[] | null>(null);
  useEffect(() => {
    api.get<{ entries: ListEntry[] }>("/fs/list", { path: "/", depth: 1 }).then((r) => setRoots(r.entries));
  }, [refreshKey]);
  if (!roots)
    return (
      <div className="flex flex-col gap-2 px-2 py-1" aria-label="Loading">
        {[70, 55, 62, 48].map((w, i) => (
          <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  return (
    <div className="flex flex-col gap-px">
      {roots.map((r) => (
        <Node key={r.path} entry={r} selected={selected} depth={0} refreshKey={refreshKey} />
      ))}
    </div>
  );
}
