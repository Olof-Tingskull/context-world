"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PlugIcon } from "./Icons";
import { Tree } from "./Tree";
import { Logo } from "./ui";

/**
 * The file tree. On phones it is always a drawer that slides in from the left; on wider screens it is a column
 * beside the page, unless `drawerOnly` (then it is not shown there at all).
 */
export function FilesNav({ open, onClose, selected, refreshKey, drawerOnly = false }: { open: boolean; onClose: () => void; selected: string; refreshKey: string; drawerOnly?: boolean }) {
  // A drawer nobody has opened loads nothing.
  const [used, setUsed] = useState(!drawerOnly);
  useEffect(() => {
    if (open) setUsed(true);
  }, [open]);
  const wide = drawerOnly ? "md:hidden" : "md:visible md:static md:z-auto md:w-64 md:translate-x-0 md:shadow-none lg:w-72";
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-stone-900/30 md:hidden" onClick={onClose} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] shrink-0 flex-col border-r border-stone-200 bg-stone-50 shadow-xl transition-[translate,visibility] duration-200 ${wide} ${open ? "visible translate-x-0" : "invisible -translate-x-full"}`}
        aria-label="File tree"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-stone-200 px-3 md:hidden">
          <Logo />
          <button className="btn-icon" onClick={onClose} aria-label="Close navigation">
            <span className="text-lg leading-none">×</span>
          </button>
        </div>
        <div className="label px-4 pt-4 pb-1.5">Files</div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-4">{used && <Tree selected={selected} refreshKey={refreshKey} />}</div>
        <div className="border-t border-stone-200 p-2 lg:hidden">
          <Link href="/settings" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-stone-600 hover:bg-stone-200/60 hover:text-stone-900">
            <PlugIcon /> Connect Claude
          </Link>
        </div>
      </aside>
    </>
  );
}
