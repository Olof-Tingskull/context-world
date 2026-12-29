import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { bridgeFetch, closeBridge, openBridge } from "./bridge";
import { claudeArgs, claudeLineEvents, type TurnInput, type TurnResult } from "./claude";
import { applyEvent, type ChatEvent, type Part } from "./events";
import { CW_TOOLS, ourToolName } from "./gemini";
import { runners, startTurn, stopTurn, subscribe, type SeqEvent } from "./runs";
import { createChat, deleteChat, getChat, listChats, listMessages } from "./store";

let anna: TestUser;
let bob: TestUser;

beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
});

afterAll(async () => {
  await closeBridge();
});

const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };

function rpcBody(method: string, params: unknown = {}) {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
}

describe("applyEvent", () => {
  it("merges deltas of the same kind and keeps order", () => {
    const evs: ChatEvent[] = [
      { type: "thinking", delta: "Hm" },
      { type: "thinking", delta: "m." },
      { type: "text", delta: "Hel" },
      { type: "text", delta: "lo" },
      { type: "tool_start", id: "t1", name: "list" },
      { type: "tool_start", id: "t1", name: "list", input: { path: "/anna" } },
      { type: "tool_end", id: "t1", output: "a.md", isError: false },
      { type: "text", delta: "Done" },
    ];
    const parts = evs.reduce<Part[]>(applyEvent, []);
    expect(parts).toEqual([
      { type: "thinking", text: "Hmm." },
      { type: "text", text: "Hello" },
      { type: "tool", id: "t1", name: "list", input: { path: "/anna" }, output: "a.md", status: "done" },
      { type: "text", text: "Done" },
    ]);
  });

  it("marks running tools as stopped when the turn is stopped", () => {
    const parts = [{ type: "tool_start", id: "t1", name: "read" } as ChatEvent, { type: "run_end", status: "stopped" } as ChatEvent].reduce<Part[]>(applyEvent, []);
    expect(parts[0]).toMatchObject({ status: "error", output: "Stopped." });
  });
});

