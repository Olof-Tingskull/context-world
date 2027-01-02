"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { ListEntry } from "@/lib/api";
import { useFiles } from "@/lib/files";
import { canChange, canMove, fileHref, isUnder, joinTo, parentOf, same } from "@/lib/paths";
import { useDragSource, useDropTarget } from "./drag";
import { ChevronIcon, EntryIcon } from "./Icons";
import { NameInput } from "./NameInput";
import { OpenApp, sharingLabel } from "./Sharing";
import { Skeleton } from "./ui";

/** How long something is held over a closed folder before it opens. */
const OPEN_AFTER_MS = 650;

function Node({ entry, selected, depth }: { entry: ListEntry; selected: string; depth: number }) {
  const files = useFiles();
  const dragSource = useDragSource();
  const dropTarget = useDropTarget();
  const [naming, setNaming] = useState(false);
  const { load, setOpen } = files;
  const canOpen = entry.kind === "folder" && entry.access !== "use";
  const open = canOpen && files.isOpen(entry.path);
  const children = files.lists[entry.path.toLowerCase()];

  useEffect(() => {
    if (open) load(entry.path);
  }, [open, load, entry.path]);

  const drop = dropTarget("tree", entry.path, canOpen && canChange(entry));
  const { over } = drop;
  useEffect(() => {
    if (!over || open) return;
    const t = setTimeout(() => setOpen([entry.path], true), OPEN_AFTER_MS);
    return () => clearTimeout(t);
  }, [over, open, setOpen, entry.path]);

  const isSel = same(selected, entry.path);
  const label = sharingLabel(entry);
  const look = isSel ? "bg-white font-medium text-stone-900 shadow-xs ring-1 ring-stone-200" : "text-stone-700 hover:bg-stone-200/60";
  const rename = canMove(entry) ? () => setNaming(true) : undefined;
  return (
    // A file takes nothing: what is dropped on it goes to the folder it is in.
    <div {...(entry.kind === "folder" ? drop.props : {})} className={over ? "rounded-md bg-indigo-50 ring-1 ring-indigo-300" : ""}>
      <div className={`group flex h-7 items-center gap-1.5 rounded-md pr-2 text-[13px] ${look}`} style={{ paddingLeft: depth * 14 + 4 }} {...(naming ? {} : dragSource(entry))}>
        {canOpen ? (
          <button
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-stone-400 hover:bg-stone-200 hover:text-stone-700"
            onClick={() => setOpen([entry.path], !open)}
            aria-label={open ? "Collapse" : "Expand"}
            aria-expanded={open}
          >
            <ChevronIcon open={open} />
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        {naming ? (
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <EntryIcon entry={entry} />
            <NameInput
              name={entry.name}
              isFile={entry.kind === "file"}
              className="h-6"
              onDone={(name) => {
                setNaming(false);
                if (name) void files.move(entry.path, joinTo(parentOf(entry.path), name));
              }}
            />
          </span>
        ) : (
          <Link
            href={fileHref(entry.path)}
            draggable={false}
            className={`flex min-w-0 flex-1 items-center gap-1.5 self-stretch ${entry.access === "none" ? "text-stone-400" : ""}`}
            title={[entry.purpose || entry.name, rename && "Double-click to rename, drag to move."].filter(Boolean).join("\n")}
            onDoubleClick={rename}
            onKeyDown={(e) => e.key === "F2" && rename?.()}
          >
            <EntryIcon entry={entry} />
            <span className="truncate">{entry.name}</span>
          </Link>
        )}
        {label && (
          <span className={`shrink-0 text-[10px] font-medium tracking-wide uppercase ${label.color}`} title={label.title}>
            {label.text}
          </span>
        )}
        <OpenApp entry={entry} />
      </div>
      {open && children && children.length > 0 && (
        <div className="mt-px flex flex-col gap-px">
          {children.map((c) => (
            <Node key={c.path} entry={c} selected={selected} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Tree({ selected }: { selected: string }) {
  const { lists, load, setOpen } = useFiles();
  useEffect(() => load("/"), [load]);
  // Opens the way to what is selected, and the selected folder itself.
  useEffect(() => {
    const parts = selected.split("/").filter(Boolean);
    setOpen(
      parts.map((_, i) => "/" + parts.slice(0, i + 1).join("/")),
      true,
    );
  }, [selected, setOpen]);
  const roots = lists["/"];
  if (!roots)
    return (
      <div className="appear-late flex flex-col gap-2 px-2 py-1" aria-label="Loading">
        {[70, 55, 62, 48].map((w, i) => (
          <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  return (
    <div className="flex flex-col gap-px">
      {roots.map((r) => (
        <Node key={r.path} entry={r} selected={selected} depth={0} />
      ))}
    </div>
  );
}

/** Picks a folder to move `path` to. Only folders that take it can be picked. */
export function FolderPicker({ path, picked, onPick }: { path: string; picked: string; onPick: (folder: string) => void }) {
  const { lists, load } = useFiles();
  const [open, setOpen] = useState<string[]>(() => {
    const parts = parentOf(path).split("/").filter(Boolean);
    return parts.map((_, i) => ("/" + parts.slice(0, i + 1).join("/")).toLowerCase());
  });
  useEffect(() => {
    load("/");
    for (const folder of open) load(folder);
  }, [load, open]);
  const level = (folder: string, depth: number): React.ReactNode =>
    lists[folder.toLowerCase()]
      ?.filter((e) => e.kind === "folder" && e.access !== "use" && !isUnder(e.path, path))
      .map((e) => {
        const key = e.path.toLowerCase();
        const isOpen = open.includes(key);
        const label = sharingLabel(e);
        return (
          <div key={e.path}>
            <div
              className={`flex h-9 items-center gap-1 rounded-md pr-2 text-sm sm:h-8 ${same(picked, e.path) ? "bg-indigo-50 text-indigo-900 ring-1 ring-indigo-200" : "hover:bg-stone-100"}`}
              style={{ paddingLeft: depth * 16 + 4 }}
            >
              <button
                type="button"
                className="flex h-7 w-7 shrink-0 items-center justify-center text-stone-400 hover:text-stone-700"
                onClick={() => setOpen((all) => (isOpen ? all.filter((p) => p !== key) : [...all, key]))}
                aria-label={isOpen ? "Collapse" : "Expand"}
                aria-expanded={isOpen}
              >
                <ChevronIcon open={isOpen} />
              </button>
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-left disabled:text-stone-400"
                disabled={!canChange(e)}
                aria-pressed={same(picked, e.path)}
                onClick={() => onPick(e.path)}
              >
                <EntryIcon entry={e} />
                <span className="truncate">{e.name}</span>
              </button>
              {label && <span className={`shrink-0 text-[10px] font-medium tracking-wide uppercase ${label.color}`}>{label.text}</span>}
            </div>
            {isOpen && level(e.path, depth + 1)}
          </div>
        );
      });
  return <div className="max-h-[45vh] overflow-auto rounded-lg border border-stone-200 p-1">{level("/", 0)}</div>;
}
