"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { AlertsBell } from "./AppKeys";
import { ChatIcon, DashboardIcon, EntryIcon, FolderIcon, MenuIcon, PlugIcon, SearchIcon } from "./Icons";
import { NotificationPrompt } from "./Notifications";
import { Avatar, Logo, Spinner } from "./ui";

/** Renders a search snippet, highlighting the «matched» words. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/[«»]/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="rounded-sm bg-amber-100 px-0.5 text-stone-900">
            {p}
          </mark>
        ) : (
          p
        ),
      )}
    </>
  );
}

export function Search() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ path: string; snippet: string; purpose: string }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const t = setTimeout(
      () =>
        api
          .get<{ hits: NonNullable<typeof hits> }>("/fs/search", { q, limit: 12 })
          .then((r) => setHits(r.hits))
          .catch(() => setHits([]))
          .finally(() => setLoading(false)),
      250,
    );
    return () => clearTimeout(t);
  }, [q]);

  // "/" focuses search; Escape and clicks outside close the results.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    const click = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", click);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("mousedown", click);
    };
  }, []);

  const show = open && q.trim().length >= 2;
  return (
    <div className="relative w-full" ref={box}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-stone-400" />
      <input
        ref={input}
        className="input w-full pr-8 pl-8"
        placeholder="Search"
        value={q}
        onChange={(e) => (setQ(e.target.value), setOpen(true))}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => e.key === "Escape" && (setOpen(false), input.current?.blur())}
        aria-label="Search"
      />
      <span className="absolute top-1/2 right-2 hidden -translate-y-1/2 sm:block">{loading ? <Spinner className="h-3.5 w-3.5 text-stone-400" /> : !q && <kbd className="kbd">/</kbd>}</span>
      {show && hits && (
        <div className="absolute right-0 left-0 z-40 mt-1.5 max-h-[70vh] overflow-auto rounded-xl border border-stone-200 bg-white p-1 shadow-xl">
          {hits.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-stone-500">No matches for “{q.trim()}”</div>
          ) : (
            hits.map((h) => (
              <Link
                key={h.path}
                href={`/f${h.path}`}
                className="block rounded-lg px-3 py-2 hover:bg-stone-100 focus:bg-stone-100 focus:outline-none"
                onClick={() => (setQ(""), setOpen(false))}
              >
                <div className="flex items-center gap-2 text-sm font-medium text-stone-900">
                  <EntryIcon entry={{ name: h.path, kind: /\.[a-z0-9]+$/i.test(h.path) ? "file" : "folder" }} />
                  <span className="truncate">{h.path}</span>
                </div>
                {(h.snippet || h.purpose) && (
                  <div className="mt-0.5 line-clamp-2 pl-6 text-xs leading-5 text-stone-500">
                    <Snippet text={h.snippet || h.purpose} />
                  </div>
                )}
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** The app's top bar: logo, sections (files, chat), search, the page's own `actions`, Connect Claude and the user. */
export function TopBar({ handle, onMenu, onDashboard, actions }: { handle: string; onMenu?: () => void; onDashboard?: () => void; actions?: ReactNode }) {
  const pathname = usePathname();
  const section = pathname.startsWith("/chat") ? "chat" : pathname.startsWith("/dashboard") ? "dashboard" : "files";
  const tab = (active: boolean) => `inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium ${active ? "bg-stone-100 text-stone-900" : "text-stone-500 hover:bg-stone-50 hover:text-stone-900"}`;
  return (
    <>
    <header className="relative z-20 flex h-14 shrink-0 items-center gap-2 border-b border-stone-200 bg-white px-3 sm:gap-3 sm:px-4">
      {onMenu && (
        <button className="btn-icon md:hidden" onClick={onMenu} aria-label="Open navigation">
          <MenuIcon className="h-5 w-5" />
        </button>
      )}
      <Link href="/" className="shrink-0 rounded-lg" aria-label="Home">
        <span className="sm:hidden">
          <Logo withName={false} />
        </span>
        <span className="hidden sm:block">
          <Logo />
        </span>
      </Link>
      <nav className="ml-1 flex items-center gap-1 sm:ml-3" aria-label="Sections">
        <Link href="/dashboard" onClick={onDashboard} className={tab(section === "dashboard")} aria-current={section === "dashboard" ? "page" : undefined} aria-label="Dashboard">
          <DashboardIcon /> <span className="hidden sm:inline">Dashboard</span>
        </Link>
        <Link href={`/f/${handle}`} className={tab(section === "files")} aria-current={section === "files" ? "page" : undefined}>
          <FolderIcon /> <span className="hidden sm:inline">Files</span>
        </Link>
        <Link href="/chat" className={tab(section === "chat")} aria-current={section === "chat" ? "page" : undefined}>
          <ChatIcon /> <span className="hidden sm:inline">Chat</span>
        </Link>
      </nav>
      <div className="mx-auto w-full max-w-lg min-w-0 flex-1">
        <Search />
      </div>
      {actions}
      <AlertsBell />
      <Link href="/settings" className="btn-ghost hidden lg:inline-flex" title="Notifications and connecting Claude">
        <PlugIcon /> Settings
      </Link>
      <Link href="/settings" className="flex shrink-0 items-center gap-2 rounded-full text-sm text-stone-600 hover:text-stone-900" title={`@${handle}: settings and notifications`} aria-label="Settings and notifications">
        <Avatar name={handle} />
        <span className="hidden xl:inline">@{handle}</span>
      </Link>
    </header>
    <NotificationPrompt />
    </>
  );
}
