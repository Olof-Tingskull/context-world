"use client";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Info } from "@/lib/api";
import { CloseIcon, ExternalIcon } from "./Icons";
import { Alert, Avatar, Badge, CopyButton, Loading, Spinner } from "./ui";

export function Modal({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-stone-900/40 p-0 backdrop-blur-[2px] sm:items-start sm:p-4 sm:pt-[12vh]" onClick={onClose}>
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-t-2xl bg-white shadow-2xl ring-1 ring-stone-200 sm:rounded-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-stone-900">{title}</h2>
            {subtitle && <p className="mt-0.5 truncate text-sm text-stone-500">{subtitle}</p>}
          </div>
          <button className="btn-icon -mt-1 -mr-2" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>
        <div className="px-5 pb-5">{children}</div>
      </div>
    </div>
  );
}

export function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : String(err);
}

/** Share with a handle, everyone, or a public link; revoke links and grants. */
export function ShareDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [target, setTarget] = useState("");
  const [access, setAccess] = useState("read");
  const [linkAccess, setLinkAccess] = useState("read");
  const [error, setError] = useState<string | null>(null);
  const [newLink, setNewLink] = useState<string | null>(null);

  const load = useCallback(() => {
    api.get<Info>("/fs/info", { path }).then(setInfo).catch((e) => setError(errorText(e)));
  }, [path]);
  useEffect(load, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.send("POST", "/fs/share", { path, target: target.trim(), access });
      setTarget("");
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function remove(principal: string) {
    await api.send("POST", "/fs/unshare", { path, target: principal }).catch((e) => setError(errorText(e)));
    load();
  }

  async function createLink() {
    setError(null);
    try {
      const res = await api.send<{ url: string }>("POST", "/fs/share", { path, target: "link", access: linkAccess });
      setNewLink(res.url);
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function revoke(id: string) {
    await api.send("DELETE", `/fs/links/${id}`).catch((e) => setError(errorText(e)));
    load();
  }

  const isApp = !!info?.app;
  return (
    <Modal title="Share" subtitle={path} onClose={onClose}>
      {!info ? (
        <Loading className="py-8" />
      ) : !info.acl ? (
        <Alert tone="info">Only the owner ({info.owner}) can share this.</Alert>
      ) : (
        <div className="flex flex-col gap-5 text-sm">
          <form onSubmit={add} className="flex flex-col gap-2 sm:flex-row">
            <input className="input flex-1" placeholder='Handle or "everyone"' value={target} onChange={(e) => setTarget(e.target.value)} autoFocus aria-label="Share with" />
            <div className="flex gap-2">
              <select className="input flex-1 sm:flex-none" value={access} onChange={(e) => setAccess(e.target.value)} aria-label="Access level">
                <option value="read">can read</option>
                <option value="write">can write</option>
                {isApp && <option value="use">can use (app)</option>}
              </select>
              <button className="btn-primary" disabled={!target.trim()}>
                Share
              </button>
            </div>
          </form>
          <section>
            <div className="label mb-2">People with access</div>
            <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
              <li className="flex items-center gap-3 px-3 py-2">
                <Avatar name={info.owner} />
                <span className="flex-1 truncate font-medium">{info.owner}</span>
                <span className="text-xs text-stone-500">owner</span>
              </li>
              {info.acl.map((a) => (
                <li key={a.principal} className="flex items-center gap-3 px-3 py-2">
                  <Avatar name={a.principal} />
                  <span className="flex-1 truncate">{a.principal === "everyone" ? "Everyone (logged in)" : a.principal}</span>
                  <Badge tone={a.access === "write" ? "indigo" : "neutral"}>{a.access}</Badge>
                  <button className="btn-ghost h-7 px-2 text-xs text-red-700 hover:bg-red-50 hover:text-red-800" onClick={() => remove(a.principal)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-xs text-stone-500">Grants apply to everything inside, unless a deeper item has its own sharing.</p>
          </section>
          <section>
            <div className="label mb-2">Public links</div>
            {info.links?.length ? (
              <ul className="mb-2 divide-y divide-stone-100 rounded-lg border border-stone-200">
                {info.links.map((l) => (
                  <li key={l.id} className="flex items-center gap-2 px-3 py-2">
                    <a className="min-w-0 flex-1 truncate text-indigo-700 hover:underline" href={l.url} target="_blank" rel="noreferrer" title={l.url}>
                      {l.url}
                    </a>
                    <Badge>{l.access}</Badge>
                    <CopyButton text={l.url} label="" className="btn-icon h-7 w-7" />
                    <button className="btn-ghost h-7 px-2 text-xs text-red-700 hover:bg-red-50 hover:text-red-800" onClick={() => revoke(l.id)}>
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mb-2 text-sm text-stone-500">No public links. Anyone with a link can {isApp ? "use or read" : "read"} this without logging in.</p>
            )}
            <div className="flex gap-2">
              <select className="input" value={linkAccess} onChange={(e) => setLinkAccess(e.target.value)} aria-label="Link access level">
                <option value="read">read</option>
                {isApp && <option value="use">use (app)</option>}
              </select>
              <button className="btn" onClick={createLink}>
                Create public link
              </button>
            </div>
            {newLink && (
              <Alert tone="success" className="mt-3">
                <div className="mb-1 font-medium">Link created</div>
                <div className="flex items-center gap-2">
                  <a className="min-w-0 flex-1 truncate underline" href={newLink} target="_blank" rel="noreferrer">
                    {newLink}
                  </a>
                  <CopyButton text={newLink} label="Copy" className="btn h-7 px-2 text-xs" />
                  <a className="btn-icon h-7 w-7" href={newLink} target="_blank" rel="noreferrer" aria-label="Open link">
                    <ExternalIcon className="h-3.5 w-3.5" />
                  </a>
                </div>
              </Alert>
            )}
          </section>
        </div>
      )}
      {error && <Alert className="mt-4">{error}</Alert>}
    </Modal>
  );
}

export function PromptDialog({
  title,
  fields,
  submitLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  fields: { name: string; label: string; placeholder?: string; initial?: string }[];
  submitLabel: string;
  onSubmit: (values: Record<string, string>) => Promise<void>;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(fields.map((f) => [f.name, f.initial ?? ""])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(values);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        {fields.map((f, i) => (
          <label key={f.name} className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium text-stone-700">{f.label}</span>
            <input className="input" autoFocus={i === 0} placeholder={f.placeholder} value={values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
          </label>
        ))}
        {error && <Alert>{error}</Alert>}
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={busy}>
            {busy && <Spinner className="h-3.5 w-3.5" />}
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
