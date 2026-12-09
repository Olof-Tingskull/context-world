"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatBytes, type Info, type ListEntry, rawUrl, type ReadResult } from "@/lib/api";
import { errorText, Modal, PromptDialog, ShareDialog } from "./Dialogs";
import { EntryIcon } from "./Icons";

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function AppPanel({ info }: { info: Info }) {
  const app = info.app!;
  const [busy, setBusy] = useState(false);
  const live = app.status === "live";
  return (
    <div className={`mb-4 rounded border p-3 text-sm ${live ? "border-green-300 bg-green-50" : app.status === "error" ? "border-red-300 bg-red-50" : "border-stone-300 bg-stone-50"}`}>
      <div className="flex items-center gap-3">
        <span className="font-medium">App: {app.name ?? info.node.name}</span>
        <span className="rounded bg-white px-1.5 py-0.5 text-xs uppercase">{app.status ?? "pending"}</span>
        {app.version !== undefined && <span className="text-xs text-stone-500">build {app.version}</span>}
        {app.url && (
          <a className="btn-primary ml-auto" href={app.url} target="_blank" rel="noreferrer" onClick={() => setBusy(true)}>
            {busy ? "Opening…" : "Open app"}
          </a>
        )}
      </div>
      {app.error && <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-xs text-red-800">{app.error}</pre>}
    </div>
  );
}

export function FolderView({ path, info, onChanged }: { path: string; info: Info; onChanged: () => void }) {
  const router = useRouter();
  const [entries, setEntries] = useState<ListEntry[] | null>(null);
  const [dialog, setDialog] = useState<"folder" | "file" | "share" | "trash" | null>(null);
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api
      .get<{ entries: ListEntry[] }>("/fs/list", { path, depth: 1 })
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(errorText(e)));
  }, [path]);
  useEffect(load, [load]);

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setError(null);
    setUploading(`Uploading ${list.length} file${list.length > 1 ? "s" : ""}…`);
    const form = new FormData();
    form.set("folder", path);
    for (const f of list) form.append("files", f, f.name);
    try {
      await api.upload("/fs/upload", form);
      load();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(null);
    }
  }

  const canWrite = info.canWrite;
  const isRoot = path === "/";
  return (
    <div
      className={`min-h-full ${drag ? "outline-2 outline-dashed outline-blue-400" : ""}`}
      onDragOver={(e) => {
        if (!canWrite) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (canWrite) upload(e.dataTransfer.files);
      }}
    >
      {info.app && <AppPanel info={info} />}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {canWrite && (
          <>
            <button className="btn" onClick={() => setDialog("folder")}>
              New folder
            </button>
            <button className="btn" onClick={() => setDialog("file")}>
              New file
            </button>
            <button className="btn" onClick={() => fileInput.current?.click()}>
              Upload
            </button>
            <input ref={fileInput} type="file" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.md,.txt,.csv,.json,.html,.css,.js,.ts" onChange={(e) => e.target.files && upload(e.target.files)} />
          </>
        )}
        {info.access === "owner" && !isRoot && (
          <button className="btn" onClick={() => setDialog("share")}>
            Share
          </button>
        )}
        {info.access === "owner" && (
          <button className="btn" onClick={() => setDialog("trash")}>
            Trash
          </button>
        )}
        {canWrite && <span className="text-xs text-stone-400">Drop PDFs or images here to upload</span>}
      </div>
      {uploading && <div className="mb-2 text-sm text-blue-700">{uploading}</div>}
      {error && <div className="mb-2 text-sm text-red-700">{error}</div>}
      {!entries ? (
        <div className="text-sm text-stone-400">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="rounded border border-dashed border-stone-300 p-8 text-center text-sm text-stone-400">Empty folder</div>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-stone-200 text-left text-xs uppercase text-stone-500">
              <th className="py-1 font-normal">Name</th>
              <th className="py-1 font-normal">Purpose</th>
              <th className="py-1 font-normal">Size</th>
              <th className="py-1 font-normal">Access</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.path} className="border-b border-stone-100 hover:bg-stone-50">
                <td className="py-1.5 pr-3">
                  <span className="flex items-center gap-2">
                    <EntryIcon entry={e} />
                    <Link className="hover:underline" href={`/f${e.path}`}>
                      {e.name}
                    </Link>
                    {e.app && (
                      <span className={`rounded px-1 text-[10px] uppercase ${e.app.status === "error" ? "bg-red-100 text-red-700" : "bg-violet-100 text-violet-700"}`}>app {e.app.status}</span>
                    )}
                  </span>
                </td>
                <td className="py-1.5 pr-3 text-stone-600">{e.purpose}</td>
                <td className="whitespace-nowrap py-1.5 pr-3 text-stone-500">{e.kind === "file" ? `${formatBytes(e.bytes)} · v${e.version}` : ""}</td>
                <td className="py-1.5 text-xs text-stone-500">{e.access}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {dialog === "folder" && (
        <PromptDialog
          title="New folder"
          submitLabel="Create"
          fields={[
            { name: "name", label: "Name" },
            { name: "purpose", label: "Purpose (one line)", placeholder: "What is this folder for?" },
          ]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            await api.send("POST", "/fs/mkdir", { path: `${path}/${v.name}`, purpose: v.purpose });
            load();
            onChanged();
          }}
        />
      )}
      {dialog === "file" && (
        <PromptDialog
          title="New text file"
          submitLabel="Create"
          fields={[
            { name: "name", label: "Name", placeholder: "notes.md, page.html, data.json…" },
            { name: "purpose", label: "Purpose (one line)", placeholder: "What is this file for?" },
          ]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            const p = `${path}/${v.name}`;
            await api.send("PUT", "/fs/write", { path: p, content: "", expectedVersion: "new", purpose: v.purpose });
            onChanged();
            router.push(`/f${p}?edit=1`);
          }}
        />
      )}
      {dialog === "share" && <ShareDialog path={path} onClose={() => setDialog(null)} />}
      {dialog === "trash" && <TrashDialog path={path} onClose={() => setDialog(null)} onRestored={() => (load(), onChanged())} />}
    </div>
  );
}

