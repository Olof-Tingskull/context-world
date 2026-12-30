"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AlertsBell } from "./AppKeys";
import { ChatIcon, DashboardIcon, FolderIcon, MenuIcon, PlugIcon } from "./Icons";
import { NotificationPrompt } from "./Notifications";
import { Avatar, Logo } from "./ui";

/** The app's top bar: logo, sections (dashboard, files, chat), the page's own `actions`, Connect Claude and the user. */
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
      <nav className="mr-auto ml-1 flex items-center gap-1 sm:ml-3" aria-label="Sections">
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
