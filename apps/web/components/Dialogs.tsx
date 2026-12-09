"use client";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Info } from "@/lib/api";

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onClick={onClose}>
      <div className="w-full max-w-lg rounded-lg bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button className="text-stone-500 hover:text-stone-900" onClick={onClose}>
            ✕
          </button>
        </div>
        {children}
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
    <Modal title={`Share ${path}`} onClose={onClose}>
      {!info ? (
        <div className="text-sm text-stone-500">Loading…</div>
      ) : !info.acl ? (
        <div className="text-sm text-stone-600">Only the owner ({info.owner}) can share this.</div>
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          <form onSubmit={add} className="flex gap-2">
            <input className="input flex-1" placeholder='handle or "everyone"' value={target} onChange={(e) => setTarget(e.target.value)} />
            <select className="input" value={access} onChange={(e) => setAccess(e.target.value)}>
              <option value="read">read</option>
              <option value="write">write</option>
              {isApp && <option value="use">use (app)</option>}
            </select>
            <button className="btn-primary" disabled={!target.trim()}>
              Share
            </button>
          </form>
          <div>
            <div className="mb-1 text-xs uppercase text-stone-500">People with access</div>
            <ul className="divide-y divide-stone-100 rounded border border-stone-200">
              <li className="flex justify-between px-2 py-1">
                <span>{info.owner}</span>
                <span className="text-stone-500">owner</span>
              </li>
              {info.acl.map((a) => (
                <li key={a.principal} className="flex items-center justify-between px-2 py-1">
                  <span>{a.principal === "everyone" ? "Everyone (logged in)" : a.principal}</span>
                  <span className="flex items-center gap-2 text-stone-500">
                    {a.access}
                    <button className="text-red-700 hover:underline" onClick={() => remove(a.principal)}>
                      remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-stone-500">Grants apply to everything inside, unless a deeper item has its own sharing.</p>
          </div>
          <div>
            <div className="mb-1 text-xs uppercase text-stone-500">Public links (no login needed)</div>
            <ul className="mb-2 divide-y divide-stone-100 rounded border border-stone-200">
              {info.links?.length ? (
                info.links.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2 px-2 py-1">
                    <a className="truncate text-blue-700 underline" href={l.url} target="_blank" rel="noreferrer">
                      {l.url}
                    </a>
                    <span className="flex shrink-0 items-center gap-2 text-stone-500">
                      {l.access}
                      <button className="text-red-700 hover:underline" onClick={() => revoke(l.id)}>
                        revoke
                      </button>
                    </span>
                  </li>
                ))
              ) : (
                <li className="px-2 py-1 text-stone-400">No links</li>
              )}
            </ul>
            <div className="flex gap-2">
              <select className="input" value={linkAccess} onChange={(e) => setLinkAccess(e.target.value)}>
                <option value="read">read</option>
                {isApp && <option value="use">use (app)</option>}
              </select>
              <button className="btn" onClick={createLink}>
                Create public link
              </button>
            </div>
            {newLink && (
              <div className="mt-2 break-all rounded bg-green-50 p-2 text-xs">
                Link created: <a className="underline" href={newLink} target="_blank" rel="noreferrer">{newLink}</a>
              </div>
            )}
          </div>
        </div>
      )}
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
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
          <label key={f.name} className="flex flex-col gap-1 text-sm">
            <span className="text-stone-600">{f.label}</span>
            <input className="input" autoFocus={i === 0} placeholder={f.placeholder} value={values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
          </label>
        ))}
        {error && <p className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
