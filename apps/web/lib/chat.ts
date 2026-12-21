// Chat types and the event reducer. A copy of packages/chat/src/events.ts (types and applyEvent): keep them in sync.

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
      return ev.status === "done" ? parts : parts.map((p) => (p.type === "tool" && p.status === "running" ? { ...p, status: "error", output: p.output ?? (ev.status === "stopped" ? "Stopped." : "Did not finish.") } : p));
    default:
      return parts;
  }
}

export interface Chat {
  id: string;
  title: string;
  provider: Provider;
  model: string;
  effort: string | null;
  createdAt: string;
  updatedAt: string;
  running?: boolean;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  parts: Part[];
  status: "running" | "done" | "stopped" | "error";
  error: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  createdAt: string;
}

export interface ProviderInfo {
  id: Provider;
  name: string;
  available: boolean;
  version: string | null;
  error?: string;
  defaultModel: string | null;
  models: { id: string; name: string; efforts: { id: string; name: string }[]; defaultEffort: string | null }[];
}
