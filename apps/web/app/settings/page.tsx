"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Me } from "@/lib/api";
import { ArrowLeftIcon } from "@/components/Icons";
import { Notifications } from "@/components/Notifications";
import { CopyButton, Logo } from "@/components/ui";

function Code({ children }: { children: string }) {
  return (
    <div className="mt-3 flex items-center gap-2 rounded-lg bg-stone-900 py-1.5 pr-1.5 pl-4">
      <pre className="min-w-0 flex-1 overflow-auto py-1.5 font-mono text-[13px] text-stone-100">{children}</pre>
      <CopyButton text={children} className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20" />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card p-5 sm:p-6">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

const ic = "rounded bg-stone-100 px-1 font-mono text-[0.9em]";

export default function Settings() {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    api.get<Me>("/me").then(setMe);
  }, []);
  const url = `${me?.publicUrl ?? "http://localhost:4000"}/mcp`;
  const home = me?.user?.handle ? `/f/${me.user.handle}` : "/";
  return (
    <div className="min-h-full">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-4 sm:px-6">
          <Link href={home} className="btn-icon -ml-2" aria-label="Back">
            <ArrowLeftIcon />
          </Link>
          <Link href={home} aria-label="Home">
            <Logo />
          </Link>
        </div>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-8 sm:px-6">
        <Notifications />
        <div className="mt-4 mb-2">
          <h1 className="text-2xl font-semibold tracking-tight">Connect Claude</h1>
          <p className="mt-2 text-stone-600">
            context-world is an MCP server. Claude logs in with OAuth as you ({me?.user?.handle ? `@${me.user.handle}` : "your account"}) and gets the tools list, read, search, grep, write, edit, mkdir, move, remove, info, history, share,
            query, notify and reminders.
          </p>
          <div className="mt-4">
            <div className="label mb-1.5">Server URL</div>
            <Code>{url}</Code>
          </div>
        </div>

        <Section title="Claude Code">
          <Code>{`claude mcp add --transport http context-world ${url}`}</Code>
          <p className="mt-3 text-sm text-stone-600">
            Then run <code className={ic}>/mcp</code> in Claude Code and choose <em>Authenticate</em>. A browser window opens: log in here and allow access.
          </p>
        </Section>

        <Section title="Claude Desktop and claude.ai">
          <p className="mt-2 text-sm text-stone-600">
            Add a custom connector (Settings → Connectors → Add custom connector) with the URL above. Remote connectors are reached from Anthropic&apos;s servers, so a server on localhost only works from Claude Code until context-world is
            deployed or exposed through an HTTPS tunnel (set <code className={ic}>PUBLIC_URL</code> to the tunnel address).
          </p>
        </Section>

        <Section title="What Claude sees">
          <p className="mt-2 text-sm text-stone-600">
            The server instructions explain the tree conventions and include your{" "}
            <Link className="font-medium text-indigo-700 hover:underline" href={`/f/${me?.user?.handle ?? ""}/memory.md`}>
              memory.md
            </Link>{" "}
            and the docs in{" "}
            <Link className="font-medium text-indigo-700 hover:underline" href="/f/system/docs">
              /system/docs
            </Link>
            . Ask Claude to keep memory.md current.
          </p>
        </Section>
      </main>
    </div>
  );
}
