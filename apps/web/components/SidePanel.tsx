"use client";
// The left panel: the files, and the chats under them. On phones it is a drawer that slides in from the left.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Chat } from "@/lib/chat";
import { useChats } from "@/lib/chats";
import { PROVIDER_STYLE } from "./Chat";
import { ChevronIcon, CloseIcon, EditIcon, TrashIcon } from "./Icons";
import { Tree } from "./Tree";
import { Logo, relativeTime, Skeleton, Spinner } from "./ui";

const FOLDED_KEY = "cw.chats.folded";

function ChatRow({ chat: c, active, onRemove }: { chat: Chat; active: boolean; onRemove: () => void }) {
  return (
    <li className="group relative">
      <Link
        href={`/chat/${c.id}`}
        className={`flex h-7 items-center gap-2 rounded-md pr-2 pl-2.5 text-[13px] ${active ? "bg-white font-medium text-stone-900 shadow-xs ring-1 ring-stone-200" : "text-stone-700 hover:bg-stone-200/60"}`}
        title={`${c.title}\n${c.model} · ${relativeTime(c.updatedAt)}`}
      >
        {c.running ? <Spinner className="h-2.5 w-2.5 shrink-0 text-indigo-500" /> : <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${PROVIDER_STYLE[c.provider]?.dot ?? "bg-stone-300"}`} />}
        <span className="min-w-0 flex-1 truncate">{c.title}</span>
        <span className="shrink-0 text-[11px] font-normal text-stone-400 group-focus-within:invisible group-hover:invisible">{relativeTime(c.updatedAt)}</span>
      </Link>
      <button
        className="btn-icon absolute top-1/2 right-1 h-6 w-6 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus:opacity-100"
        onClick={onRemove}
        aria-label={`Delete ${c.title}`}
        title="Delete chat"
      >
        <TrashIcon className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

function ChatList({ current }: { current: string | null }) {
  const router = useRouter();
  const { chats, reloadChats } = useChats();
  const [folded, setFolded] = useState(false);
  useEffect(() => setFolded(localStorage.getItem(FOLDED_KEY) === "1"), []);
  const fold = () => {
    localStorage.setItem(FOLDED_KEY, folded ? "0" : "1");
    setFolded(!folded);
  };
  async function remove(c: Chat) {
    if (!confirm(`Delete the chat "${c.title}"? This cannot be undone.`)) return;
    await api.send("DELETE", `/chats/${c.id}`);
    reloadChats();
    if (c.id === current) router.push("/chat");
  }
  return (
    <section className={`flex shrink-0 flex-col border-t border-stone-200 ${folded ? "" : "h-2/5"}`} aria-label="Chats">
      <div className="flex h-10 shrink-0 items-center pr-2 pl-3">
        <button className="label flex flex-1 items-center gap-1 self-stretch" onClick={fold} aria-expanded={!folded}>
          <ChevronIcon open={!folded} /> Chats
        </button>
        <Link href="/chat" className="btn-icon h-7 w-7" aria-label="New chat" title="New chat">
          <EditIcon />
        </Link>
      </div>
      {!folded && (
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-3">
          {!chats ? (
            <div className="appear-late flex flex-col gap-2 px-2 py-1">
              {[70, 55, 62].map((w, i) => (
                <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />
              ))}
            </div>
          ) : chats.length === 0 ? (
            <p className="px-2.5 py-1 text-[13px] text-stone-400">No chats yet</p>
          ) : (
            <ul className="flex flex-col gap-px">
              {chats.map((c) => (
                <ChatRow key={c.id} chat={c} active={c.id === current} onRemove={() => void remove(c)} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** `away`: the chat beside a page has its place, on wider screens. */
export function SidePanel({ open, away, onClose, selected, chat }: { open: boolean; away: boolean; onClose: () => void; selected: string; chat: string | null }) {
  // On a phone, a drawer nobody has opened loads nothing.
  const [used, setUsed] = useState(false);
  useEffect(() => {
    if (open || window.matchMedia("(min-width: 48rem)").matches) setUsed(true);
  }, [open]);
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-stone-900/30 md:hidden" onClick={onClose} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] shrink-0 flex-col border-r border-stone-200 bg-stone-50 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-xl transition-[translate,visibility] duration-200 md:static md:z-auto md:w-64 md:translate-x-0 md:p-0 md:shadow-none lg:w-72 ${away ? "md:hidden" : ""} ${open ? "translate-x-0" : "-translate-x-full max-md:invisible"}`}
        aria-label="Files and chats"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-stone-200 px-3 md:hidden">
          <Logo />
          <button className="btn-icon" onClick={onClose} aria-label="Close navigation">
            <CloseIcon />
          </button>
        </div>
        <div className="label px-4 pt-4 pb-1.5">Files</div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-4">{used && <Tree selected={selected} />}</div>
        {used && <ChatList current={chat} />}
      </aside>
    </>
  );
}
