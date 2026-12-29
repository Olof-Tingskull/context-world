"use client";
// The empty chat: a greeting and a few ready-made prompts built from what is in the user's own root.
import { type ReactNode, useEffect, useState } from "react";
import { AppIcon, FolderIcon, ImageIcon, PageIcon, TextFileIcon } from "@/components/Icons";
import { Skeleton } from "@/components/ui";
import { api, type ListEntry } from "@/lib/api";

interface Starter {
  key: string;
  label: string;
  prompt: string;
  icon: ReactNode;
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Working late";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

const SKIP = new Set(["appdata", "examples"]);

/** Up to four prompts, most specific first: an app, a recent file, memory, a tour, a page, the docs. */
export function buildStarters(handle: string, entries: ListEntry[]): Starter[] {
  const root = `/${handle}`;
  const own = entries.filter((e) => !SKIP.has(e.name));
  const flat = own.flatMap((e) => [e, ...(e.children ?? [])]);
  const out: Starter[] = [];

  const app = flat.find((e) => e.kind === "folder" && e.app);
  if (app) {
    out.push({
      key: "app",
      label: `Explain my ${app.name} app`,
      prompt: `Look at my app in ${app.path}: read app.json and the server code, then explain briefly what it does and what data it keeps.`,
      icon: <AppIcon className="h-4 w-4 text-violet-600" />,
    });
  }

  const recent = flat
    .filter((e) => e.kind === "file" && e.path !== `${root}/memory.md` && (e.fileKind === "text" || e.fileKind === "pdf" || e.fileKind === "image") && !/\.(json|html|css|js|ts)$/i.test(e.name))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (recent) {
    const image = recent.fileKind === "image";
    out.push({
      key: "recent",
      label: image ? `What is in ${recent.name}?` : `Summarize ${recent.name}`,
      prompt: image ? `Read ${recent.path} and tell me what it shows, with the key details.` : `Read ${recent.path} and summarize it in a few bullet points.`,
      icon: image ? <ImageIcon className="h-4 w-4 text-pink-600" /> : <TextFileIcon className="h-4 w-4 text-stone-600" />,
    });
  }

  if (own.some((e) => e.path === `${root}/memory.md`)) {
    out.push({
      key: "memory",
      label: "What do you remember about me?",
      prompt: `Read ${root}/memory.md and tell me what it says about me and my preferences.`,
      icon: <TextFileIcon className="h-4 w-4 text-amber-600" />,
    });
  }

  out.push({
    key: "tour",
    label: "Give me a tour of my files",
    prompt: `List the folders in ${root} and say in one line what each one is for.`,
    icon: <FolderIcon className="h-4 w-4 text-sky-600" />,
  });

  const page = own.find((e) => e.kind === "folder" && !e.app && e.children?.some((c) => c.name === "index.html"));
  if (page) {
    out.push({
      key: "page",
      label: `Improve my ${page.name} page`,
      prompt: `Read ${page.path}/index.html and suggest three concrete improvements. Do not change anything yet.`,
      icon: <PageIcon className="h-4 w-4 text-emerald-600" />,
    });
  }

  out.push({
    key: "docs",
    label: "How do pages and apps work?",
    prompt: "Read the docs in /system/docs and explain briefly how pages and apps work in context-world.",
    icon: <PageIcon className="h-4 w-4 text-emerald-600" />,
  });

  return out.slice(0, 4);
}

export function ChatStarters({ handle, name, onPick, disabled }: { handle: string; name: string; onPick: (prompt: string) => void; disabled?: boolean }) {
  const [entries, setEntries] = useState<ListEntry[] | null>(null);
  useEffect(() => {
    api
      .get<{ entries: ListEntry[] }>("/fs/list", { path: `/${handle}`, depth: 2 })
      .then((r) => setEntries(r.entries))
      .catch(() => setEntries([]));
  }, [handle]);
  const first = name.trim().split(/\s+/)[0] || `@${handle}`;
  const starters = entries ? buildStarters(handle, entries) : null;

  return (
    <div>
      <div className="text-center">
        <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {greeting()}, {first}
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-stone-500">
          Claude and Gemini run on your own subscriptions. They can read, search and change the files in your tree, as you.
        </p>
      </div>
      <div className="mt-8 grid grid-cols-1 gap-2.5 @lg:grid-cols-2">
        {!starters
          ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[74px] rounded-xl" />)
          : starters.map((s) => (
              <button
                key={s.key}
                type="button"
                disabled={disabled}
                onClick={() => onPick(s.prompt)}
                className="group flex items-start gap-3 rounded-xl border border-stone-200 bg-white p-3.5 text-left transition hover:border-stone-300 hover:bg-stone-50 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-stone-100 transition-colors group-hover:bg-white">{s.icon}</span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-stone-800">{s.label}</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-stone-500">{s.prompt}</span>
                </span>
              </button>
            ))}
      </div>
    </div>
  );
}
