"use client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AlertIcon, CheckIcon, CopyIcon, MoreIcon } from "./Icons";

/** Small round spinner in currentColor. */
export function Spinner({ className = "" }: { className?: string }) {
  return <span className={`inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent ${className}`} aria-hidden="true" />;
}

/** Centered spinner for a whole page or panel while it loads. */
export function Loading({ label = "Loading…", className = "" }: { label?: string; className?: string }) {
  return (
    <div className={`appear-late flex items-center justify-center gap-2 py-16 text-sm text-stone-400 ${className}`} role="status">
      <Spinner />
      {label}
    </div>
  );
}

export function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <div className={`animate-pulse rounded bg-stone-200/70 ${className}`} style={style} />;
}

/** An error or notice box. Errors from the API are written to be read, so they keep their line breaks. */
export function Alert({ children, tone = "error", className = "" }: { children: ReactNode; tone?: "error" | "info" | "warning" | "success"; className?: string }) {
  const tones = {
    error: "border-red-200 bg-red-50 text-red-800",
    info: "border-indigo-200 bg-indigo-50 text-indigo-800",
    warning: "border-amber-200 bg-amber-50 text-amber-900",
    success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  };
  return (
    <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${tones[tone]} ${className}`} role={tone === "error" ? "alert" : "status"}>
      {tone === "error" && <AlertIcon className="mt-0.5" />}
      <div className="min-w-0 flex-1 break-words whitespace-pre-wrap">{children}</div>
    </div>
  );
}

export function EmptyState({ icon, title, children, className = "" }: { icon?: ReactNode; title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col items-center rounded-xl border border-dashed border-stone-300 bg-white/60 px-6 py-12 text-center ${className}`}>
      {icon && <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-stone-100 text-stone-500">{icon}</div>}
      <div className="text-sm font-medium text-stone-800">{title}</div>
      {children && <div className="mt-1 max-w-sm text-sm text-stone-500">{children}</div>}
    </div>
  );
}

const BADGE = {
  neutral: "bg-stone-100 text-stone-600 ring-stone-200",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  red: "bg-red-50 text-red-700 ring-red-200",
  violet: "bg-violet-50 text-violet-700 ring-violet-200",
  amber: "bg-amber-50 text-amber-800 ring-amber-200",
  indigo: "bg-indigo-50 text-indigo-700 ring-indigo-200",
};
export function Badge({ children, tone = "neutral", className = "" }: { children: ReactNode; tone?: keyof typeof BADGE; className?: string }) {
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${BADGE[tone]} ${className}`}>{children}</span>;
}

/** The context-world mark: a small tree of nodes. */
export function Logo({ withName = true, className = "" }: { withName?: boolean; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-stone-900 text-white shadow-sm">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
          <circle cx="6" cy="6" r="2.2" fill="currentColor" />
          <circle cx="18" cy="12" r="2.2" fill="currentColor" />
          <circle cx="18" cy="19" r="2.2" fill="currentColor" />
          <path d="M6 8.5V17a2 2 0 0 0 2 2h7.5M6 10a2 2 0 0 0 2 2h7.5" />
        </svg>
      </span>
      {withName && <span className="font-semibold tracking-tight text-stone-900">context-world</span>}
    </span>
  );
}

/** Centered card used by the login, handle and consent screens. */
export function AuthCard({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className="flex min-h-full flex-col items-center justify-center px-4 py-12">
      <div className="mb-6">
        <Logo />
      </div>
      <div className={`card w-full p-6 sm:p-8 ${wide ? "max-w-md" : "max-w-sm"}`}>{children}</div>
    </main>
  );
}

/** Initial in a circle, standing in for a user avatar. */
export function Avatar({ name, className = "" }: { name: string; className?: string }) {
  const n = name.replace(/^@/, "");
  return (
    <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-700 uppercase ${className}`} aria-hidden="true">
      {n === "everyone" ? "∗" : n.slice(0, 1)}
    </span>
  );
}

/** Copies text and shows a check for a moment. */
export function CopyButton({ text, label = "Copy", className = "btn" }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? <CheckIcon className="text-emerald-600" /> : <CopyIcon />}
      {label && (done ? "Copied" : label)}
    </button>
  );
}

/** A "more actions" dropdown. Items close the menu when clicked. */
export function Menu({ items, label = "More actions" }: { items: { key?: string; label: string; icon?: ReactNode; onClick: () => void; danger?: boolean }[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <div className="relative" ref={ref}>
      <button className="btn px-2" aria-label={label} aria-expanded={open} title={label} onClick={() => setOpen(!open)}>
        <MoreIcon />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-max max-w-72 min-w-44 rounded-lg border border-stone-200 bg-white p-1 shadow-lg" role="menu">
          {items.map((it) => (
            <button
              key={it.key ?? it.label}
              role="menuitem"
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${it.danger ? "text-red-700 hover:bg-red-50" : "text-stone-700 hover:bg-stone-100"}`}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.icon}
              <span className="truncate">{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "3 min ago", "yesterday", or a date. */
export function relativeTime(iso: string): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
