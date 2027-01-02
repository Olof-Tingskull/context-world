"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { api, formatBytes, type Info, type ListEntry, rawUrl, type ReadResult, UPLOAD_ACCEPT } from "@/lib/api";
import { useFiles } from "@/lib/files";
import { mathText, REHYPE, REMARK } from "@/lib/markdown";
import { canChange, canMove, fileHref, joinTo, nameOf, parentOf, same } from "@/lib/paths";
import { fromInput } from "@/lib/upload";
import { AppKeysDialog } from "./AppKeys";
import { errorText, Modal, PromptDialog, ShareDialog } from "./Dialogs";
import { useDragSource, useDropTarget } from "./drag";
import {
  AppIcon,
  ArrowRightIcon,
  CodeIcon,
  DownloadIcon,
  EditIcon,
  EntryIcon,
  ExternalIcon,
  FilePlusIcon,
  FolderIcon,
  FolderPlusIcon,
  FolderUpIcon,
  HistoryIcon,
  LockIcon,
  PlayIcon,
  ShareIcon,
  TagIcon,
  TrashIcon,
  PlugIcon,
  UploadIcon,
} from "./Icons";
import { NameInput } from "./NameInput";
import { type Mode, NodeBar } from "./NodeBar";
import { PdfView } from "./PdfView";
import { AccessBadge, OpenApp, sharingText } from "./Sharing";
import { FolderPicker } from "./Tree";
import { Alert, Badge, EmptyState, Loading, Menu, relativeTime, Spinner } from "./ui";

/** A toolbar button label that hides on narrow screens (the icon stays). */
function L({ children }: { children: ReactNode }) {
  return <span className="hidden sm:inline">{children}</span>;
}

function AppPanel({ info }: { info: Info }) {
  const app = info.app!;
  const [busy, setBusy] = useState(false);
  const [keys, setKeys] = useState(false);
  const takesData = !!app.api?.length || !!app.files;
  const status = app.status ?? "pending";
  const tone = status === "live" ? "green" : status === "error" ? "red" : "neutral";
  return (
    <div className={`card mb-5 overflow-hidden ${status === "error" ? "border-red-200" : ""}`}>
      <div className="flex flex-wrap items-center gap-3 p-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 ring-1 ring-violet-100">
          <AppIcon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-semibold">{app.name ?? info.node.name}</span>
            <Badge tone={tone}>
              <span className={`h-1.5 w-1.5 rounded-full ${status === "live" ? "bg-emerald-500" : status === "error" ? "bg-red-500" : "bg-stone-400"}`} />
              {status}
            </Badge>
          </div>
          <div className="mt-0.5 text-xs text-stone-500">App{app.version !== undefined ? ` · build ${app.version}` : ""}</div>
        </div>
        {takesData && info.access === "owner" && app.url && (
          <button className="btn" onClick={() => setKeys(true)}>
            <PlugIcon /> Service keys
          </button>
        )}
        {app.url && (
          <a className="btn-primary" href={app.url} target="_blank" rel="noreferrer" onClick={() => setBusy(true)}>
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <ExternalIcon />}
            {busy ? "Opening…" : "Open app"}
          </a>
        )}
      </div>
      {app.error && <pre className="max-h-60 overflow-auto border-t border-red-200 bg-red-50 px-4 py-3 font-mono text-xs whitespace-pre-wrap text-red-800">{app.error}</pre>}
      {keys && <AppKeysDialog path={info.node.path} url={app.url!} api={app.api ?? []} takesFiles={!!app.files} onClose={() => setKeys(false)} />}
    </div>
  );
}

type ItemDialog = "rename" | "move" | "purpose";

