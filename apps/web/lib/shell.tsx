"use client";
import { createContext, type RefObject, useContext, useEffect } from "react";
import type { Me } from "./api";
import type { Part } from "./chat";
import { same } from "./paths";

export type Section = "dashboard" | "files" | "chat" | "settings";

export const dashboardOf = (handle: string) => `/${handle}/dashboard.html`;

/** The tree path in an address of the files. */
export const pathOf = (pathname: string) => "/" + pathname.split("/").slice(2).filter(Boolean).map(decodeURIComponent).join("/");

/** Which section shows an address. The dashboard is a file like any other, but seen as a page it has a section of its own, which answers it. */
export function sectionOf(pathname: string, asPage: boolean, handle: string | null): Section {
  const first = pathname.split("/")[1];
  if (first === "f") return asPage && handle && same(pathOf(pathname), dashboardOf(handle)) ? "dashboard" : "files";
  return first === "chat" || first === "settings" ? first : "dashboard";
}

/** A page shown in the middle that the chat can be opened beside. */
export interface PageBeside {
  /** What the chat being open is remembered for. */
  key: string;
  /** The file shown just now. */
  path: () => string | null;
  /** The chat has answered. */
  onTurnEnd: (parts: Part[]) => void;
}

export interface Shell {
  me: Me;
  handle: string;
  /** The left panel (files and chats) as a drawer, on phones. */
  navOpen: boolean;
  setNavOpen: (open: boolean) => void;
  /** What a click on Dashboard does when it is already shown. */
  onDashboard: RefObject<(() => void) | null>;
  setPage: (change: (page: PageBeside | null) => PageBeside | null) => void;
  /** Whether the chat is open beside the page. It takes the place of the left panel. */
  chatOpen: boolean;
  toggleChat: () => void;
}

export const ShellContext = createContext<Shell | null>(null);
export const useShell = () => useContext(ShellContext)!;

/** Offers the chat beside `page` (memoized; null when what is shown is not a page) for as long as it is shown. */
export function usePageBeside(page: PageBeside | null) {
  const { setPage } = useShell();
  useEffect(() => {
    if (!page) return;
    setPage(() => page);
    return () => setPage((p) => (p === page ? null : p));
  }, [page, setPage]);
}
