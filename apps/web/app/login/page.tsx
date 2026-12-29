"use client";
import { useEffect, useState } from "react";
import { api, type Me } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { Alert, AuthCard, Badge, Skeleton } from "@/components/ui";

function returnTo(): string {
  const r = new URLSearchParams(window.location.search).get("return");
  return r && r.startsWith("/") && !r.startsWith("//") ? r : "/";
}

const LOGIN_ERRORS: Record<string, string> = {
  signup_disabled: "This account has no access here. New accounts are closed.",
  access_denied: "Login was cancelled.",
};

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
    const code = new URLSearchParams(window.location.search).get("error");
    if (code) setError(LOGIN_ERRORS[code] ?? `Login failed (${code}). Try again.`);
  }, []);

  async function social(provider: string) {
    setError(null);
    const callbackURL = isOAuth ? undefined : returnTo();
    const res = await authClient.signIn.social({ provider: provider as "google", callbackURL, errorCallbackURL: "/login" });
    if (res.error) setError(res.error.message ?? "Login failed");
  }

  async function dev(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await authClient.$fetch("/dev-login", { method: "POST", body: { name: devName } });
    if (res.error) return setError(res.error.message ?? "Login failed");
    finish(res.data);
  }

  const hasSocial = !!me && (me.providers.includes("google") || me.providers.includes("github"));
  return (
    <AuthCard>
      <h1 className="text-xl font-semibold tracking-tight">{isOAuth ? "Log in to connect" : "Welcome"}</h1>
      <p className="mt-1 text-sm text-stone-600">{isOAuth ? "Log in to connect your AI client." : "A shared file tree for people and AI agents."}</p>
      {!me && (
        <div className="mt-6 flex flex-col gap-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )}
      {me?.user && !isOAuth && (
        <Alert tone="info" className="mt-5">
          You are logged in as {me.user.name}.{" "}
          <a className="font-medium underline" href="/">
            Continue
          </a>
        </Alert>
      )}
      {hasSocial && (
        <div className="mt-6 flex flex-col gap-2">
          {me?.providers.includes("google") && (
            <button className="btn h-10 w-full text-sm" onClick={() => social("google")}>
              Continue with Google
            </button>
          )}
          {me?.providers.includes("github") && (
            <button className="btn h-10 w-full text-sm" onClick={() => social("github")}>
              Continue with GitHub
            </button>
          )}
        </div>
      )}
      {me && me.providers.length === 0 && !me.devLogin && <Alert className="mt-6">No login providers are configured. Set GOOGLE_* or GITHUB_* in .env.</Alert>}
      {me?.devLogin && (
        <form onSubmit={dev} className={hasSocial ? "mt-6 border-t border-stone-200 pt-5" : "mt-6"}>
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-2 text-sm font-medium text-stone-700">
              Dev login <Badge tone="amber">local only</Badge>
            </span>
            <div className="flex gap-2">
              <input className="input h-9 flex-1" placeholder="Name, e.g. olof" value={devName} onChange={(e) => setDevName(e.target.value)} autoFocus />
              <button className="btn-primary h-9" disabled={!devName.trim()}>
                Log in
              </button>
            </div>
          </label>
        </form>
      )}
      {error && <Alert className="mt-4">{error}</Alert>}
    </AuthCard>
  );
}
