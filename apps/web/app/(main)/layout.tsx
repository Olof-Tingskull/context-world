"use client";
// The shell around the dashboard, the files, the chat and the settings. The top bar and every section visited stay mounted, so that
// switching between them only changes which one is seen: nothing is loaded anew, and scrolling, drafts and open folders are kept.
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ChatSection } from "@/components/ChatSection";
import { Dashboard } from "@/components/Dashboard";
import { FileBrowser } from "@/components/FileBrowser";
import { TopBar } from "@/components/TopBar";
import { Alert, Loading } from "@/components/ui";
import { api, type Me } from "@/lib/api";
import { FilesProvider } from "@/lib/files";
import { type Section, sectionOf, type Shell, ShellContext } from "@/lib/shell";

/** Hidden with visibility and not display, so that a hidden page keeps its size and does not draw itself anew when it is back. */
function Pane({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <div className={`absolute inset-0 flex flex-col ${shown ? "" : "invisible"}`} inert={!shown}>
      {children}
    </div>
  );
}

function Main({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const section = sectionOf(pathname);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const onDashboard = useRef<(() => void) | null>(null);
  // The last address in each section visited: a hidden section stays where it was.
  const [visited, setVisited] = useState<Partial<Record<Section, string>>>({ [section]: pathname });
  if (visited[section] !== pathname) setVisited({ ...visited, [section]: pathname });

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

  const shell = useMemo<Shell | null>(() => me && { me, handle: me.user!.handle!, navOpen, setNavOpen, actions, onDashboard }, [me, navOpen, actions]);
  if (!shell) return error ? <Alert className="m-4">{error}</Alert> : <Loading className="h-full" />;
  return (
    <ShellContext value={shell}>
      <FilesProvider section={section}>
        <div className="flex h-full flex-col">
          <TopBar section={section} visited={visited} actionsRef={setActions} />
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {visited.dashboard && (
              <Pane shown={section === "dashboard"}>
                <Dashboard active={section === "dashboard"} />
              </Pane>
            )}
            {visited.files && (
              <Pane shown={section === "files"}>
                <FileBrowser active={section === "files"} pathname={visited.files} />
              </Pane>
            )}
            {visited.chat && (
              <Pane shown={section === "chat"}>
                <ChatSection active={section === "chat"} pathname={visited.chat} />
              </Pane>
            )}
            {section === "settings" && <div className="absolute inset-0 overflow-auto">{children}</div>}
          </div>
        </div>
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