function TrashDialog({ path, onClose, onRestored }: { path: string; onClose: () => void; onRestored: () => void }) {
  const [items, setItems] = useState<{ path: string; kind: string; deletedAt: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.get<{ items: typeof items }>("/fs/trash", { path }).then((r) => setItems(r.items));
  }, [path]);
  useEffect(load, [load]);
  return (
    <Modal title={`Trash in ${path}`} onClose={onClose}>
      {!items ? (
        <div className="text-sm text-stone-400">Loading…</div>
      ) : items.length === 0 ? (
        <div className="text-sm text-stone-500">Nothing deleted here.</div>
      ) : (
        <ul className="max-h-80 divide-y divide-stone-100 overflow-auto text-sm">
          {items.map((i) => (
            <li key={i.path + i.deletedAt} className="flex items-center justify-between gap-2 py-1">
              <span className="truncate">
                {i.path}
                {i.kind === "folder" ? "/" : ""}
              </span>
              <button
                className="btn shrink-0"
                onClick={async () => {
                  try {
                    await api.send("POST", "/fs/restore", { path: i.path });
                    load();
                    onRestored();
                  } catch (err) {
                    setError(errorText(err));
                  }
                }}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </Modal>
  );
}

function PageFrame({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<{ url: string }>("/page-url", { path })
      .then((r) => setUrl(r.url))
      .catch((e) => setError(errorText(e)));
  }, [path]);
  if (error) return <div className="text-sm text-red-700">{error}</div>;
  if (!url) return <div className="text-sm text-stone-400">Loading page…</div>;
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="text-xs text-stone-500">
        Served from its own origin.{" "}
        <a className="underline" href={url} target="_blank" rel="noreferrer">
          Open in new tab
        </a>
      </div>
      <iframe
        key={url}
        src={url}
        className="min-h-[70vh] w-full flex-1 rounded border border-stone-200 bg-white"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock"
        allow="fullscreen; clipboard-write"
        referrerPolicy="no-referrer"
      />
    </div>
  );
}

function SqliteView({ path, summary }: { path: string; summary: string | null }) {
  const [sql, setSql] = useState("select name from sqlite_master where type = 'table'");
  const [result, setResult] = useState<{ columns: string[]; rows: unknown[][]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setError(null);
    try {
      setResult(await api.send("POST", "/fs/query", { path, sql }));
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <pre className="whitespace-pre-wrap rounded bg-stone-100 p-3 text-xs">{summary}</pre>
      <div className="flex gap-2">
        <input className="input flex-1 font-mono" value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} />
        <button className="btn" onClick={run}>
          Run (read-only)
        </button>
      </div>
      {error && <div className="text-sm text-red-700">{error}</div>}
      {result && (
        <div className="overflow-auto">
          <table className="text-xs">
            <thead>
              <tr>
                {result.columns.map((c) => (
                  <th key={c} className="border border-stone-300 bg-stone-100 px-2 py-1 text-left">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j} className="border border-stone-200 px-2 py-1 font-mono">
                      {v === null ? "null" : String(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {result.truncated && <div className="text-xs text-stone-500">Showing the first 500 rows.</div>}
        </div>
      )}
    </div>
  );
}

function HistoryDialog({ path, onPick, onClose }: { path: string; onPick: (v: number) => void; onClose: () => void }) {
  const [versions, setVersions] = useState<{ version: number; createdAt: string; via: string; createdBy: string | null; bytes: number; purpose: string; current: boolean }[] | null>(null);
  useEffect(() => {
    api.get<{ versions: NonNullable<typeof versions> }>("/fs/history", { path }).then((r) => setVersions(r.versions));
  }, [path]);
  return (
    <Modal title="Version history" onClose={onClose}>
      {!versions ? (
        <div className="text-sm text-stone-400">Loading…</div>
      ) : (
        <ul className="max-h-96 divide-y divide-stone-100 overflow-auto text-sm">
          {versions.map((v) => (
            <li key={v.version} className="flex items-center gap-3 py-1.5">
              <button className="btn" onClick={() => (onPick(v.version), onClose())}>
                v{v.version}
              </button>
              <div className="min-w-0 flex-1">
                <div className="truncate">{v.purpose || <span className="text-stone-400">no purpose</span>}</div>
                <div className="text-xs text-stone-500">
                  {new Date(v.createdAt).toLocaleString()} · {v.via}
                  {v.createdBy ? ` · @${v.createdBy}` : ""} · {formatBytes(v.bytes)}
                  {v.current ? " · current" : ""}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function FileView({ path, info, onChanged, startEditing }: { path: string; info: Info; onChanged: () => void; startEditing: boolean }) {
  const router = useRouter();
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [data, setData] = useState<ReadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<"share" | "history" | "rename" | "purpose" | null>(null);
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  const node = info.node;
  const isHtml = node.mimeType === "text/html";
  const isMd = node.mimeType === "text/markdown";

  const load = useCallback(() => {
    setError(null);
    api
      .get<ReadResult>("/fs/read", { path, version })
      .then((r) => {
        setData(r);
        if (startEditing && version === undefined && node.fileKind === "text") {
          setDraft(r.text ?? "");
          setEditing(true);
        }
      })
      .catch((e) => setError(errorText(e)));
  }, [path, version, startEditing, node.fileKind]);
  useEffect(load, [load]);

  async function save() {
    if (!data) return;
    setError(null);
    try {
      await api.send("PUT", "/fs/write", { path, content: draft, expectedVersion: info.node.version });
      setEditing(false);
      onChanged();
      router.replace(`/f${path}`);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function del() {
    if (!confirm(`Move ${path} to the trash?`)) return;
    await api.send("POST", "/fs/remove", { path });
    onChanged();
    router.push(`/f${parentOf(path)}`);
  }

  const old = version !== undefined && version !== node.version;
  return (
    <div className="flex h-full flex-col">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {info.canWrite && node.fileKind === "text" && !editing && !old && (
          <button className="btn" onClick={() => (setDraft(data?.text ?? ""), setEditing(true))}>
            Edit
          </button>
        )}
        {editing && (
          <>
            <button className="btn-primary" onClick={save}>
              Save
            </button>
            <button className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </>
        )}
        {(isHtml || isMd) && !editing && (
          <button className="btn" onClick={() => setMode(mode === "rendered" ? "source" : "rendered")}>
            {mode === "rendered" ? "Source" : isHtml ? "Page" : "Rendered"}
          </button>
        )}
        <button className="btn" onClick={() => setDialog("history")}>
          History
        </button>
        <a className="btn" href={rawUrl(path, version, true)}>
          Download
        </a>
        {info.access === "owner" && (
          <button className="btn" onClick={() => setDialog("share")}>
            Share
          </button>
        )}
        {info.canWrite && (
          <>
            <button className="btn" onClick={() => setDialog("rename")}>
              Rename
            </button>
            <button className="btn" onClick={() => setDialog("purpose")}>
              Purpose
            </button>
            <button className="btn text-red-700" onClick={del}>
              Delete
            </button>
          </>
        )}
        {old && (
          <span className="rounded bg-amber-100 px-2 py-0.5 text-xs">
            Viewing v{version} (current v{node.version}){" "}
            <button className="underline" onClick={() => setVersion(undefined)}>
              back to current
            </button>
          </span>
        )}
      </div>
      {error && <div className="mb-2 whitespace-pre-wrap text-sm text-red-700">{error}</div>}
      <div className="min-h-0 flex-1 overflow-auto">
        {!data ? (
          <div className="text-sm text-stone-400">Loading…</div>
        ) : editing ? (
          <textarea className="h-[70vh] w-full rounded border border-stone-300 p-3 font-mono text-sm outline-none" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
        ) : node.fileKind === "image" ? (
          <div className="flex flex-col gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={rawUrl(path, version)} alt={node.name} className="max-h-[70vh] max-w-full rounded border border-stone-200 object-contain" />
            <TextBlock title="Description (generated)" text={data.text} />
          </div>
        ) : node.fileKind === "pdf" ? (
          <div className="flex flex-col gap-3">
            <object data={rawUrl(path, version)} type="application/pdf" className="h-[75vh] w-full rounded border border-stone-200">
              <a href={rawUrl(path, version)}>Open PDF</a>
            </object>
            <TextBlock title="Extracted text" text={data.text} />
          </div>
        ) : node.fileKind === "sqlite" ? (
          <SqliteView path={path} summary={data.text} />
        ) : isHtml && mode === "rendered" && !old ? (
          <PageFrame path={path} />
        ) : isMd && mode === "rendered" ? (
          <div className="prose-cw max-w-3xl">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{data.text ?? ""}</ReactMarkdown>
          </div>
        ) : (
          <pre className="overflow-auto rounded bg-white p-3 text-sm leading-relaxed">
            {(data.text ?? "").split("\n").map((l, i) => (
              <div key={i} className="flex">
                <span className="mr-4 w-10 shrink-0 select-none text-right text-stone-400">{i + 1}</span>
                <span className="whitespace-pre-wrap break-all">{l}</span>
              </div>
            ))}
          </pre>
        )}
      </div>
      {dialog === "share" && <ShareDialog path={path} onClose={() => setDialog(null)} />}
      {dialog === "history" && <HistoryDialog path={path} onPick={setVersion} onClose={() => setDialog(null)} />}
      {dialog === "rename" && (
        <PromptDialog
          title="Rename or move"
          submitLabel="Move"
          fields={[{ name: "to", label: "New path", initial: path }]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            await api.send("POST", "/fs/move", { from: path, to: v.to });
            onChanged();
            router.push(`/f${v.to}`);
          }}
        />
      )}
      {dialog === "purpose" && (
        <PromptDialog
          title="Purpose"
          submitLabel="Save"
          fields={[{ name: "purpose", label: "One line saying what this is for", initial: node.purpose }]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            await api.send("POST", "/fs/purpose", { path, purpose: v.purpose });
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function TextBlock({ title, text }: { title: string; text: string | null }) {
  return (
    <div>
      <div className="mb-1 text-xs uppercase text-stone-500">{title}</div>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-stone-100 p-3 text-xs">{text ?? "Not extracted yet. Extraction runs in the background; reload in a moment."}</pre>
    </div>
  );
}
