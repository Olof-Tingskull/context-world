"use client";
// The user's dashboard: their own /<handle>/dashboard.html in a frame. The page reaches their files through /cw.js
// (packages/pages/src/cwjs.ts), which sends messages here; this component answers them as the logged-in user.
// The chat can be opened beside it: it is told which page is shown, and the page is brought up to date when it has answered.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DashboardIcon } from "@/components/Icons";
import { NodeBar } from "@/components/NodeBar";
import { Alert, Loading } from "@/components/ui";
import { api } from "@/lib/api";
import type { Part } from "@/lib/chat";
import { changesIn } from "@/lib/chats";
import { fileHref, same } from "@/lib/paths";
import { dashboardOf, usePageBeside, useShell } from "@/lib/shell";

interface Call {
  cw: "call";
  id: number;
  op: string;
  args: { path?: unknown; sql?: unknown; params?: unknown };
}

/** Tells the page in the frame that files have changed (packages/pages/src/cwjs.ts). */
const tellChanged = (frame: HTMLIFrameElement) => frame.contentWindow?.postMessage({ cw: "changed" }, new URL(frame.src).origin);
/** Asks the page in the frame which file it is; it answers as it does when it starts. */
const askWhere = (frame: HTMLIFrameElement) => frame.contentWindow?.postMessage({ cw: "where" }, new URL(frame.src).origin);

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

export function Dashboard({ active }: { active: boolean }) {
  const router = useRouter();
  const { handle, onDashboard } = useShell();
  const home = dashboardOf(handle);
  /** Where the frame starts. After that it is led on in place: a new frame would leave steps in the history that go nowhere. */
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The path of `shown`, for the bar. */
  const [at, setAt] = useState(home);
  const frame = useRef<HTMLIFrameElement>(null);
  /** The file in the frame: links lead away from dashboard.html. Null when the page there has not said which it is. */
  const shown = useRef<{ path: string; version: number | null } | null>(null);
  /** Whether the document now loading is one we put there, so that `shown` is about it. */
  const known = useRef(false);

  const versionOf = async (path: string) => (await api.get<{ node: { version: number } }>("/fs/info", { path })).node.version;

  /** Shows a page. With `step`, Back leads to the one shown before; without, it takes its place (the same page, loaded again). */
  const show = useCallback(async (path: string, step = false) => {
    try {
      const version = await versionOf(path);
      const { url } = await api.get<{ url: string }>("/page-url", { path });
      shown.current = { path, version };
      known.current = true;
      setAt(path);
      const framed = frame.current?.contentWindow;
      if (!framed) setUrl(url);
      else if (step) framed.location.href = url;
      else framed.location.replace(url);
      setError(null);
    } catch (err) {
      if (!shown.current) setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void show(home);
  }, [home, show]);

  // Loads the page again when the dashboard or the app is brought back and an agent has changed the file meanwhile.
  useEffect(() => {
    const check = async () => {
      const at = shown.current;
      if (!at || document.visibilityState !== "visible") return;
      const version = await versionOf(at.path).catch(() => null);
      if (version === null || shown.current !== at) return;
      if (at.version === null) at.version = version;
      else if (version !== at.version) void show(at.path);
    };
    if (!active) return;
    // Back from another section: the page is still there, and is told to look at its data again.
    void check();
    if (frame.current) tellChanged(frame.current);
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [active, show]);

  /** The chat has answered: a changed page is loaded again, other changes (to a database, say) are left to the page. */
  const onTurnEnd = useCallback(
    (parts: Part[]) => {
      const changes = changesIn(parts);
      if (!changes.length) return;
      const at = shown.current?.path.toLowerCase();
      // A page in a folder of its own is changed also when its scripts and styles are.
      const folder = at && !at.endsWith("/dashboard.html") ? at.slice(0, at.lastIndexOf("/") + 1) : null;
      const reload = changes.some((c) => c.tool !== "execute" && !!at && (c.path === at || (!!folder && c.path.startsWith(folder))));
      if (reload) void show(shown.current!.path);
      else if (frame.current) tellChanged(frame.current);
    },
    [show],
  );
  usePageBeside(useMemo(() => (active ? { key: "dashboard", path: () => shown.current?.path ?? null, onTurnEnd } : null), [active, onTurnEnd]));

  useEffect(() => {
    if (!url) return;
    const origin = new URL(url).origin;
    const answer = async ({ op, args }: Call): Promise<unknown> => {
      if (op === "position") return position();
      const path = String(args?.path ?? "");
      // Only the user's own files, whatever else they may write to.
      if (!path.toLowerCase().startsWith(`/${handle}/`) || path.includes("..")) throw failure("FORBIDDEN", `The dashboard reaches only files under /${handle}.`);
      if (op === "open") return router.push(fileHref(path));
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
        setAt(hello.path);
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

  onDashboard.current = () => shown.current?.path !== home && void show(home, true);
  return (
    <main className="flex h-full min-w-0 flex-col">
      <NodeBar path={at} mode="view" icon={same(at, home) && <DashboardIcon className="h-4 w-4 shrink-0 text-stone-500" />} title={same(at, home) ? "Dashboard" : undefined} chat />
      {error && <Alert className="m-4">{error}</Alert>}
      {!url && !error && <Loading className="flex-1" />}
      {url && (
        <iframe
          ref={frame}
          src={url}
          onLoad={(e) => {
            // A link in the page led somewhere. What the page said when it started may come before or after this, so it is asked again.
            if (!known.current) shown.current = null;
            known.current = false;
            askWhere(e.currentTarget);
          }}
          title="Dashboard"
          className="min-h-0 w-full flex-1"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock"
          allow="fullscreen; clipboard-write"
          referrerPolicy="no-referrer"
        />
      )}
    </main>
  );
}
