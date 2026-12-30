"use client";
import { createContext, type RefObject, useContext } from "react";
import type { Me } from "./api";

export type Section = "dashboard" | "files" | "chat" | "settings";

export function sectionOf(pathname: string): Section {
  const first = pathname.split("/")[1];
  return first === "f" ? "files" : first === "chat" || first === "settings" ? first : "dashboard";
}

export interface Shell {
  me: Me;
  handle: string;
  /** The drawer with the files or the chats, on phones. */
  navOpen: boolean;
  setNavOpen: (open: boolean) => void;
  /** Where a section puts its own buttons in the top bar. */
  actions: HTMLElement | null;
  /** What a click on Dashboard does when it is already shown. */
  onDashboard: RefObject<(() => void) | null>;
}

export const ShellContext = createContext<Shell | null>(null);
export const useShell = () => useContext(ShellContext)!;
