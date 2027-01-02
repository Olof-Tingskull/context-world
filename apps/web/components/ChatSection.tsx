"use client";
// The chats: the list of them and the one that is open.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { PROVIDER_STYLE } from "@/components/Chat";
import { Conversation } from "@/components/Conversation";
import { ChatIcon, EditIcon, TrashIcon } from "@/components/Icons";
import { relativeTime, Skeleton, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import type { Chat, ProviderInfo } from "@/lib/chat";
import { useShell } from "@/lib/shell";

export function ChatSection({ active, pathname }: { active: boolean; pathname: string }) {
  const router = useRouter();
  const { me, navOpen, setNavOpen } = useShell();
  /** Null for a new chat, at /chat. */
  const current = pathname.split("/")[2] || null;
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [catalog, setCatalog] = useState<ProviderInfo[] | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const reloadChats = useCallback(() => {
    api
      .get<{ chats: Chat[] }>("/chats")
      .then((r) => setChats(r.chats))
      .catch(() => setChats([]));
  }, []);

  useEffect(() => {
    api
      .get<{ providers: ProviderInfo[] }>("/chat/catalog")
      .then((r) => setCatalog(r.providers))
      .catch(() => setCatalog([]));
  }, []);

  useEffect(() => {
    if (!active) return;
    reloadChats();
    // Not on a phone, where it would bring up the keyboard over the chat.
    if (window.matchMedia("(min-width: 48rem)").matches) box.current?.querySelector("textarea")?.focus();
  }, [active, reloadChats]);

  async function remove(c: Chat) {
    if (!confirm(`Delete the chat "${c.title}"? This cannot be undone.`)) return;
    await api.send("DELETE", `/chats/${c.id}`);
    reloadChats();
    if (c.id === current) router.push("/chat");
  }

  const drawer = active && navOpen;
  return (
    <div ref={box} className="relative flex min-h-0 flex-1">
      {drawer && <div className="fixed inset-0 z-30 bg-stone-900/30 md:hidden" onClick={() => setNavOpen(false)} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] shrink-0 flex-col border-r border-stone-200 bg-stone-50 shadow-xl transition-transform duration-200 md:static md:z-auto md:w-64 md:translate-x-0 md:shadow-none lg:w-72 ${drawer ? "translate-x-0" : "-translate-x-full max-md:invisible"}`}
        aria-label="Chats"
      >
        <div className="p-3">
          <Link href="/chat" className="btn w-full justify-start" onClick={() => setNavOpen(false)}>
            <EditIcon /> New chat
          </Link>
        </div>
        <div className="label px-4 pb-1.5">Chats</div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-4">
          {!chats ? (
            <div className="appear-late flex flex-col gap-2 px-2 py-1">
              {[70, 55, 62].map((w, i) => (
                <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />
              ))}
            </div>
          ) : chats.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-stone-400">
              <ChatIcon className="mx-auto mb-2 h-5 w-5" />
              No chats yet
            </div>
          ) : (
            <ul className="flex flex-col gap-px">
              {chats.map((c) => {
                const active = c.id === current;
                return (
                  <li key={c.id} className="group relative">
                    <Link href={`/chat/${c.id}`} className={`flex flex-col rounded-md px-2.5 py-1.5 pr-8 ${active ? "bg-white shadow-xs ring-1 ring-stone-200" : "hover:bg-stone-200/60"}`}>
                      <span className={`truncate text-[13px] ${active ? "font-medium text-stone-900" : "text-stone-700"}`}>{c.title}</span>
                      <span className="flex items-center gap-1.5 text-[11px] text-stone-400">
                        <span className={`h-1.5 w-1.5 rounded-full ${PROVIDER_STYLE[c.provider]?.dot ?? "bg-stone-300"}`} />
                        {c.model} · {relativeTime(c.updatedAt)}
                        {c.running && <Spinner className="h-2.5 w-2.5 text-indigo-500" />}
                      </span>
                    </Link>
                    <button
                      className="btn-icon absolute top-1/2 right-1 h-6 w-6 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus:opacity-100"
                      onClick={() => remove(c)}
                      aria-label={`Delete ${c.title}`}
                      title="Delete chat"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col bg-white">
        <Conversation active={active} me={me} catalog={catalog} reloadChats={reloadChats} chatId={current} onChatId={(id) => router.replace(id ? `/chat/${id}` : "/chat")} />
      </main>
    </div>
  );
}