/** Renaming, moving, describing and removing: the same for files and folders. */
function useItemActions(path: string, info: Info, onChanged: () => void) {
  const router = useRouter();
  const files = useFiles();
  const [dialog, setDialog] = useState<ItemDialog | null>(null);
  const name = nameOf(path);
  const close = () => setDialog(null);
  async function del() {
    if (!confirm(`Move ${path}${info.node.kind === "folder" ? " and everything in it" : ""} to the trash?`)) return;
    try {
      await api.send("POST", "/fs/remove", { path });
      router.push(fileHref(parentOf(path)));
      onChanged();
    } catch (err) {
      files.setNotice({ tone: "error", text: errorText(err) });
    }
  }
  const movable = canMove({ path, access: info.canWrite ? info.access : "read", locked: info.node.locked });
  const items = [
    ...(movable
      ? [
          { label: "Rename", icon: <EditIcon />, onClick: () => setDialog("rename") },
          { label: "Move to…", icon: <ArrowRightIcon />, onClick: () => setDialog("move") },
        ]
      : []),
    ...(info.canWrite && path !== "/" ? [{ label: "Edit purpose", icon: <TagIcon />, onClick: () => setDialog("purpose") }] : []),
    ...(movable ? [{ label: "Move to trash", icon: <TrashIcon />, onClick: del, danger: true }] : []),
  ];
  const dialogs = (
    <>
      {dialog === "rename" && (
        <PromptDialog
          title="Rename"
          submitLabel="Rename"
          fields={[{ name: "name", label: "Name", initial: name }]}
          onClose={close}
          onSubmit={async (v) => {
            const next = v.name!.trim();
            if (!next || next.includes("/")) throw new Error("A name cannot be empty or contain a slash.");
            await files.move(path, joinTo(parentOf(path), next));
          }}
        />
      )}
      {dialog === "move" && <MoveDialog path={path} onClose={close} />}
      {dialog === "purpose" && <PurposeDialog info={info} onChanged={onChanged} onClose={close} />}
    </>
  );
  return { items, dialogs };
}

function MoveDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const files = useFiles();
  const [folder, setFolder] = useState(parentOf(path));
  return (
    <Modal title={`Move ${nameOf(path)}`} subtitle={`To ${folder}`} onClose={onClose}>
      <FolderPicker path={path} picked={folder} onPick={setFolder} />
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn-primary"
          disabled={same(folder, parentOf(path))}
          onClick={() => {
            onClose();
            void files.move(path, joinTo(folder, nameOf(path)));
          }}
        >
          Move here
        </button>
      </div>
    </Modal>
  );
}

const KINDS: Record<string, string> = { pdf: "PDF", image: "Image", sqlite: "SQLite database" };
const kindOf = ({ node, app }: Info) =>
  app ? "App" : node.kind === "folder" ? "Folder" : node.mimeType === "text/html" ? "Page (HTML)" : node.mimeType === "text/markdown" ? "Markdown" : (KINDS[node.fileKind ?? ""] ?? "Text");

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 py-2.5">
      <dt className="w-24 shrink-0 text-[13px] text-stone-500 sm:w-32">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm break-words text-stone-900">{children}</dd>
    </div>
  );
}

/** What is known about a file or folder. */
function InfoView({ info, bytes, buttons, onChanged, children }: { info: Info; bytes?: number; buttons?: ReactNode; onChanged: () => void; children?: ReactNode }) {
  const files = useFiles();
  const [naming, setNaming] = useState(false);
  const [describing, setDescribing] = useState(false);
  const n = info.node;
  const movable = canMove({ path: n.path, access: info.canWrite ? info.access : "read", locked: n.locked });
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8 sm:py-8">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-stone-100 [&_svg]:h-5.5 [&_svg]:w-5.5">
          <EntryIcon entry={{ name: n.name, kind: n.kind, fileKind: n.fileKind, app: info.app }} />
        </span>
        <div className="min-w-0 flex-1">
          {naming ? (
            <NameInput
              name={n.name}
              isFile={n.kind === "file"}
              className="text-xl font-semibold tracking-tight"
              onDone={(name) => {
                setNaming(false);
                if (name) void files.move(n.path, joinTo(parentOf(n.path), name));
              }}
            />
          ) : (
            <h2 className="truncate text-xl font-semibold tracking-tight" onDoubleClick={movable ? () => setNaming(true) : undefined} title={movable ? "Double-click to rename" : undefined}>
              {n.name}
            </h2>
          )}
          <p className="text-[13px] text-stone-500">{kindOf(info)}</p>
        </div>
      </div>
      {buttons && <div className="mt-5 flex flex-wrap gap-2">{buttons}</div>}
      <dl className="mt-5 divide-y divide-stone-100 border-y border-stone-100">
        <Fact label="Purpose">
          {n.purpose || <span className="text-stone-400">Not written yet</span>}
          {info.canWrite && (
            <button className="ml-2 cursor-pointer text-[13px] text-indigo-700 hover:underline" onClick={() => setDescribing(true)}>
              Edit
            </button>
          )}
        </Fact>
        <Fact label="Path">
          <span className="font-mono text-[13px] break-all">{n.path}</span>
        </Fact>
        {bytes !== undefined && <Fact label="Size">{formatBytes(bytes)}</Fact>}
        {n.updatedAt && (
          <Fact label="Modified">
            <span title={relativeTime(n.updatedAt)}>{new Date(n.updatedAt).toLocaleString()}</span>
          </Fact>
        )}
        <Fact label="Owner">@{info.owner.replace(/^@/, "")}</Fact>
        <Fact label="Access">
          <span className="inline-flex flex-wrap items-center gap-2">
            <AccessBadge access={info.access} sharing={info.sharing} sentence />
            {n.locked && (
              <Badge tone="amber">
                <LockIcon className="h-3 w-3" /> locked
              </Badge>
            )}
            {info.sharing && <span className="text-[13px] text-stone-500">{sharingText(info.sharing)}</span>}
          </span>
        </Fact>
        {info.schema && (
          <Fact label="Schema">
            <span className="font-mono text-[13px]">{info.schema}</span>
          </Fact>
        )}
      </dl>
      {children}
      {describing && <PurposeDialog info={info} onChanged={onChanged} onClose={() => setDescribing(false)} />}
    </div>
  );
}

