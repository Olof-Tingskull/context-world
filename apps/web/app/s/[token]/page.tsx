"use client";
// Public link viewer: anyone with the link can read the linked file or folder, without logging in.
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, ApiError, formatBytes, type ListEntry, type NodeInfo, type ReadResult } from "@/lib/api";
import { EntryIcon } from "@/components/Icons";

interface Shared {
  root: string;
  base: string;
  pagesBase: string;
  node: NodeInfo;
  entries?: ListEntry[];
  file?: ReadResult;
}

function rel(base: string, path: string): string {
  return path
    .slice(base.length)
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function Viewer() {
  const { token } = useParams<{ token: string }>();
  const search = useSearchParams();
  const path = search.get("p") ?? undefined;
  const [data, setData] = useState<Shared | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    api
      .get<Shared>(`/s/${encodeURIComponent(token)}`, { path })
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [token, path]);

  if (error) return <div className="p-8 text-sm text-red-700">{error}</div>;
  if (!data) return <div className="p-8 text-stone-500">Loading…</div>;
  const { node } = data;
  const raw = (p: string) => `/api/s/${encodeURIComponent(token)}/raw?path=${encodeURIComponent(p)}`;
  const here = (p: string) => `/s/${encodeURIComponent(token)}?p=${encodeURIComponent(p)}`;
  const parent = node.path !== data.root ? node.path.slice(0, node.path.lastIndexOf("/")) : null;

  return (
    <div className="mx-auto max-w-4xl p-6">
      <div className="mb-1 text-xs text-stone-400">Shared with a public link · context-world</div>
      <h1 className="text-xl font-semibold">{node.name}</h1>
      {node.purpose && <p className="text-sm text-stone-600">{node.purpose}</p>}
      <div className="mt-1 text-xs text-stone-400">{node.path}</div>
      {parent && (
        <Link href={here(parent)} className="mt-2 inline-block text-sm text-stone-600 hover:underline">
          ← {parent.split("/").pop()}
        </Link>
      )}
      <div className="mt-4">
        {data.entries ? (
          <ul className="divide-y divide-stone-100 rounded border border-stone-200 bg-white">
            {data.entries.length === 0 && <li className="p-3 text-sm text-stone-500">Empty folder</li>}
            {data.entries.map((e) => {
              const isPage = e.kind === "file" && /\.html?$/i.test(e.name);
              const href = isPage ? `${data.pagesBase}${rel(data.base, e.path)}` : here(e.path);
              return (
                <li key={e.path} className="flex items-baseline gap-3 p-2">
                  <span className="self-center">
                    <EntryIcon entry={e} />
                  </span>
                  {isPage ? (
                    <a href={href} className="font-medium hover:underline" rel="noreferrer">
                      {e.name}
                    </a>
                  ) : (
                    <Link href={href} className="font-medium hover:underline">
                      {e.name}
                    </Link>
                  )}
                  <span className="truncate text-sm text-stone-500">{e.purpose}</span>
                  {e.bytes !== undefined && <span className="ml-auto shrink-0 text-xs text-stone-400">{formatBytes(e.bytes)}</span>}
                </li>
              );
            })}
          </ul>
        ) : node.fileKind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={raw(node.path)} alt={node.name} className="max-h-[75vh] max-w-full rounded border border-stone-200" />
        ) : node.fileKind === "pdf" ? (
          <object data={raw(node.path)} type="application/pdf" className="h-[80vh] w-full rounded border border-stone-200">
            <a href={raw(node.path)}>Open PDF</a>
          </object>
        ) : node.mimeType === "text/html" ? (
          <a className="btn" href={`${data.pagesBase}${rel(data.base, node.path)}`} rel="noreferrer">
            Open page
          </a>
        ) : node.mimeType === "text/markdown" ? (
          <div className="prose-cw">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{data.file?.text ?? ""}</ReactMarkdown>
          </div>
        ) : (
          <pre className="overflow-auto whitespace-pre-wrap rounded bg-white p-3 text-sm">{data.file?.text ?? ""}</pre>
        )}
      </div>
    </div>
  );
}

export default function SharePage() {
  return (
    <Suspense fallback={<div className="p-8 text-stone-500">Loading…</div>}>
      <Viewer />
    </Suspense>
  );
}
