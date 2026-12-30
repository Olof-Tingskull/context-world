"use client";
import { useEffect, useRef } from "react";

/** A name being edited in place. Enter or a click elsewhere keeps it, Escape does not (null). */
export function NameInput({ name, isFile, onDone, className = "" }: { name: string; isFile: boolean; onDone: (name: string | null) => void; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    // Only what comes before the extension, which has to stay the same kind.
    const dot = isFile ? name.lastIndexOf(".") : -1;
    input.current?.focus();
    input.current?.setSelectionRange(0, dot > 0 ? dot : name.length);
  }, [name, isFile]);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = input.current?.value.trim() ?? "";
    onDone(keep && next && next !== name ? next : null);
  };
  return (
    <input
      ref={input}
      defaultValue={name}
      className={`min-w-0 flex-1 rounded border border-indigo-400 bg-white px-1 text-stone-900 ring-2 ring-indigo-100 outline-none ${className}`}
      aria-label={`New name for ${name}`}
      spellCheck={false}
      onChange={(e) => {
        const clean = e.target.value.replace(/[/\\]/g, "");
        if (clean !== e.target.value) e.target.value = clean;
      }}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
    />
  );
}
