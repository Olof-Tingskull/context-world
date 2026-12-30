"use client";
// The chat beside the dashboard: the same conversation as on the chat page, in a narrow panel (over the page on a phone).
// It stays mounted while closed, so a running answer and an unsent message are still there when it opens again.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Me } from "@/lib/api";
import type { Chat, Part, ProviderInfo } from "@/lib/chat";
import { Conversation } from "./Conversation";
import { ChatIcon, CloseIcon, EditIcon, ExternalIcon } from "./Icons";
import { Menu } from "./ui";

interface Props {
  me: Me;
  open: boolean;
  /** Seen just now: open, and the dashboard shown. */
  active: boolean;
  onClose: () => void;
  chatId: string | null;
  onChatId: (id: string | null) => void;
  page: () => string | null;
  onTurnEnd: (parts: Part[]) => void;
}

export function ChatPanel({ me, open, active, onClose, chatId, onChatId, page, onTurnEnd }: Props) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [catalog, setCatalog] = useState<ProviderInfo[] | null>(null);
  const panel = useRef<HTMLElement>(null);

  const reloadChats = useCallback(() => {
    api
      .get<{ chats: Chat[] }>("/chats")
      .then((r) => setChats(r.chats))
      .catch(() => {});
  }, []);

  useEffect(() => {
    api
      .get<{ providers: ProviderInfo[] }>("/chat/catalog")
      .then((r) => setCatalog(r.providers))
      .catch(() => setCatalog([]));
  }, []);

  useEffect(() => {
    if (!open) return;
    reloadChats();
    // Not on a phone, where it would bring up the keyboard over the chat.
    if (window.matchMedia("(min-width: 48rem)").matches) panel.current?.querySelector("textarea")?.focus();
  }, [open, reloadChats]);

  const title = chats.find((c) => c.id === chatId)?.title ?? (chatId ? "Chat" : "New chat");
  const earlier = chats.filter((c) => c.id !== chatId).slice(0, 8);
  return (
    <aside
      ref={panel}
      className={`${open ? "flex" : "hidden"} fixed inset-0 z-40 flex-col bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:static md:z-auto md:w-[35%] md:min-w-80 md:shrink-0 md:border-l md:border-stone-200 md:p-0`}
      aria-label="Chat"
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-100 pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-stone-700">{title}</h2>
        <button className="btn-icon" onClick={() => onChatId(null)} aria-label="New chat" title="New chat">
          <EditIcon />
        </button>
        <Link href={chatId ? `/chat/${chatId}` : "/chat"} className="btn-icon" aria-label="Open on the chat page" title="Open on the chat page">
          <ExternalIcon />
        </Link>
        <Menu label="Earlier chats" items={earlier.map((c) => ({ key: c.id, label: c.title, icon: <ChatIcon />, onClick: () => onChatId(c.id) }))} />
        <button className="btn-icon" onClick={onClose} aria-label="Close the chat" title="Close the chat">
          <CloseIcon />
        </button>
      </div>
      <Conversation compact active={active} me={me} catalog={catalog} reloadChats={reloadChats} chatId={chatId} onChatId={onChatId} page={page} onTurnEnd={onTurnEnd} />
    </aside>
  );
}