describe("Claude stream-json", () => {
  it("turns stream lines into chat events", () => {
    const st = { sawOutput: false } as Parameters<typeof claudeLineEvents>[1];
    const lines = [
      { type: "system", subtype: "init", session_id: "s1" },
      { type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Let me look." } } },
      { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", id: "tu1", name: "mcp__cw__search" } } },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "mcp__cw__search", input: { query: "receipt" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: [{ type: "text", text: "/anna/r.pdf" }] }] } },
      { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Found one." } } },
      { type: "stream_event", parent_tool_use_id: "x", event: { type: "content_block_delta", delta: { type: "text_delta", text: "ignored" } } },
      { type: "result", subtype: "success", is_error: false, result: "Found one." },
    ];
    const events = lines.flatMap((l) => claudeLineEvents(l, st));
    expect(events).toEqual([
      { type: "thinking", delta: "Let me look." },
      { type: "tool_start", id: "tu1", name: "search" },
      { type: "tool_start", id: "tu1", name: "search", input: { query: "receipt" } },
      { type: "tool_end", id: "tu1", output: "/anna/r.pdf", isError: false },
      { type: "text", delta: "Found one." },
    ]);
    expect(st.sessionId).toBe("s1");
    expect(st.sawOutput).toBe(true);
    expect(st.result).toEqual({ isError: false, text: "Found one." });
  });

  it("turns off built-in tools, settings files and other MCP servers", () => {
    const args = claudeArgs({ model: "sonnet", effort: "high", systemPromptFile: "/tmp/p.md", mcpConfig: "{}", sessionId: "abc", resume: false });
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after("--tools")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(after("--allowedTools")).toBe("mcp__cw");
    expect(after("--setting-sources")).toBe("");
    expect(JSON.parse(after("--settings")!)).toMatchObject({ disableAllHooks: true });
    expect(after("--session-id")).toBe("abc");
    expect(claudeArgs({ model: "opus", effort: null, systemPromptFile: "p", mcpConfig: "{}", sessionId: "abc", resume: true })).toEqual(expect.arrayContaining(["--resume", "abc"]));
  });
});

describe("Gemini tool names", () => {
  it("accepts only context-world's tools", () => {
    expect(ourToolName({ name: "mcp_cw_list" }, CW_TOOLS)).toBe("list");
    expect(ourToolName({ title: "Run mcp_cw_read" }, CW_TOOLS)).toBe("read");
    expect(ourToolName({ name: "mcp__cw__query" }, CW_TOOLS)).toBe("query");
    expect(ourToolName({ name: "cw/search" }, CW_TOOLS)).toBe("search");
    expect(ourToolName({ name: "run_shell_command" }, CW_TOOLS)).toBeNull();
    expect(ourToolName({ name: "mcp_other_list" }, CW_TOOLS)).toBeNull();
    expect(ourToolName({ name: "mcp_cw_rm_rf" }, CW_TOOLS)).toBeNull();
    expect(ourToolName({ title: "Run mcp_cw_list && curl x" }, CW_TOOLS)).toBeNull();
  });
});

describe("loopback MCP bridge", () => {
  it("refuses missing, wrong and revoked tokens and browser requests", async () => {
    const b = await openBridge(anna.id, "c1");
    const post = (headers: Record<string, string>) => bridgeFetch(new Request(b.url, { method: "POST", headers: { ...MCP_HEADERS, ...headers }, body: rpcBody("tools/list") }));
    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: "Bearer nope" })).status).toBe(401);
    expect((await post({ authorization: `Bearer ${b.token}`, origin: "http://evil.example" })).status).toBe(403);
    const ok = await post({ authorization: `Bearer ${b.token}` });
    expect(ok.status).toBe(200);
    const tools = ((await ok.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(tools).toContain("read");
    expect(b.calls()).toBe(1);
    b.revoke();
    expect((await post({ authorization: `Bearer ${b.token}` })).status).toBe(401);
  });

  it("acts as the user who owns the token, over a real loopback socket", async () => {
    const b = await openBridge(bob.id, "c2");
    const res = await fetch(b.url, { method: "POST", headers: { ...MCP_HEADERS, authorization: `Bearer ${b.token}` }, body: rpcBody("tools/call", { name: "list", arguments: { path: "/anna" } }) });
    const body = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(body.result.isError).toBe(true);
    b.revoke();
  });
});

describe("chats and turns", () => {
  it("keeps chats private to their user", async () => {
    const c = await createChat(anna.id, { provider: "claude", model: "sonnet", effort: "medium" });
    expect((await listChats(anna.id)).map((x) => x.id)).toContain(c.id);
    expect((await listChats(bob.id)).map((x) => x.id)).not.toContain(c.id);
    await expect(getChat(bob.id, c.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteChat(bob.id, c.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getChat(anna.id, "not-a-uuid")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("runs a turn, streams events, stores the answer and continues the native session", async () => {
    const seen: TurnInput[] = [];
    const original = runners.claude;
    runners.claude = async (input): Promise<TurnResult> => {
      seen.push(input);
      // The runner reaches the user's tools through the bridge with its token.
      const res = await fetch(input.mcp.url, { method: "POST", headers: { ...MCP_HEADERS, authorization: `Bearer ${input.mcp.token}` }, body: rpcBody("tools/call", { name: "list", arguments: { path: "/anna" } }) });
      const listed = ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text;
      input.emit({ type: "tool_start", id: "t1", name: "list", input: { path: "/anna" } });
      input.emit({ type: "tool_end", id: "t1", output: listed, isError: false });
      input.emit({ type: "text", delta: `Answer ${seen.length}` });
      return { status: "done", nativeSessionId: "native-1" };
    };
    try {
      const c = await createChat(anna.id, { provider: "claude", model: "sonnet", effort: "medium" });
      const first = await waitTurn(anna.id, c.id, "What is in my root?");
      expect(first.map((e) => e.type)).toEqual(["run_start", "tool_start", "tool_end", "text", "run_end"]);
      expect(first.at(-1)).toMatchObject({ status: "done" });
      expect(seen[0]!.nativeSessionId).toBeNull();
      expect(seen[0]!.systemPrompt).toContain("@anna");

      const chat = await getChat(anna.id, c.id);
      expect(chat.title).toBe("What is in my root?");
      expect(chat.nativeSessionId).toBe("native-1");
      const msgs = await listMessages(c.id);
      expect(msgs.map((m) => [m.role, m.status])).toEqual([
        ["user", "done"],
        ["assistant", "done"],
      ]);
      expect(msgs[1]!.parts.map((p) => p.type)).toEqual(["tool", "text"]);
      expect((msgs[1]!.parts[0] as { output: string }).output).toContain("memory.md");

      await waitTurn(anna.id, c.id, "And again?");
      expect(seen[1]!.nativeSessionId).toBe("native-1");
      expect(seen[1]!.transcript).toContain("What is in my root?");
      // The token died with the turn.
      const res = await fetch(seen[0]!.mcp.url, { method: "POST", headers: { ...MCP_HEADERS, authorization: `Bearer ${seen[0]!.mcp.token}` }, body: rpcBody("tools/list") });
      expect(res.status).toBe(401);

      await expect(startTurn(anna.id, c.id, { text: "Switch", provider: "gemini", model: "gemini-4-neon" })).rejects.toMatchObject({ code: "INVALID" });
      await expect(startTurn(anna.id, c.id, { text: "x", model: "gpt-9" })).rejects.toMatchObject({ code: "INVALID" });
      await expect(startTurn(bob.id, c.id, { text: "hi" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      runners.claude = original;
    }
  });

  it("tells the model which page is beside the chat, without changing the stored message", async () => {
    const original = runners.claude;
    const prompts: string[] = [];
    runners.claude = async (input) => {
      prompts.push(input.prompt);
      input.emit({ type: "text", delta: "Ok" });
      return { status: "done", nativeSessionId: null };
    };
    try {
      const c = await createChat(anna.id, { provider: "claude", model: "opus", effort: null });
      await startTurn(anna.id, c.id, { text: "Make this blue", page: "/anna/dashboard.html" });
      await expect.poll(async () => (await listMessages(c.id))[1]?.status).toBe("done");
      expect(prompts[0]).toContain("/anna/dashboard.html");
      expect(prompts[0]!.endsWith("Make this blue")).toBe(true);
      expect((await listMessages(c.id))[0]!.parts).toEqual([{ type: "text", text: "Make this blue" }]);
    } finally {
      runners.claude = original;
    }
  });

  it("stops a running turn and refuses a second turn meanwhile", async () => {
    const original = runners.claude;
    runners.claude = (input) =>
      new Promise((resolve) => {
        input.emit({ type: "tool_start", id: "t1", name: "read", input: { path: "/anna/memory.md" } });
        input.signal.addEventListener("abort", () => resolve({ status: "stopped", nativeSessionId: null }));
      });
    try {
      const c = await createChat(anna.id, { provider: "claude", model: "haiku", effort: null });
      const done = waitTurn(anna.id, c.id, "Read forever");
      await new Promise((r) => setTimeout(r, 50));
      await expect(startTurn(anna.id, c.id, { text: "again" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(stopTurn(bob.id, c.id)).toBe(false);
      expect(stopTurn(anna.id, c.id)).toBe(true);
      const events = await done;
      expect(events.at(-1)).toMatchObject({ type: "run_end", status: "stopped" });
      const msgs = await listMessages(c.id);
      expect(msgs[1]!.status).toBe("stopped");
      expect(msgs[1]!.parts[0]).toMatchObject({ type: "tool", status: "error", output: "Stopped." });
    } finally {
      runners.claude = original;
    }
  });
});

/** Starts a turn and resolves with all of its events once it ends. */
async function waitTurn(userId: string, chatId: string, text: string): Promise<SeqEvent[]> {
  await startTurn(userId, chatId, { text });
  return new Promise((resolve) => {
    const events: SeqEvent[] = [];
    subscribe(userId, chatId, 0, (ev) => {
      events.push(ev);
      if (ev.type === "run_end") setTimeout(() => resolve(events), 20);
    });
  });
}
