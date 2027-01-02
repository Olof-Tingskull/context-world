"use client";
// The bar over the middle panel: what is shown, and whether it is shown itself or what is known about it.
import Link from "next/link";
import type { ReactNode } from "react";
import { fileHref } from "@/lib/paths";
import { useShell } from "@/lib/shell";
import { ChatPanelIcon } from "./Icons";

export type Mode = "view" | "info";

export const infoHref = (path: string) => `${fileHref(path)}?view=info`;

function Crumbs({ path }: { path: string }) {
  const parts = path.split("/").filter(Boolean).slice(0, -1);
  return (
    <nav className="hidden min-w-0 items-center text-[13px] text-stone-400 md:flex" aria-label="Breadcrumbs">
      {parts.map((p, i) => (
        <span key={i} className="flex min-w-0 shrink items-center">
          <Link href={fileHref("/" + parts.slice(0, i + 1).join("/"))} className="truncate rounded px-1 hover:bg-stone-100 hover:text-stone-900">
            {p}
          </Link>
          <span className="text-stone-300">/</span>
        </span>
      ))}
    </nav>
  );
}

const SWITCH = "inline-flex h-6 items-center rounded px-2.5 text-xs font-medium";

export function NodeBar({ path, mode, icon, title, children, menu, chat = false }: { path: string; mode: Mode; icon?: ReactNode; title?: string; children?: ReactNode; menu?: ReactNode; chat?: boolean }) {
  const { chatOpen, toggleChat } = useShell();
  const label = chatOpen ? "Close the chat" : "Chat beside the page";
  const tab = (m: Mode, href: string, text: string) => (
    <Link href={href} replace scroll={false} className={`${SWITCH} ${mode === m ? "bg-white text-stone-900 shadow-xs" : "text-stone-500 hover:text-stone-900"}`} aria-current={mode === m ? "true" : undefined}>
      {text}
    </Link>
  );
  return (
    <div className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-stone-200 bg-white pr-2 pl-3 sm:pl-4">
      <div className="flex min-w-0 flex-1 items-center">
        <Crumbs path={path} />
        <h1 className="flex min-w-12 shrink-0 items-center gap-1.5 truncate text-sm font-medium text-stone-900 max-md:shrink md:max-w-[70%] md:pl-1" title={path}>
          {icon}
          <span className="truncate">{title ?? path.split("/").pop()}</span>
        </h1>
      </div>
      {children}
      {path !== "/" && (
        <div className="inline-flex shrink-0 rounded-md bg-stone-100 p-0.5" role="group" aria-label="Show">
          {tab("view", fileHref(path), "View")}
          {tab("info", infoHref(path), "Info")}
        </div>
      )}
      {menu}
      {chat && (
        <button className={`btn-icon ${chatOpen ? "bg-stone-100 text-stone-900" : ""}`} onClick={toggleChat} aria-pressed={chatOpen} aria-label={label} title={label}>
          <ChatPanelIcon className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}
