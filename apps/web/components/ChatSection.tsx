"use client";
// The chat that is open, in the middle panel. The list of chats is in the left one (SidePanel.tsx).
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { Conversation } from "@/components/Conversation";
import { changesIn, useChats } from "@/lib/chats";
import { useFiles } from "@/lib/files";
import { useShell } from "@/lib/shell";

export function ChatSection({ active, pathname }: { active: boolean; pathname: string }) {
  const router = useRouter();
  const { me } = useShell();
  const { refresh } = useFiles();
  const { reloadChats, catalog } = useChats(true);
  /** Null for a new chat, at /chat. */
  const current = pathname.split("/")[2] || null;
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    reloadChats();
    // Not on a phone, where it would bring up the keyboard over the chat.
    if (window.matchMedia("(min-width: 48rem)").matches) box.current?.querySelector("textarea")?.focus();
  }, [active, reloadChats]);

  return (
    <main ref={box} className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
      <Conversation
        active={active}
        me={me}
        catalog={catalog}
        reloadChats={reloadChats}
        chatId={current}
        onChatId={(id) => router.replace(id ? `/chat/${id}` : "/chat")}
        onTurnEnd={(parts) => changesIn(parts).length > 0 && refresh()}
      />
    </main>
  );
}
