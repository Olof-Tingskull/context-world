"use client";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";

/** OAuth consent for MCP clients (e.g. Claude Code) asking to act as you. */
export default function OAuthConsent() {
  const [client, setClient] = useState<{ name?: string; uri?: string } | null>(null);
  const [scopes, setScopes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setScopes((params.get("scope") ?? "").split(" ").filter(Boolean));
    const clientId = params.get("client_id");
    if (clientId) {
      authClient
        .$fetch<{ client_name?: string; client_uri?: string }>("/oauth2/public-client", { method: "GET", query: { client_id: clientId } })
        .then((r) => setClient({ name: r.data?.client_name, uri: r.data?.client_uri }))
        .catch(() => setClient({}));
    }
  }, []);

  async function decide(accept: boolean) {
    setBusy(true);
    setError(null);
    const res = await authClient.$fetch<{ url?: string; redirect?: boolean }>("/oauth2/consent", { method: "POST", body: { accept } });
    setBusy(false);
    if (res.error) return setError(res.error.message ?? "Failed");
    if (res.data?.url) window.location.href = res.data.url;
  }

  return (
    <main className="mx-auto mt-24 max-w-md rounded-lg border border-stone-200 bg-white p-8 shadow-sm">
      <h1 className="text-xl font-semibold">Connect {client?.name ?? "an AI client"}?</h1>
      <p className="mt-3 text-sm text-stone-600">
        It will be able to list, read, search, write and share files in context-world as you, with your permissions. You can revoke access by logging out of all sessions.
      </p>
      {scopes.length > 0 && <p className="mt-2 text-xs text-stone-500">Scopes: {scopes.join(", ")}</p>}
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-6 flex gap-2">
        <button className="btn-primary" disabled={busy} onClick={() => decide(true)}>
          Allow
        </button>
        <button className="btn" disabled={busy} onClick={() => decide(false)}>
          Deny
        </button>
      </div>
    </main>
  );
}
