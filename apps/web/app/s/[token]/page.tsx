"use client";
// Public link viewer: anyone with the link can read the linked file or folder, without logging in.
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import { mathText, REHYPE, REMARK } from "@/lib/markdown";
import { api, ApiError, formatBytes, type ListEntry, type NodeInfo, type ReadResult } from "@/lib/api";
import { ArrowLeftIcon, EntryIcon, ExternalIcon } from "@/components/Icons";
import { Alert, EmptyState, Loading, Logo } from "@/components/ui";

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

  if (error)
    return (
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
        <Alert>{error}</Alert>
      </div>
    );
  if (!data) return <Loading className="h-full" />;
  const { node } = data;
  const raw = (p: string) => `/api/s/${encodeURIComponent(token)}/raw?path=${encodeURIComponent(p)}`;
  const here = (p: string) => `/s/${encodeURIComponent(token)}?p=${encodeURIComponent(p)}`;
  const parent = node.path !== data.root ? node.path.slice(0, node.path.lastIndexOf("/")) : null;

  return (
    <div className="min-h-full">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-3 px-4 sm:px-6">
          <Logo />
          <span className="ml-auto text-xs text-stone-500">Shared with a public link</span>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
        {parent && (
          <Link href={here(parent)} className="btn-ghost -ml-2.5 mb-2 h-7 text-xs">
            <ArrowLeftIcon className="h-3.5 w-3.5" /> {parent.split("/").pop()}
          </Link>
        )}
        <div className="flex items-center gap-2.5">
          <span className="[&>svg]:h-6 [&>svg]:w-6">
            <EntryIcon entry={{ name: node.name, kind: node.kind, fileKind: node.fileKind }} />
          </span>
          <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">{node.name}</h1>
        </div>
        {node.purpose && <p className="mt-1 text-[15px] text-stone-600">{node.purpose}</p>}
        <div className="mt-1 font-mono text-xs text-stone-400">{node.path}</div>
        <div className="mt-5">
          {data.entries ? (
            data.entries.length === 0 ? (
              <EmptyState title="Empty folder" />
            ) : (
              <ul className="card divide-y divide-stone-100 overflow-hidden">
                {data.entries.map((e) => {
                  const isPage = e.kind === "file" && /\.html?$/i.test(e.name);
                  const href = isPage ? `${data.pagesBase}${rel(data.base, e.path)}` : here(e.path);
                  const inner = (
                    <>
                      <EntryIcon entry={e} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-stone-900">{e.name}</span>
                        {e.purpose && <span className="block truncate text-xs text-stone-500">{e.purpose}</span>}
                      </span>
                      {e.bytes !== undefined && <span className="shrink-0 text-xs text-stone-400 tabular-nums">{formatBytes(e.bytes)}</span>}
                    </>
                  );
                  const cls = "flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-stone-50";
                  return (
                    <li key={e.path}>
                      {isPage ? (
                        <a href={href} className={cls} rel="noreferrer">
                          {inner}
                        </a>
                      ) : (
                        <Link href={href} className={cls}>
                          {inner}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            )
          ) : node.fileKind === "image" ? (
            <div className="card flex justify-center p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={raw(node.path)} alt={node.name} className="max-h-[75vh] max-w-full rounded" />
            </div>
          ) : node.fileKind === "pdf" ? (
            <object data={raw(node.path)} type="application/pdf" className="card h-[80vh] w-full overflow-hidden">
              <a href={raw(node.path)}>Open PDF</a>
            </object>
          ) : node.mimeType === "text/html" ? (
            <a className="btn-primary h-9" href={`${data.pagesBase}${rel(data.base, node.path)}`} rel="noreferrer">
              <ExternalIcon /> Open page
            </a>
          ) : node.mimeType === "text/markdown" ? (
            <article className="card px-5 py-6 sm:px-10 sm:py-8">
              <div className="prose-cw max-w-3xl">
                <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE}>
                  {mathText(data.file?.text ?? "")}
                </ReactMarkdown>
              </div>
            </article>
          ) : (
            <pre className="card overflow-auto p-4 font-mono text-[13px] leading-6 whitespace-pre-wrap">{data.file?.text ?? ""}</pre>
          )}
        </div>
      </main>
    </div>
  );
}

export default function SharePage() {
  return (
    <Suspense fallback={<Loading className="h-full" />}>
      <Viewer />
    </Suspense>
  );
}
