// One-off readings with Claude for the worker (files sent to apps): POST /model on the internal port. Runs the installed
// Claude Code CLI on the server's sign-in with no tools at all, so what is written in a document cannot make it do anything.
import { type ClaudeAnswer, type ClaudeRequest, ReadError, verifyModelToken } from "@cw/ai";
import { CLAUDE_MODELS } from "./claude";
import { chatWorkDir, claudeBinary, launch, onLines, terminate } from "./cli";

const TIMEOUT_MS = 3 * 60_000;
const MAX_WAITING = 20;

export function readArgs(req: ClaudeRequest): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    req.model,
    "--system-prompt",
    req.system,
    "--json-schema",
    JSON.stringify(req.schema),
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--settings",
    JSON.stringify({ disableAllHooks: true }),
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-prompts",
    "none",
  ];
}

interface ResultLine {
  type: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
}

async function read(req: ClaudeRequest): Promise<ClaudeAnswer> {
  const bin = claudeBinary();
  if (!bin) throw new ReadError("Claude Code (`claude`) is not installed on the server.", true);
  const child = launch(bin, readArgs(req), chatWorkDir("read"), { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" });
  let result: ResultLine | undefined;
  let stderr = "";
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (d: string) => (stderr = (stderr + d).slice(-2000)));
  onLines(child.stdout!, (line) => {
    try {
      const m = JSON.parse(line) as ResultLine;
      if (m.type === "result") result = m;
    } catch {
      /* not ours */
    }
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    terminate(child);
  }, TIMEOUT_MS);
  child.stdin!.on("error", () => {}); // It may exit before reading everything; the exit says why.
  child.stdin!.end(`${JSON.stringify({ type: "user", message: { role: "user", content: req.content } })}\n`);
  const code = await new Promise<number | null>((resolve) => {
    child.on("close", (c) => resolve(c));
    child.on("error", () => resolve(-1));
  });
  clearTimeout(timer);
  if (timedOut) throw new ReadError("Claude took too long to read the document.");
  if (!result || result.is_error || result.structured_output === undefined) {
    const why = (result?.result || stderr.trim() || `claude exited with code ${code}`).slice(0, 500);
    throw new ReadError(`Claude could not read the document: ${why}`, /log ?in|limit|credential|authenticat/i.test(why));
  }
  const u = result.usage ?? {};
  return { data: result.structured_output, inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 };
}

/** One reading at a time: they are background work and must not crowd out the chat. */
let last: Promise<unknown> = Promise.resolve();
let waiting = 0;

function inLine<T>(work: () => Promise<T>): Promise<T> {
  if (waiting >= MAX_WAITING) throw new ReadError("Too many documents are waiting to be read.");
  waiting++;
  const run = last.then(work).finally(() => waiting--);
  last = run.catch(() => {});
  return run;
}

export async function handleReadRequest(req: Request): Promise<Response> {
  const fail = (status: number, message: string, final = false) => Response.json({ error: { message, final } }, { status });
  if (req.method !== "POST") return fail(405, "POST only.", true);
  if (!verifyModelToken(req.headers.get("authorization")?.replace(/^Bearer\s+/i, ""))) return fail(401, "Missing or expired token.", true);
  const body = (await req.json().catch(() => null)) as ClaudeRequest | null;
  if (!body?.system || !body.schema || !Array.isArray(body.content)) return fail(400, "Invalid request.", true);
  if (!CLAUDE_MODELS.some((m) => m.id === body.model)) return fail(400, `Unknown model "${body.model}". Use ${CLAUDE_MODELS.map((m) => m.id).join(", ")}.`, true);
  try {
    return Response.json(await inLine(() => read(body)));
  } catch (err) {
    if (err instanceof ReadError) return fail(502, err.message, err.final);
    console.error("[read] unexpected error", err);
    return fail(500, "Unexpected error while reading the document.");
  }
}
