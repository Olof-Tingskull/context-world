"use client";
import { useEffect, useState } from "react";
import { api, type Me } from "@/lib/api";
import { authClient } from "@/lib/auth-client";

function returnTo(): string {
  const r = new URLSearchParams(window.location.search).get("return");
  return r && r.startsWith("/") && !r.startsWith("//") ? r : "/";
}

/** Follows the OAuth continuation (MCP clients) or goes home. */
function finish(data: unknown) {
  const d = data as { redirect?: boolean; url?: string } | null;
  if (d?.url && d.redirect !== false) window.location.href = d.url;
  else window.location.href = returnTo();
}

export default function Login() {
  const [me, setMe] = useState<Me | null>(null);
  const [devName, setDevName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const isOAuth = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("client_id");

  useEffect(() => {
    api.get<Me>("/me").then(setMe);
  }, []);

  async function social(provider: string) {
    setError(null);
    const callbackURL = isOAuth ? undefined : returnTo();
    const res = await authClient.signIn.social({ provider: provider as "google", callbackURL });
    if (res.error) setError(res.error.message ?? "Login failed");
  }

  async function dev(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await authClient.$fetch("/dev-login", { method: "POST", body: { name: devName } });
    if (res.error) return setError(res.error.message ?? "Login failed");
    finish(res.data);
  }

  return (
    <main className="mx-auto mt-24 max-w-sm rounded-lg border border-stone-200 bg-white p-8 shadow-sm">
      <h1 className="text-2xl font-semibold">context-world</h1>
      <p className="mt-1 text-sm text-stone-600">{isOAuth ? "Log in to connect your AI client." : "A shared file tree for people and AI agents."}</p>
      {me?.user && !isOAuth && (
        <p className="mt-4 text-sm">
          You are logged in as {me.user.name}. <a className="underline" href="/">Continue</a>
        </p>
      )}
      <div className="mt-6 flex flex-col gap-2">
        {me?.providers.includes("google") && (
          <button className="btn justify-center py-2" onClick={() => social("google")}>
            Continue with Google
          </button>
        )}
        {me?.providers.includes("github") && (
          <button className="btn justify-center py-2" onClick={() => social("github")}>
            Continue with GitHub
          </button>
        )}
        {me && me.providers.length === 0 && !me.devLogin && (
          <p className="text-sm text-red-700">No login providers are configured. Set GOOGLE_* or GITHUB_* in .env.</p>
        )}
      </div>
      {me?.devLogin && (
        <form onSubmit={dev} className="mt-6 border-t border-stone-200 pt-4">
          <div className="text-xs uppercase tracking-wide text-stone-500">Dev login (local only)</div>
          <div className="mt-2 flex gap-2">
            <input className="input flex-1" placeholder="name, e.g. olof" value={devName} onChange={(e) => setDevName(e.target.value)} />
            <button className="btn-primary" disabled={!devName.trim()}>
              Log in
            </button>
          </div>
        </form>
      )}
      {error && <p className="mt-4 text-sm text-red-700">{error}</p>}
    </main>
  );
}
