"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError, type Me } from "@/lib/api";
import { Alert, AuthCard, Badge, Loading } from "@/components/ui";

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

  if (!me) return <Loading className="h-full" />;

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
    <AuthCard>
      <h1 className="text-xl font-semibold tracking-tight">Choose your handle</h1>
      <p className="mt-2 text-sm text-stone-600">
        Your handle names your root folder (<code className="rounded bg-stone-100 px-1 font-mono text-[0.9em]">/{handle || "handle"}</code>) and appears in the addresses of your pages and apps. It cannot be changed later.
      </p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-2">
        <div className="flex items-center rounded-md border border-stone-200 bg-white shadow-xs focus-within:border-indigo-400 focus-within:ring-3 focus-within:ring-indigo-100">
          <span className="pl-3 font-mono text-stone-400">/</span>
          <input className="h-10 flex-1 bg-transparent px-1 font-mono text-sm outline-none" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} autoFocus aria-label="Handle" />
          <span className="pr-3">{check && !check.error && (check.available ? <Badge tone="green">available</Badge> : <Badge tone="red">taken</Badge>)}</span>
        </div>
        <div className="min-h-5 text-sm">{check?.error && <span className="text-red-700">{check.error}</span>}</div>
        {error && <Alert>{error}</Alert>}
        <button className="btn-primary h-10 text-sm" disabled={!check?.available}>
          Create my root
        </button>
      </form>
    </AuthCard>
  );
}
