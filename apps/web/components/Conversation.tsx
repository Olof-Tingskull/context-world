"use client";
// One conversation, or a new one while chatId is null. Used by the chat page and by the panel beside the dashboard.
// Turns run on the server; this component follows them over Server-Sent Events.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer, MessageList, ModelPicker, type Selection } from "./Chat";
import { ChatStarters } from "./ChatStarters";
import { Alert, Skeleton } from "./ui";
import { api, ApiError, type Me } from "@/lib/api";
import { applyEvent, type Chat, type ChatEvent, type Message, type Part, type ProviderInfo } from "@/lib/chat";

const SEL_KEY = "cw.chat.selection";

function defaultSelection(catalog: ProviderInfo[] | null): Selection | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SEL_KEY) ?? "null") as Selection | null;
    if (saved?.provider && saved.model) {
      if (!catalog) return saved;
      const p = catalog.find((x) => x.id === saved.provider);
      if (p?.available && p.models.some((m) => m.id === saved.model)) return saved;
    }
  } catch {
    /* ignore */
  }
  if (!catalog) return null;
  const p = catalog.find((x) => x.available && x.models.length) ?? catalog[0];
  if (!p) return null;
  const m = p.models.find((x) => x.id === p.defaultModel) ?? p.models[0];
  return { provider: p.id, model: m?.id ?? "", effort: m?.defaultEffort ?? null };
}

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

/** Uploads for the chat get a time in their name: phones and pasted images reuse names, and an upload to an existing path replaces it. */
function stampedName(name: string, i: number): string {
  const dot = name.lastIndexOf(".");
  const stem = (dot > 0 ? name.slice(0, dot) : name).trim().slice(0, 150);
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 17);
  return `${stem}-${stamp}${i ? `-${i}` : ""}${dot > 0 ? name.slice(dot) : ""}`;
}

export interface ConversationProps {
  me: Me;
  catalog: ProviderInfo[] | null;
  reloadChats: () => void;
  chatId: string | null;
  /** The first message of a new chat gave it an id, or (with null) the chat no longer exists. */
  onChatId: (id: string | null) => void;
  /** Seen just now. A hidden conversation catches up when it is shown again, since it may have gone on elsewhere. */
  active: boolean;
  /** In a narrow panel, which shows the title itself. */
  compact?: boolean;
  /** The page shown beside the chat, sent along with every message so that "this page" means something. */
  page?: () => string | null;
  /** An answer is finished; `parts` include the tool calls it made. */
  onTurnEnd?: (parts: Part[]) => void;
}

