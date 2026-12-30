"use client";
// The user's dashboard: their own /<handle>/dashboard.html in a frame. The page reaches their files through /cw.js
// (packages/pages/src/cwjs.ts), which sends messages here; this component answers them as the logged-in user.
// The chat can be opened beside it: it is told which page is shown, and the page is brought up to date when it has answered.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatPanel } from "@/components/ChatPanel";
import { FilesNav } from "@/components/FilesNav";
import { ChatPanelIcon } from "@/components/Icons";
import { TopBar } from "@/components/TopBar";
import { Alert, Loading } from "@/components/ui";
import { api, type Me } from "@/lib/api";
import type { Part } from "@/lib/chat";

interface Call {
  cw: "call";
  id: number;
  op: string;
  args: { path?: unknown; sql?: unknown; params?: unknown };
}

const CHAT_KEY = "cw.dashboard.chat";
/** Tools that change no files, so the page beside the chat is still right. */
const READ_ONLY = new Set(["list", "read", "search", "grep", "info", "history", "query", "notify", "reminders", "cancel_reminder"]);

const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

function position(): Promise<{ lat: number; lon: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(failure("UNAVAILABLE", "This browser cannot tell where you are."));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy }),
      (err) => reject(err.code === err.PERMISSION_DENIED ? failure("DENIED", "Location is not allowed for context-world.") : failure("UNAVAILABLE", "Your position could not be found.")),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    );
  });
}

