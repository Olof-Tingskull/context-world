"use client";
// The shell around the dashboard, the files, the chat and the settings. It has three panels: the files and chats to the left, what is
// opened in the middle, and to the right the chat beside a page, which takes the place of the left one. The top bar and every section visited stay mounted, so that
// switching between them only changes which one is seen: nothing is loaded anew, and scrolling, drafts and open folders are kept.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatPanel } from "@/components/ChatPanel";
import { ChatSection } from "@/components/ChatSection";
import { Dashboard } from "@/components/Dashboard";
import { FileBrowser } from "@/components/FileBrowser";
import { SidePanel } from "@/components/SidePanel";
import { TopBar } from "@/components/TopBar";
import { Alert, Loading } from "@/components/ui";
import { api, type Me } from "@/lib/api";
import { ChatsProvider } from "@/lib/chats";
import { FilesProvider } from "@/lib/files";
import { dashboardOf, type PageBeside, pathOf, type Section, sectionOf, type Shell, ShellContext } from "@/lib/shell";

/** Hidden with visibility and not display, so that a hidden page keeps its size and does not draw itself anew when it is back. */
function Pane({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <div className={`absolute inset-0 flex flex-col ${shown ? "" : "invisible"}`} inert={!shown}>
      {children}
    </div>
  );
}

const CHAT_KEY = "cw.dashboard.chat";

/** The chat beside a page: which chat it is, and the pages it is open beside. For the dashboard that is remembered in this browser. */
function useChatBeside() {
  const [page, setPage] = useState<PageBeside | null>(null);
  const [chat, setChat] = useState<{ id: string | null; open: string[] }>({ id: null, open: [] });
  const [used, setUsed] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(CHAT_KEY) ?? "null") as { open: boolean; id: string | null } | null;
      // On a phone it covers the page, so there it starts closed.
      if (saved) setChat({ id: saved.id, open: saved.open && window.matchMedia("(min-width: 48rem)").matches ? ["dashboard"] : [] });
    } catch {
      /* ignore */
    }
  }, []);
  const change = useCallback((next: typeof chat) => {
    localStorage.setItem(CHAT_KEY, JSON.stringify({ id: next.id, open: next.open.includes("dashboard") }));
    setChat(next);
  }, []);
  const open = !!page && chat.open.includes(page.key);
  if (open && !used) setUsed(true);
  const toggle = useCallback(() => {
    if (page) change({ ...chat, open: open ? chat.open.filter((k) => k !== page.key) : [...chat.open, page.key] });
  }, [page, chat, open, change]);
  return { page, setPage, id: chat.id, setId: (id: string | null) => change({ ...chat, id }), open, used, toggle };
}

function Main({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const info = search.get("view") === "info";
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const onDashboard = useRef<(() => void) | null>(null);
  // The last address in each section visited: a hidden section stays where it was.
  const section = sectionOf(pathname, !info && search.get("edit") !== "1", me?.user?.handle ?? null);
  const at = pathname + (info ? "?view=info" : "");
  const [visited, setVisited] = useState<Partial<Record<Section, string>>>({});
  if (me && visited[section] !== at) setVisited({ ...visited, [section]: at });
  const beside = useChatBeside();

  // Asked again in every section, since the login may have run out meanwhile. What is shown stays until the answer is another.
  useEffect(() => {
    api
      .get<Me>("/me")
      .then((m) => {
        if (!m.user) router.replace(`/login?return=${encodeURIComponent(window.location.pathname)}`);
        else if (!m.user.handle) router.replace("/");
        else setMe((prev) => (JSON.stringify(prev) === JSON.stringify(m) ? prev : m));
      })
      .catch((err: Error) => setError(err.message));
  }, [router, section]);

  // Close the drawer when navigating.
  useEffect(() => setNavOpen(false), [pathname]);

  // A file dropped beside a target would otherwise replace the whole app in the browser.
  useEffect(() => {
    const ignore = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", ignore);
    window.addEventListener("drop", ignore);
    return () => {
      window.removeEventListener("dragover", ignore);
      window.removeEventListener("drop", ignore);
    };
  }, []);

  const { setPage, open: chatOpen, toggle: toggleChat } = beside;
  const shell = useMemo<Shell | null>(
    () => me && { me, handle: me.user!.handle!, navOpen, setNavOpen, onDashboard, setPage, chatOpen, toggleChat },
    [me, navOpen, setPage, chatOpen, toggleChat],
  );
  if (!shell) return error ? <Alert className="m-4">{error}</Alert> : <Loading className="h-full" />;
  return (
    <ShellContext value={shell}>
      <FilesProvider section={section}>
        <ChatsProvider>
          <div className="flex h-full flex-col">
            <TopBar section={section} visited={visited} />
            <div className="flex min-h-0 flex-1">
              <SidePanel
                open={navOpen}
                away={chatOpen}
                onClose={() => setNavOpen(false)}
                selected={section === "files" ? pathOf(pathname) : section === "dashboard" ? dashboardOf(shell.handle) : ""}
                chat={section === "chat" ? (pathname.split("/")[2] ?? null) : null}
              />
              <div className="relative min-w-0 flex-1 overflow-hidden">
                {visited.dashboard && (
                  <Pane shown={section === "dashboard"}>
                    <Dashboard active={section === "dashboard"} />
                  </Pane>
                )}
                {visited.files && (
                  <Pane shown={section === "files"}>
                    <FileBrowser active={section === "files"} address={visited.files} />
                  </Pane>
                )}
                {visited.chat && (
                  <Pane shown={section === "chat"}>
                    <ChatSection active={section === "chat"} pathname={visited.chat} />
                  </Pane>
                )}
                {section === "settings" && <div className="absolute inset-0 overflow-auto">{children}</div>}
              </div>
              {beside.used && (
                <ChatPanel
                  me={shell.me}
                  open={chatOpen}
                  onClose={toggleChat}
                  chatId={beside.id}
                  onChatId={beside.setId}
                  page={() => beside.page?.path() ?? null}
                  onTurnEnd={(parts) => beside.page?.onTurnEnd(parts)}
                />
              )}
            </div>
          </div>
        </ChatsProvider>
      </FilesProvider>
    </ShellContext>
  );
}

export default function MainLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<Loading className="h-full" />}>
      <Main>{children}</Main>
    </Suspense>
  );
}
