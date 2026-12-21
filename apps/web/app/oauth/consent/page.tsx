"use client";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, AuthCard, Badge, Spinner } from "@/components/ui";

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
    <AuthCard>
      <h1 className="text-xl font-semibold tracking-tight">Connect {client?.name ?? "an AI client"}?</h1>
      <p className="mt-3 text-sm text-stone-600">
        It will be able to list, read, search, write and share files in context-world as you, with your permissions. You can revoke access by logging out of all sessions.
      </p>
      {scopes.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {scopes.map((s) => (
            <Badge key={s} className="font-mono">
              {s}
            </Badge>
          ))}
        </div>
      )}
      {error && <Alert className="mt-4">{error}</Alert>}
      <div className="mt-6 flex gap-2">
        <button className="btn-primary h-9 flex-1" disabled={busy} onClick={() => decide(true)}>
          {busy && <Spinner className="h-3.5 w-3.5" />} Allow
        </button>
        <button className="btn h-9 flex-1" disabled={busy} onClick={() => decide(false)}>
          Deny
        </button>
      </div>
    </AuthCard>
  );
}
