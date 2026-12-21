// Provider-neutral stream events and the message parts they build.
// apps/web/lib/chat.ts has a copy of these types and of applyEvent: keep them in sync.

export type Provider = "claude" | "gemini";

export type ToolStatus = "running" | "done" | "error";

export type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; id: string; name: string; input: unknown; output?: string; status: ToolStatus };

export type RunStatus = "done" | "stopped" | "error";

export type ChatEvent =
  | { type: "run_start"; messageId: string; provider: Provider; model: string; effort: string | null }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_start"; id: string; name: string; input?: unknown }
  | { type: "tool_input"; id: string; input: unknown }
  | { type: "tool_end"; id: string; output: string; isError: boolean }
  | { type: "run_end"; status: RunStatus; error?: string };

/** Applies one event to a list of parts (returns a new list). Deltas extend the last part of the same kind. */
export function applyEvent(parts: Part[], ev: ChatEvent): Part[] {
  switch (ev.type) {
    case "text":
    case "thinking": {
      if (!ev.delta) return parts;
      const last = parts[parts.length - 1];
      if (last && last.type === ev.type) return [...parts.slice(0, -1), { ...last, text: last.text + ev.delta }];
      return [...parts, { type: ev.type, text: ev.delta }];
    }
    case "tool_start": {
      if (parts.some((p) => p.type === "tool" && p.id === ev.id)) {
        return ev.input === undefined ? parts : parts.map((p) => (p.type === "tool" && p.id === ev.id ? { ...p, input: ev.input } : p));
      }
      return [...parts, { type: "tool", id: ev.id, name: ev.name, input: ev.input ?? {}, status: "running" }];
    }
    case "tool_input":
      return parts.map((p) => (p.type === "tool" && p.id === ev.id ? { ...p, input: ev.input } : p));
    case "tool_end":
      return parts.map((p) => (p.type === "tool" && p.id === ev.id ? { ...p, output: ev.output, status: ev.isError ? "error" : "done" } : p));
    case "run_end":
      // A tool still running when the turn ends never finished.
      return ev.status === "done" ? parts : parts.map((p) => (p.type === "tool" && p.status === "running" ? { ...p, status: "error", output: p.output ?? (ev.status === "stopped" ? "Stopped." : "Did not finish.") } : p));
    default:
      return parts;
  }
}

/** Plain-text rendering of earlier messages, for a model that cannot continue the native session. */
export function transcriptText(messages: { role: string; parts: Part[] }[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    const body = m.parts
      .map((p) => (p.type === "text" ? p.text : p.type === "tool" ? `[tool ${p.name}(${JSON.stringify(p.input)}) -> ${(p.output ?? "").slice(0, 2000)}]` : ""))
      .filter(Boolean)
      .join("\n");
    if (body) lines.push(`${m.role === "user" ? "User" : "Assistant"}: ${body}`);
  }
  return lines.join("\n\n");
}
