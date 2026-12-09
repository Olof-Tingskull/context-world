"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError, type Me } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [handle, setHandle] = useState("");
  const [check, setCheck] = useState<{ available: boolean; error?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<Me>("/me").then((m) => {
      if (!m.user) router.replace("/login");
      else if (m.user.handle) router.replace(`/f/${m.user.handle}`);
      else {
        setMe(m);
        setHandle(m.user.name.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 30));
      }
    });
  }, [router]);

  useEffect(() => {
    if (!handle) return setCheck(null);
    const t = setTimeout(() => api.get<{ available: boolean; error?: string }>("/handle/check", { handle }).then(setCheck), 250);
    return () => clearTimeout(t);
  }, [handle]);

  if (!me) return <div className="p-8 text-stone-500">Loading…</div>;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.send<{ user: { handle: string } }>("POST", "/handle", { handle });
      router.replace(`/f/${res.user.handle}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  return (
    <main className="mx-auto mt-24 max-w-md rounded-lg border border-stone-200 bg-white p-8 shadow-sm">
      <h1 className="text-xl font-semibold">Choose your handle</h1>
      <p className="mt-2 text-sm text-stone-600">
        Your handle names your root folder (<code>/{handle || "handle"}</code>) and appears in the addresses of your pages and apps. It cannot be changed later.
      </p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
        <div className="flex items-center gap-1">
          <span className="text-stone-500">/</span>
          <input className="input flex-1" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} autoFocus />
        </div>
        <div className="h-5 text-sm">
          {check?.error ? <span className="text-red-700">{check.error}</span> : check ? (check.available ? <span className="text-green-700">Available</span> : <span className="text-red-700">Taken</span>) : null}
        </div>
        {error && <div className="text-sm text-red-700">{error}</div>}
        <button className="btn-primary justify-center" disabled={!check?.available}>
          Create my root
        </button>
      </form>
    </main>
  );
}
