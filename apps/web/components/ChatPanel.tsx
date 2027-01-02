"use client";
// The chat beside a page: the same conversation as on the chat page, in a narrow panel (over the page on a phone).
// It stays mounted while closed, so a running answer and an unsent message are still there when it opens again.
import Link from "next/link";
import { useEffect, useRef } from "react";
import type { Me } from "@/lib/api";
import type { Part } from "@/lib/chat";
import { changesIn, useChats } from "@/lib/chats";
import { useFiles } from "@/lib/files";
import { Conversation } from "./Conversation";
import { ChatIcon, CloseIcon, EditIcon, ExternalIcon } from "./Icons";
import { Menu } from "./ui";

interface Props {
  me: Me;
  open: boolean;
  onClose: () => void;
  chatId: string | null;
  onChatId: (id: string | null) => void;
  page: () => string | null;
  onTurnEnd: (parts: Part[]) => void;
}

export function ChatPanel({ me, open, onClose, chatId, onChatId, page, onTurnEnd }: Props) {
  const { chats: all, reloadChats, catalog } = useChats(true);
  const chats = all ?? [];
  const { refresh } = useFiles();
  const panel = useRef<HTMLElement>(null);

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
      <Conversation compact active={open} me={me} catalog={catalog} reloadChats={reloadChats} chatId={chatId} onChatId={onChatId} page={page} onTurnEnd={(parts) => {
        if (changesIn(parts).length) refresh();
        onTurnEnd(parts);
      }} />
    </aside>
  );
}