export function Conversation({ me, catalog, reloadChats, chatId, onChatId, active, compact, page, onTurnEnd }: ConversationProps) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[] | null>(chatId ? null : []);
  const [sel, setSel] = useState<Selection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [uploads, setUploads] = useState(0);
  const [drag, setDrag] = useState(false);
  const es = useRef<EventSource | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const callbacks = useRef({ onChatId, onTurnEnd });
  callbacks.current = { onChatId, onTurnEnd };

  const running = sending || !!messages?.some((m) => m.status === "running");

  // Default selection for a new chat (last used, else the first available provider).
  useEffect(() => {
    if (!chatId && !sel) setSel(defaultSelection(catalog));
    else if (!chatId && sel && catalog && !sel.model) setSel(defaultSelection(catalog));
  }, [chatId, catalog, sel]);

  const follow = useCallback(
    (id: string) => {
      es.current?.close();
      const source = new EventSource(`/api/chats/${id}/events`);
      es.current = source;
      let messageId: string | null = null;
      let parts: Part[] = [];
      source.onmessage = (e) => {
        const ev = JSON.parse(e.data) as ChatEvent & { seq: number };
        if (ev.type === "run_start") messageId = ev.messageId;
        parts = ev.type === "run_start" ? [] : applyEvent(parts, ev);
        setMessages((ms) => {
          if (!ms) return ms;
          const idx = messageId ? ms.findIndex((m) => m.id === messageId) : ms.findLastIndex((m) => m.role === "assistant");
          if (idx < 0) return ms;
          const m = ms[idx]!;
          const next: Message =
            ev.type === "run_start"
              ? { ...m, parts: [], status: "running", error: null }
              : ev.type === "run_end"
                ? { ...m, parts: applyEvent(m.parts, ev), status: ev.status, error: ev.error ?? null }
                : { ...m, parts: applyEvent(m.parts, ev) };
          return [...ms.slice(0, idx), next, ...ms.slice(idx + 1)];
        });
        if (ev.type === "run_end") {
          source.close();
          reloadChats();
          callbacks.current.onTurnEnd?.(parts);
        }
      };
      // Nothing running (it finished before we connected): show what was stored.
      source.addEventListener("idle", () => {
        source.close();
        api.get<{ chat: Chat; messages: Message[] }>(`/chats/${id}`).then((r) => {
          setMessages(r.messages);
          callbacks.current.onTurnEnd?.(r.messages.at(-1)?.parts ?? []);
        });
      });
    },
    [reloadChats],
  );

  // Load the chat whenever the URL changes.
  useEffect(() => {
    es.current?.close();
    setError(null);
    if (!chatId) {
      setChat(null);
      setMessages([]);
      return;
    }
    let live = true;
    setMessages(null);
    api
      .get<{ chat: Chat; messages: Message[] }>(`/chats/${chatId}`)
      .then((r) => {
        if (!live) return;
        setChat(r.chat);
        setMessages(r.messages);
        setSel({ provider: r.chat.provider, model: r.chat.model, effort: r.chat.effort });
        stick.current = true;
        if (r.chat.running) follow(r.chat.id);
      })
      .catch((e) => {
        if (!live) return;
        if (compact && e instanceof ApiError && e.code === "NOT_FOUND") return callbacks.current.onChatId(null);
        setError(errorText(e));
        setMessages([]);
      });
    return () => {
      live = false;
      es.current?.close();
    };
  }, [chatId, follow, compact]);

  const state = useRef({ chatId, running });
  state.current = { chatId, running };
  const wasActive = useRef(active);
  useEffect(() => {
    const back = active && !wasActive.current;
    wasActive.current = active;
    const id = state.current.chatId;
    if (!back || !id || state.current.running) return;
    void api
      .get<{ chat: Chat; messages: Message[] }>(`/chats/${id}`)
      .then((r) => {
        if (state.current.chatId !== id || state.current.running) return;
        setChat(r.chat);
        setMessages(r.messages);
        if (r.chat.running) follow(id);
      })
      .catch(() => {});
  }, [active, follow]);

  // Keep the newest content in view unless the user scrolled up.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current && messages?.length) el.scrollTop = el.scrollHeight;
  }, [messages]);

  /** Stores files in the user's uploads folder at once; the next message carries their paths, which the model reads with its tools. */
  async function attach(list: File[]) {
    if (!list.length) return;
    setError(null);
    setUploads((n) => n + 1);
    try {
      const folder = `/${me.user!.handle}/uploads`;
      await api.send("POST", "/fs/mkdir", { path: folder, purpose: "Files uploaded in the chat." });
      const form = new FormData();
      form.set("folder", folder);
      list.forEach((f, i) => form.append("files", f, stampedName(f.name, i)));
      const { results } = await api.upload<{ results: { path?: string; error?: string }[] }>("/fs/upload", form);
      setFiles((fs) => [...fs, ...results.flatMap((r) => r.path ?? [])]);
      const failed = results.flatMap((r) => r.error ?? []);
      if (failed.length) setError(failed.join(" "));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUploads((n) => n - 1);
    }
  }

  async function send(typed: string) {
    if (!sel?.model) return;
    const attached = files;
    const text = [typed, attached.length ? `Attached files:\n${attached.map((p) => `- ${p}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
    setFiles([]);
    setError(null);
    setSending(true);
    stick.current = true;
    localStorage.setItem(SEL_KEY, JSON.stringify(sel));
    const now = new Date().toISOString();
    const optimistic: Message[] = [
      { id: `tmp-u-${now}`, role: "user", parts: [{ type: "text", text }], status: "done", error: null, provider: null, model: null, effort: null, createdAt: now },
      { id: `tmp-a-${now}`, role: "assistant", parts: [], status: "running", error: null, provider: sel.provider, model: sel.model, effort: sel.effort, createdAt: now },
    ];
    setMessages((ms) => [...(ms ?? []), ...optimistic]);
    try {
      let id = chatId;
      if (!id) {
        const r = await api.send<{ chat: Chat }>("POST", "/chats", sel);
        id = r.chat.id;
      }
      const r = await api.send<{ messageId: string; chat: Chat }>("POST", `/chats/${id}/messages`, { text, ...sel, page: page?.() ?? undefined });
      reloadChats();
      if (!chatId) {
        onChatId(id);
        return;
      }
      setChat(r.chat);
      // Swap the optimistic messages for the stored ones, then follow the turn.
      const fresh = await api.get<{ chat: Chat; messages: Message[] }>(`/chats/${id}`);
      setMessages(fresh.messages);
      follow(id);
    } catch (e) {
      setError(errorText(e));
      setFiles((fs) => [...attached, ...fs]);
      setMessages((ms) => (ms ?? []).filter((m) => !optimistic.includes(m)));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (!chatId) return;
    await api.send("POST", `/chats/${chatId}/stop`).catch((e) => setError(errorText(e)));
  }

  const modelName = useMemo(
    () => (provider: string | null, model: string | null) => {
      const p = catalog?.find((x) => x.id === provider);
      const name = p?.models.find((m) => m.id === model)?.name ?? model ?? "";
      const brand = p?.name ?? (provider === "gemini" ? "Gemini" : "Claude");
      return name.toLowerCase().startsWith(brand.toLowerCase()) ? name : `${brand} ${name}`.trim();
    },
    [catalog],
  );

  const providerLocked = !!messages?.length;
  const picker = sel ? <ModelPicker catalog={catalog} sel={sel} onChange={setSel} providerLocked={providerLocked} /> : <Skeleton className="h-6 w-48" />;
  const empty = messages !== null && messages.length === 0;
  const unavailable = catalog && sel ? catalog.find((p) => p.id === sel.provider) : null;
  const canSend = !!sel?.model && (unavailable ? unavailable.available : true);

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDrag(false);
        void attach(Array.from(e.dataTransfer.files));
      }}
    >
      {drag && (
        <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-50/80 text-sm font-medium text-indigo-700">Drop to attach</div>
      )}
      {chat && !compact && (
        <div className="flex h-11 shrink-0 items-center border-b border-stone-100 px-4 sm:px-6">
          <h1 className="truncate text-sm font-medium text-stone-700">{chat.title}</h1>
        </div>
      )}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className={`@container mx-auto w-full max-w-3xl px-4 ${compact ? "" : "sm:px-6"} ${empty ? "flex min-h-full flex-col justify-center py-8 sm:pb-24" : "py-6"}`}>
          {messages === null ? (
            <div className="appear-late flex flex-col gap-6">
              <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
              <div className="flex flex-col gap-2">
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-4/6" />
                <Skeleton className="h-4 w-3/6" />
              </div>
            </div>
          ) : empty ? (
            <ChatStarters handle={me.user!.handle!} name={me.user!.name} onPick={send} disabled={!canSend || uploads > 0} />
          ) : (
            <MessageList messages={messages} handle={me.user!.handle!} modelName={modelName} />
          )}
        </div>
      </div>
      <div className={`shrink-0 px-3 pb-3 ${compact ? "" : "sm:px-6 sm:pb-5"}`}>
        <div className="mx-auto w-full max-w-3xl">
          {error && <Alert className="mb-2">{error}</Alert>}
          {unavailable && !unavailable.available && unavailable.error && (
            <Alert tone="warning" className="mb-2">
              {unavailable.error}
            </Alert>
          )}
          <Composer running={running} disabled={!canSend} onSend={send} onStop={stop} picker={picker} autoFocus={!compact} files={files} uploading={uploads > 0} onFiles={attach} onRemoveFile={(p) => setFiles((fs) => fs.filter((f) => f !== p))} />
          {!compact && <p className="mt-1.5 text-center text-[11px] text-stone-400">Runs through the Claude Code and Antigravity CLIs on the server, signed in with your own accounts.</p>}
        </div>
      </div>
    </div>
  );
}