export default function DashboardPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const handle = me?.user?.handle ?? null;
  // `load` counts the loads, so that loading the same address again makes a new frame.
  const [page, setPage] = useState<{ url: string; load: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  const [chatUsed, setChatUsed] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  /** The file in the frame: links lead away from dashboard.html. Null when the page there has not said which it is. */
  const shown = useRef<{ path: string; version: number | null } | null>(null);
  /** Whether `shown` is about the document now loading: we put it there, or it has introduced itself. */
  const known = useRef(false);

  useEffect(() => {
    api
      .get<Me>("/me")
      .then((m) => {
        if (!m.user) router.replace("/login?return=/dashboard");
        else if (!m.user.handle) router.replace("/");
        else setMe(m);
      })
      .catch((err: Error) => setError(err.message));
  }, [router]);

  const versionOf = async (path: string) => (await api.get<{ node: { version: number } }>("/fs/info", { path })).node.version;

  const show = useCallback(async (path: string) => {
    try {
      const version = await versionOf(path);
      const { url } = await api.get<{ url: string }>("/page-url", { path });
      shown.current = { path, version };
      known.current = true;
      setPage((p) => ({ url, load: (p?.load ?? 0) + 1 }));
      setError(null);
    } catch (err) {
      if (!shown.current) setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (handle) void show(`/${handle}/dashboard.html`);
  }, [handle, show]);

  // Loads the page again when the app is brought back and an agent has changed the file meanwhile.
  useEffect(() => {
    const check = async () => {
      const at = shown.current;
      if (!at || document.visibilityState !== "visible") return;
      const version = await versionOf(at.path).catch(() => null);
      if (version === null || shown.current !== at) return;
      if (at.version === null) at.version = version;
      else if (version !== at.version) void show(at.path);
    };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [show]);

  // The chat's state is remembered in this browser. On a phone it covers the page, so there it starts closed.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(CHAT_KEY) ?? "null") as typeof chat | null;
      if (!saved) return;
      const open = saved.open && window.matchMedia("(min-width: 48rem)").matches;
      setChat({ open, id: saved.id });
      if (open) setChatUsed(true);
    } catch {
      /* ignore */
    }
  }, []);
  const changeChat = useCallback((change: Partial<typeof chat>) => {
    if (change.open) setChatUsed(true);
    setChat((c) => {
      const next = { ...c, ...change };
      localStorage.setItem(CHAT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  /** The chat has answered: a changed page is loaded again, other changes (to a database, say) are left to the page. */
  const onTurnEnd = useCallback(
    (parts: Part[]) => {
      const changes = parts.flatMap((p) => (p.type === "tool" && p.status === "done" && !READ_ONLY.has(p.name) ? [p] : []));
      if (!changes.length) return;
      const at = shown.current?.path.toLowerCase();
      // A page in a folder of its own is changed also when its scripts and styles are.
      const folder = at && !at.endsWith("/dashboard.html") ? at.slice(0, at.lastIndexOf("/") + 1) : null;
      const reload = changes.some((c) => {
        const path = String((c.input as { path?: unknown } | null)?.path ?? "").toLowerCase();
        return c.name !== "execute" && !!at && (path === at || (!!folder && path.startsWith(folder)));
      });
      if (reload) void show(shown.current!.path);
      else if (frame.current) frame.current.contentWindow?.postMessage({ cw: "changed" }, new URL(frame.current.src).origin);
    },
    [show],
  );

  const url = page?.url ?? null;
  useEffect(() => {
    if (!url || !handle) return;
    const origin = new URL(url).origin;
    const answer = async ({ op, args }: Call): Promise<unknown> => {
      if (op === "position") return position();
      const path = String(args?.path ?? "");
      // Only the user's own files, whatever else they may write to.
      if (!path.toLowerCase().startsWith(`/${handle}/`) || path.includes("..")) throw failure("FORBIDDEN", `The dashboard reaches only files under /${handle}.`);
      if (op === "open") return router.push(`/f${path.split("/").map(encodeURIComponent).join("/")}`);
      const body = { path, sql: args.sql, params: args.params };
      if (op === "execute") return api.send("POST", "/fs/execute", body);
      if (op !== "query") throw failure("INVALID", `Unknown call: ${op}`);
      const r = await api.send<{ columns: string[]; rows: unknown[][] }>("POST", "/fs/query", body);
      return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
    };
    const onMessage = (e: MessageEvent) => {
      const source = frame.current?.contentWindow;
      if (!source || e.source !== source || e.origin !== origin) return;
      const hello = e.data as { cw?: string; path?: unknown } | null;
      if (hello?.cw === "page" && typeof hello.path === "string" && hello.path.toLowerCase().startsWith(`/${handle}/`)) {
        known.current = true;
        if (shown.current?.path !== hello.path) shown.current = { path: hello.path, version: null };
        return;
      }
      const call = e.data as Call | null;
      if (call?.cw !== "call") return;
      answer(call).then(
        (result) => source.postMessage({ cw: "result", id: call.id, result: result ?? null }, origin),
        (err: Error & { code?: string }) => source.postMessage({ cw: "result", id: call.id, error: { code: err.code ?? "ERROR", message: err.message } }, origin),
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [url, handle, router]);

  if (!me || !handle) return error ? <Alert className="m-4">{error}</Alert> : <Loading className="h-full" />;
  const home = `/${handle}/dashboard.html`;
  const label = chat.open ? "Close the chat" : "Chat beside the dashboard";
  return (
    <div className="flex h-full flex-col">
      <TopBar
        handle={handle}
        onMenu={() => setNavOpen(true)}
        onDashboard={() => shown.current?.path !== home && void show(home)}
        actions={
          <button className={`btn-icon ${chat.open ? "bg-stone-100 text-stone-900" : ""}`} onClick={() => changeChat({ open: !chat.open })} aria-pressed={chat.open} aria-label={label} title={label}>
            <ChatPanelIcon className="h-5 w-5" />
          </button>
        }
      />
      <FilesNav drawerOnly open={navOpen} onClose={() => setNavOpen(false)} selected={`/${handle}`} refreshKey="" />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {error && <Alert className="m-4">{error}</Alert>}
          {!page && !error && <Loading className="flex-1" />}
          {page && (
            <iframe
              key={page.load}
              ref={frame}
              src={page.url}
              onLoad={() => {
                if (!known.current) shown.current = null;
                known.current = false;
              }}
              title="Dashboard"
              className="min-h-0 w-full flex-1"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock"
              allow="fullscreen; clipboard-write"
              referrerPolicy="no-referrer"
            />
          )}
        </div>
        {chatUsed && (
          <ChatPanel
            me={me}
            open={chat.open}
            onClose={() => changeChat({ open: false })}
            chatId={chat.id}
            onChatId={(id) => changeChat({ id })}
            page={() => shown.current?.path ?? null}
            onTurnEnd={onTurnEnd}
          />
        )}
      </div>
    </div>
  );
}
