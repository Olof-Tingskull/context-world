"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Me } from "@/lib/api";

function Code({ children }: { children: string }) {
  return (
    <div className="group relative">
      <pre className="overflow-auto rounded bg-stone-900 p-3 text-sm text-stone-100">{children}</pre>
      <button className="absolute right-2 top-2 rounded bg-stone-700 px-2 py-0.5 text-xs text-white opacity-0 group-hover:opacity-100" onClick={() => navigator.clipboard.writeText(children)}>
        Copy
      </button>
    </div>
  );
}

export default function Settings() {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    api.get<Me>("/me").then(setMe);
  }, []);
  const url = `${me?.publicUrl ?? "http://localhost:4000"}/mcp`;
  return (
    <main className="mx-auto max-w-2xl p-8">
      <Link href="/" className="text-sm text-stone-500 hover:underline">
        ← Back
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">Connect Claude</h1>
      <p className="mt-2 text-stone-700">
        context-world is an MCP server at <code className="rounded bg-stone-100 px-1">{url}</code>. Claude logs in with OAuth as you ({me?.user?.handle ? `@${me.user.handle}` : "your account"}) and gets the tools
        list, read, search, grep, write, edit, mkdir, move, remove, info, history, share and query.
      </p>

      <h2 className="mt-8 text-lg font-semibold">Claude Code</h2>
      <Code>{`claude mcp add --transport http context-world ${url}`}</Code>
      <p className="mt-2 text-sm text-stone-600">
        Then run <code>/mcp</code> in Claude Code and choose <em>Authenticate</em>. A browser window opens: log in here and allow access.
      </p>

      <h2 className="mt-8 text-lg font-semibold">Claude Desktop and claude.ai</h2>
      <p className="mt-2 text-sm text-stone-600">
        Add a custom connector (Settings → Connectors → Add custom connector) with the URL above. Remote connectors are reached from Anthropic&apos;s servers, so a
        server on localhost only works from Claude Code until context-world is deployed or exposed through an HTTPS tunnel (set PUBLIC_URL to the tunnel address).
      </p>

      <h2 className="mt-8 text-lg font-semibold">What Claude sees</h2>
      <p className="mt-2 text-sm text-stone-600">
        The server instructions explain the tree conventions and include your <Link className="underline" href={`/f/${me?.user?.handle ?? ""}/memory.md`}>memory.md</Link> and the docs in{" "}
        <Link className="underline" href="/f/system/docs">/system/docs</Link>. Ask Claude to keep memory.md current.
      </p>
    </main>
  );
}
