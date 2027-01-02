"use client";
// The user's chats and the models they can use, shared by the left panel, the chat and the chat beside a page.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import type { Chat, Part, ProviderInfo } from "./chat";

interface Chats {
  /** Null until they have been loaded. Last used first. */
  chats: Chat[] | null;
  reloadChats: () => void;
  catalog: ProviderInfo[] | null;
  /** Asks for the models, once. */
  loadCatalog: () => void;
}

const ChatsContext = createContext<Chats | null>(null);

export function ChatsProvider({ children }: { children: ReactNode }) {
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [catalog, setCatalog] = useState<ProviderInfo[] | null>(null);
  const asked = useRef(false);

  const reloadChats = useCallback(() => {
    api
      .get<{ chats: Chat[] }>("/chats")
      .then((r) => setChats(r.chats))
      .catch(() => setChats((c) => c ?? []));
  }, []);
  const loadCatalog = useCallback(() => {
    if (asked.current) return;
    asked.current = true;
    api
      .get<{ providers: ProviderInfo[] }>("/chat/catalog")
      .then((r) => setCatalog(r.providers))
      .catch(() => {
        asked.current = false;
        setCatalog([]);
      });
  }, []);

  useEffect(() => {
    reloadChats();
    const seen = () => document.visibilityState === "visible" && reloadChats();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [reloadChats]);

  const value = useMemo(() => ({ chats, reloadChats, catalog, loadCatalog }), [chats, reloadChats, catalog, loadCatalog]);
  return <ChatsContext value={value}>{children}</ChatsContext>;
}

/** With `models`, for those who show the conversation itself. */
export function useChats(models = false): Chats {
  const value = useContext(ChatsContext)!;
  const { loadCatalog } = value;
  useEffect(() => {
    if (models) loadCatalog();
  }, [models, loadCatalog]);
  return value;
}

/** Tools that change no files. */
const READ_ONLY = new Set(["list", "read", "search", "grep", "info", "history", "query", "notify", "reminders", "cancel_reminder"]);

/** What an answer changed in the tree: the tool and the path it was given. */
export function changesIn(parts: Part[]): { tool: string; path: string }[] {
  return parts.flatMap((p) =>
    p.type === "tool" && p.status === "done" && !READ_ONLY.has(p.name) ? [{ tool: p.name, path: String((p.input as { path?: unknown } | null)?.path ?? "").toLowerCase() }] : [],
  );
}