function PurposeDialog({ info, onChanged, onClose }: { info: Info; onChanged: () => void; onClose: () => void }) {
  return (
    <PromptDialog
      title="Purpose"
      submitLabel="Save"
      fields={[{ name: "purpose", label: "One line saying what this is for", initial: info.node.purpose }]}
      onClose={onClose}
      onSubmit={async (v) => {
        await api.send("POST", "/fs/purpose", { path: info.node.path, purpose: v.purpose });
        onChanged();
      }}
    />
  );
}

/** A folder. `entries` is null when they could not be listed (`loadError` says why). */
export function FolderView({ path, info, mode, entries, loadError, onChanged }: { path: string; info: Info; mode: Mode; entries: ListEntry[] | null; loadError: string | null; onChanged: () => void }) {
  const router = useRouter();
  const files = useFiles();
  const dragSource = useDragSource();
  const dropTarget = useDropTarget();
  const actions = useItemActions(path, info, onChanged);
  const [dialog, setDialog] = useState<"folder" | "file" | "share" | "trash" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const picked = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) void files.upload(path, fromInput(e.target.files));
    // The same files can then be picked again.
    e.target.value = "";
  };

  const canWrite = info.canWrite;
  const isRoot = path === "/";
  const isOwner = info.access === "owner";
  const here = dropTarget("list", path, canWrite);
  const share = isOwner && !isRoot && { label: "Share", icon: <ShareIcon />, onClick: () => setDialog("share") };
  const trash = isOwner && { label: "Show deleted items", icon: <HistoryIcon />, onClick: () => setDialog("trash") };
  return (
    <>
    <NodeBar
      path={path}
      mode={mode}
      icon={<EntryIcon entry={{ name: info.node.name, kind: "folder", fileKind: null, app: info.app }} />}
      title={isRoot ? "All roots" : undefined}
      menu={<Menu items={[...(share ? [share] : []), ...actions.items, ...(trash ? [trash] : [])]} />}
    />
    {mode === "info" && !isRoot ? (
      <InfoView
        info={info}
        onChanged={onChanged}
        buttons={
          isOwner && (
            <>
              <button className="btn" onClick={() => setDialog("share")}>
                <ShareIcon /> Share
              </button>
              <button className="btn" onClick={() => setDialog("trash")}>
                <HistoryIcon /> Deleted items
              </button>
            </>
          )
        }
      >
        {entries && (
          <p className="mt-4 text-[13px] text-stone-500">
            {entries.length} {entries.length === 1 ? "item" : "items"} in the folder
          </p>
        )}
      </InfoView>
    ) : (
    <div className="relative flex flex-1 flex-col px-4 py-4 sm:px-6" {...here.props}>
      {here.over && (
        <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-50/80">
          <div className="flex items-center gap-2 text-sm font-medium text-indigo-700">
            {here.moving ? <ArrowRightIcon /> : <UploadIcon />} Drop to {here.moving ? "move" : "upload"} to {path}
          </div>
        </div>
      )}
      {info.app && <AppPanel info={info} />}
      {info.node.purpose && <p className="mb-4 max-w-3xl text-sm text-stone-500">{info.node.purpose}</p>}
      {canWrite && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <button className="btn-primary" onClick={() => fileInput.current?.click()} title="Upload PDFs, images or text files (or drop them here)">
            <UploadIcon /> Upload
          </button>
          <button className="btn" onClick={() => folderInput.current?.click()} title="Upload a folder with everything in it (or drop it here)">
            <FolderUpIcon /> <L>Upload folder</L>
          </button>
          <button className="btn" onClick={() => setDialog("folder")} title="New folder">
            <FolderPlusIcon /> <L>New folder</L>
          </button>
          <button className="btn" onClick={() => setDialog("file")} title="New file">
            <FilePlusIcon /> <L>New file</L>
          </button>
          <input ref={fileInput} type="file" multiple hidden accept={UPLOAD_ACCEPT} onChange={picked} />
          <input ref={folderInput} type="file" webkitdirectory="" multiple hidden onChange={picked} />
        </div>
      )}
      {loadError && <Alert className="mb-3">{loadError}</Alert>}
      {!entries ? null : entries.length === 0 ? (
        <EmptyState icon={<FolderIcon className="h-5 w-5" />} title="This folder is empty">
          {canWrite ? (
            <>
              Drop files or folders here, or
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button className="btn" onClick={() => fileInput.current?.click()}>
                  <UploadIcon /> Upload
                </button>
                <button className="btn" onClick={() => setDialog("file")}>
                  <FilePlusIcon /> New file
                </button>
                <button className="btn" onClick={() => setDialog("folder")}>
                  <FolderPlusIcon /> New folder
                </button>
              </div>
            </>
          ) : (
            "Nothing here that you can see."
          )}
        </EmptyState>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50/80 text-left">
                <th className="label w-auto px-4 py-2 md:w-[30%]">Name</th>
                <th className="label hidden px-3 py-2 md:table-cell">Purpose</th>
                <th className="label hidden w-28 px-3 py-2 text-right sm:table-cell">Size</th>
                <th className="label hidden w-32 px-3 py-2 lg:table-cell">Modified</th>
                <th className="label hidden w-24 px-4 py-2 sm:table-cell">Access</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {entries.map((e) => {
                const drop = dropTarget("list", e.path, canChange(e) && e.access !== "use");
                return (
                  <tr
                    key={e.path}
                    {...dragSource(e)}
                    {...(e.kind === "folder" ? drop.props : {})}
                    className={`group cursor-pointer ${drop.over ? "bg-indigo-50 outline-2 -outline-offset-2 outline-indigo-300" : "hover:bg-stone-50"}`}
                    onClick={(ev) => {
                      if ((ev.target as HTMLElement).closest("a")) return;
                      router.push(fileHref(e.path));
                    }}
                  >
                    <td className="px-4 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <EntryIcon entry={e} />
                        <Link className="truncate font-medium text-stone-900 group-hover:underline" href={fileHref(e.path)} draggable={false} title={e.name}>
                          {e.name}
                        </Link>
                        {e.app && (
                          <Badge tone={e.app.status === "error" ? "red" : "violet"} className="hidden sm:inline-flex">
                            app {e.app.status}
                          </Badge>
                        )}
                        <OpenApp entry={e} />
                      </div>
                      {e.purpose && <div className="mt-0.5 truncate pl-6.5 text-xs text-stone-500 md:hidden">{e.purpose}</div>}
                    </td>
                    <td className="hidden truncate px-3 py-2.5 text-stone-600 md:table-cell" title={e.purpose}>
                      {e.purpose}
                    </td>
                    <td className="hidden px-3 py-2.5 text-right whitespace-nowrap text-stone-500 tabular-nums sm:table-cell">
                      {e.kind === "file" ? (
                        <>
                          {formatBytes(e.bytes)} <span className="text-stone-300">·</span> v{e.version}
                        </>
                      ) : (
                        ""
                      )}
                    </td>
                    <td className="hidden px-3 py-2.5 whitespace-nowrap text-stone-500 lg:table-cell" title={e.updatedAt ? new Date(e.updatedAt).toLocaleString() : ""}>
                      {relativeTime(e.updatedAt)}
                    </td>
                    <td className="hidden px-4 py-2.5 text-xs sm:table-cell">
                      <AccessBadge access={e.access} sharing={e.sharing} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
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
            await api.send("POST", "/fs/mkdir", { path: joinTo(path, v.name!), purpose: v.purpose });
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
            const p = joinTo(path, v.name!);
            await api.send("PUT", "/fs/write", { path: p, content: "", expectedVersion: "new", purpose: v.purpose });
            router.push(`${fileHref(p)}?edit=1`);
            onChanged();
          }}
        />
      )}
      {dialog === "share" && <ShareDialog path={path} onClose={() => (setDialog(null), onChanged())} />}
      {dialog === "trash" && <TrashDialog path={path} onClose={() => setDialog(null)} onRestored={onChanged} />}
      {actions.dialogs}
    </>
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
    <Modal title="Trash" subtitle={`Deleted items in ${path}`} onClose={onClose}>
      {!items ? (
        <Loading className="py-8" />
      ) : items.length === 0 ? (
        <EmptyState icon={<TrashIcon className="h-5 w-5" />} title="Nothing deleted here" className="py-8" />
      ) : (
        <ul className="max-h-80 divide-y divide-stone-100 overflow-auto rounded-lg border border-stone-200 text-sm">
          {items.map((i) => (
            <li key={i.path + i.deletedAt} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {i.path}
                  {i.kind === "folder" ? "/" : ""}
                </div>
                <div className="text-xs text-stone-500">Deleted {relativeTime(i.deletedAt)}</div>
              </div>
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
      {error && <Alert className="mt-3">{error}</Alert>}
    </Modal>
  );
}

function PageFrame({ url, name }: { url: string; name: string }) {
  return (
    <iframe
      src={url}
      title={name}
      className="min-h-0 w-full flex-1 bg-white"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock"
      allow="fullscreen; clipboard-write"
      referrerPolicy="no-referrer"
    />
  );
}

function SqliteView({ path, summary }: { path: string; summary: string | null }) {
  const [sql, setSql] = useState("select name from sqlite_master where type = 'table'");
  const [result, setResult] = useState<{ columns: string[]; rows: unknown[][]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setError(null);
    setBusy(true);
    try {
      setResult(await api.send("POST", "/fs/query", { path, sql }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="label mb-1.5">Schema</div>
        <pre className="card overflow-auto p-4 font-mono text-xs leading-5 whitespace-pre-wrap text-stone-700">{summary}</pre>
      </div>
      <div>
        <div className="label mb-1.5">Query (read-only)</div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1 font-mono" value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} spellCheck={false} aria-label="SQL query" />
          <button className="btn-primary" onClick={run} disabled={busy}>
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />} Run
          </button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {result && (
        <div>
          <div className="mb-1.5 text-xs text-stone-500">
            {result.rows.length} row{result.rows.length === 1 ? "" : "s"}
            {result.truncated ? " (showing the first 500)" : ""}
          </div>
          <div className="card max-h-[60vh] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0">
                <tr>
                  {result.columns.map((c) => (
                    <th key={c} className="border-b border-stone-200 bg-stone-50 px-3 py-2 text-left font-semibold whitespace-nowrap text-stone-600">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {result.rows.map((r, i) => (
                  <tr key={i} className="hover:bg-stone-50">
                    {r.map((v, j) => (
                      <td key={j} className="px-3 py-1.5 align-top font-mono">
                        {v === null ? <span className="text-stone-400">null</span> : String(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

/** The versions of a file; picking one shows it. */
function History({ path, shown, onPick }: { path: string; shown: number; onPick: (v: number) => void }) {
  const [versions, setVersions] = useState<{ version: number; createdAt: string; via: string; createdBy: string | null; bytes: number; purpose: string; current: boolean }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    api
      .get<{ versions: NonNullable<typeof versions> }>("/fs/history", { path })
      .then((r) => setVersions(r.versions))
      .catch((err) => setError(errorText(err)));
  }, [path]);
  const few = all ? versions : versions?.slice(0, 8);
  return (
    <section className="mt-8">
      <h3 className="label mb-2">Versions</h3>
      {error && <Alert>{error}</Alert>}
      {!few && !error && <Loading className="appear-late py-6" />}
      {few && (
        <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 text-sm">
          {few.map((v) => (
            <li key={v.version}>
              <button className={`flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left hover:bg-stone-50 ${v.version === shown ? "bg-stone-50" : ""}`} onClick={() => onPick(v.version)} title="Show this version">
                <span className="w-9 shrink-0 font-mono text-xs font-semibold text-stone-700">v{v.version}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{v.purpose || <span className="text-stone-400">no purpose</span>}</span>
                  <span className="block text-xs text-stone-500">
                    {new Date(v.createdAt).toLocaleString()} · {v.via}
                    {v.createdBy ? ` · @${v.createdBy}` : ""} · {formatBytes(v.bytes)}
                  </span>
                </span>
                {v.current && <Badge tone="green">current</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {versions && versions.length > 8 && !all && (
        <button className="btn-ghost mt-2" onClick={() => setAll(true)}>
          Show all {versions.length}
        </button>
      )}
    </section>
  );
}

interface FileViewProps {
  path: string;
  info: Info;
  mode: Mode;
  /** The content of the current version; null when it could not be read (`loadError` says why). */
  current: ReadResult | null;
  /** Where an HTML file is served as a page. */
  pageUrl: string | null;
  /** Changes when the files beside an HTML page have, so that it is loaded again. */
  parts: number;
  loadError: string | null;
  onChanged: () => void;
  startEditing: boolean;
}

export function FileView({ path, info, mode, current, pageUrl, parts, loadError, onChanged, startEditing }: FileViewProps) {
  const router = useRouter();
  const files = useFiles();
  const actions = useItemActions(path, info, onChanged);
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [data, setData] = useState<ReadResult | null>(current);
  const [error, setError] = useState<string | null>(loadError);
  const [editing, setEditing] = useState(startEditing && !!current && info.node.fileKind === "text");
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(current?.text ?? "");
  const [dialog, setDialog] = useState<"share" | null>(null);
  const [source, setSource] = useState(false);
  const node = info.node;
  const isHtml = node.mimeType === "text/html";
  const isMd = node.mimeType === "text/markdown";

  useEffect(() => {
    if (!editing) return;
    const { editing: at } = files;
    at.current = path;
    return () => {
      at.current = null;
    };
  }, [editing, files.editing, path]);

  /** Shows another version, or the current one again (undefined). */
  async function pick(v: number | undefined) {
    setError(null);
    try {
      const next = v === undefined || v === node.version ? current : await api.get<ReadResult>("/fs/read", { path, version: v });
      setVersion(v);
      setData(next);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function save() {
    if (!data || saving) return;
    setError(null);
    setSaving(true);
    try {
      await api.send("PUT", "/fs/write", { path, content: draft, expectedVersion: info.node.version });
      setData({ ...data, text: draft });
      setEditing(false);
      // Drops ?edit=1 at once, so that the file does not open in the editor again when it is reloaded.
      window.history.replaceState(null, "", window.location.pathname);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const old = version !== undefined && version !== node.version;
  const link = (href: string) => window.open(href, "_blank", "noopener");
  const menu = [
    ...(pageUrl || node.fileKind === "pdf" || node.fileKind === "image" ? [{ label: "Open in new tab", icon: <ExternalIcon />, onClick: () => link(pageUrl ?? rawUrl(path, version)) }] : []),
    { label: "Download", icon: <DownloadIcon />, onClick: () => window.location.assign(rawUrl(path, version, true)) },
    ...(info.access === "owner" ? [{ label: "Share", icon: <ShareIcon />, onClick: () => setDialog("share") }] : []),
    ...actions.items,
  ];
  /** These fill the panel; the rest is read with air around it. */
  const fills = !editing && (node.fileKind === "pdf" || node.fileKind === "image" || (isHtml && !source && !old));
  return (
    <>
      <NodeBar path={path} mode={mode} icon={<EntryIcon entry={{ name: node.name, kind: "file", fileKind: node.fileKind, app: null }} />} menu={<Menu items={menu} />} chat={!!pageUrl && info.canWrite && mode === "view"}>
        {mode === "view" &&
          (editing ? (
            <>
              <button className="btn" onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </button>
              <button className="btn-primary" onClick={save} disabled={saving} title="Save (⌘S)">
                {saving && <Spinner className="h-3.5 w-3.5" />} Save
              </button>
            </>
          ) : (
            <>
              {(isHtml || isMd) && !old && (
                <button
                  className={`btn-icon ${source ? "bg-stone-100 text-stone-900" : ""}`}
                  onClick={() => setSource(!source)}
                  aria-pressed={source}
                  aria-label="Source"
                  title={source ? "Hide the source" : "Show the source"}
                >
                  <CodeIcon />
                </button>
              )}
              {info.canWrite && node.fileKind === "text" && !old && (
                <button className="btn-ghost px-2" onClick={() => (setDraft(data?.text ?? ""), setEditing(true))} title="Edit">
                  <EditIcon /> <L>Edit</L>
                </button>
              )}
            </>
          ))}
      </NodeBar>
      {mode === "view" && old && (
        <Alert tone="warning" className="m-3">
          Viewing v{version}. The current version is v{node.version}.{" "}
          <button className="cursor-pointer font-medium underline" onClick={() => pick(undefined)}>
            Back to current
          </button>
        </Alert>
      )}
      {error && <Alert className="m-3">{error}</Alert>}
      {mode === "info" ? (
        <InfoView
          info={info}
          bytes={current?.bytes}
          onChanged={onChanged}
          buttons={
            <>
              {info.access === "owner" && (
                <button className="btn" onClick={() => setDialog("share")}>
                  <ShareIcon /> Share
                </button>
              )}
              <a className="btn" href={rawUrl(path, version, true)}>
                <DownloadIcon /> Download
              </a>
            </>
          }
        >
          <History
            path={path}
            shown={version ?? node.version}
            onPick={(v) => {
              void pick(v);
              router.replace(fileHref(path));
            }}
          />
          {current && node.fileKind === "image" && <TextBlock title="Description (generated)" text={current.text} />}
          {current && node.fileKind === "pdf" && <TextBlock title="Extracted text" text={current.text} />}
        </InfoView>
      ) : (
      <div className={`flex flex-1 flex-col ${fills ? "" : "mx-auto w-full max-w-5xl px-4 py-4 sm:px-6"}`}>
        {!data ? null : editing ? (
          <textarea
            className="card min-h-[60vh] w-full flex-1 resize-y p-4 font-mono text-[13px] leading-6 outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-100"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                e.preventDefault();
                save();
              }
            }}
            spellCheck={false}
            autoFocus
            aria-label="File content"
          />
        ) : node.fileKind === "image" ? (
          <div className="relative flex-1 bg-stone-100">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={rawUrl(path, version)} alt={data.text ?? node.name} className="absolute inset-0 h-full w-full object-scale-down p-4 sm:p-6" />
          </div>
        ) : node.fileKind === "pdf" ? (
          <PdfView url={rawUrl(path, version)} name={node.name} />
        ) : node.fileKind === "sqlite" ? (
          <SqliteView path={path} summary={data.text} />
        ) : isHtml && !source && !old ? (
          pageUrl && <PageFrame key={`${pageUrl}:${parts}`} url={pageUrl} name={node.name} />
        ) : isMd && !source ? (
          <article className="mx-auto w-full max-w-3xl py-4 sm:py-6">
            <div className="prose-cw">
              <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE}>
                {mathText(data.text ?? "")}
              </ReactMarkdown>
            </div>
          </article>
        ) : (
          <div className="card overflow-auto">
            <pre className="py-3 font-mono text-[13px] leading-6">
              {(data.text ?? "").split("\n").map((l, i) => (
                <div key={i} className="flex hover:bg-stone-50">
                  <span className="sticky left-0 w-12 shrink-0 bg-white pr-4 text-right text-stone-300 select-none">{i + 1}</span>
                  <span className="pr-4 break-all whitespace-pre-wrap text-stone-800">{l}</span>
                </div>
              ))}
            </pre>
          </div>
        )}
      </div>
      )}
      {dialog === "share" && <ShareDialog path={path} onClose={() => (setDialog(null), onChanged())} />}
      {actions.dialogs}
    </>
  );
}

function TextBlock({ title, text }: { title: string; text: string | null }) {
  return (
    <div className="mt-8">
      <div className="label mb-1.5">{title}</div>
      {text !== null ? (
        <pre className="card max-h-80 overflow-auto p-4 text-[13px] leading-6 whitespace-pre-wrap text-stone-700">{text}</pre>
      ) : (
        <Alert tone="info">Not extracted yet. Extraction runs in the background; reload in a moment.</Alert>
      )}
    </div>
  );
}
