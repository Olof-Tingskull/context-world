// The only place that calls a model. Cheap model for background chores; every call is logged with tokens and cost.
import { env } from "@cw/config";
import { type Db, getDb, modelCalls, visionCache } from "@cw/db";
import { and, eq, sql } from "drizzle-orm";
import OpenAI from "openai";

let client: OpenAI | undefined;

export function aiEnabled(): boolean {
  return !!env.OPENAI_API_KEY;
}

function openai(): OpenAI {
  if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
  if (!client) client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return client;
}

/** USD per million tokens (input, output). Rough list prices; unknown models are logged with cost 0. */
const PRICES: Record<string, [number, number]> = {
  "gpt-5.4-mini": [0.25, 2.0],
  "gpt-5.4-nano": [0.05, 0.4],
  "gpt-5-mini": [0.25, 2.0],
  "gpt-5-nano": [0.05, 0.4],
  "gpt-4.1-mini": [0.4, 1.6],
  "gpt-4o-mini": [0.15, 0.6],
};

export function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  const key = Object.keys(PRICES).find((k) => model.startsWith(k));
  if (!key) return 0;
  const [i, o] = PRICES[key]!;
  return (inputTokens * i + outputTokens * o) / 1_000_000;
}

type ContentPart = { type: "input_text"; text: string } | { type: "input_image"; image_url: string; detail: "low" | "high" | "auto" };

/** One call to the cheap model. Logged in model_calls (kind, tokens, cost) whether it succeeds or fails. */
export async function cheap(kind: string, instructions: string, content: ContentPart[], opts: { ref?: string; maxOutputTokens?: number } = {}, db: Db = getDb()): Promise<string> {
  const model = env.OPENAI_MODEL_CHEAP;
  try {
    const res = await openai().responses.create({
      model,
      instructions,
      input: [{ role: "user", content }],
      max_output_tokens: opts.maxOutputTokens ?? 1500,
      store: false,
    });
    const inputTokens = res.usage?.input_tokens ?? 0;
    const outputTokens = res.usage?.output_tokens ?? 0;
    await db.insert(modelCalls).values({ kind, model, inputTokens, outputTokens, costUsd: estimateCost(model, inputTokens, outputTokens), ref: opts.ref });
    return (res.output_text ?? "").trim();
  } catch (err) {
    await db.insert(modelCalls).values({ kind, model, ref: opts.ref, error: String((err as Error)?.message ?? err).slice(0, 1000) });
    throw err;
  }
}

/** Vision results are cached by content hash: identical inputs are never processed twice. */
export async function cachedVision(contentHash: string, kind: string, compute: () => Promise<string>, db: Db = getDb()): Promise<string> {
  const hit = (await db.select().from(visionCache).where(and(eq(visionCache.contentHash, contentHash), eq(visionCache.kind, kind))))[0];
  if (hit) return hit.result;
  const result = await compute();
  await db.insert(visionCache).values({ contentHash, kind, model: env.OPENAI_MODEL_CHEAP, result }).onConflictDoNothing();
  return result;
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

export async function describeImage(bytes: Uint8Array, mime: string, ref?: string): Promise<string> {
  return cheap(
    "describe_image",
    "Describe this image so it can be found by full-text search later. Start with one sentence saying what it is. Then transcribe ALL visible text exactly (receipts: store, date, items, prices, totals, currency; documents: headings and body). Mention people, places, objects and colors briefly. Write in the language of the text in the image when there is text; otherwise English. Plain text, no markdown.",
    [{ type: "input_image", image_url: dataUrl(bytes, mime), detail: "high" }],
    { ref, maxOutputTokens: 2000 },
  );
}

export async function transcribePage(png: Uint8Array, ref?: string): Promise<string> {
  return cheap(
    "ocr_page",
    "This is one page of a scanned PDF. Transcribe all text on the page exactly, in reading order, keeping the original language. Plain text only, no commentary. If the page has no text, briefly describe what it shows in brackets.",
    [{ type: "input_image", image_url: dataUrl(png, "image/png"), detail: "high" }],
    { ref, maxOutputTokens: 3000 },
  );
}

export async function writePurpose(name: string, path: string, text: string, ref?: string): Promise<string> {
  const out = await cheap(
    "purpose",
    "You write the one-line purpose of a file in a personal file system: what the file is and what it is for, so a person or AI agent scanning a folder knows whether to open it. Max 15 words. No quotes, no trailing period. Use the language of the content.",
    [{ type: "input_text", text: `File: ${name}\nPath: ${path}\n\nContent (excerpt):\n${text.slice(0, 6000)}` }],
    { ref, maxOutputTokens: 200 },
  );
  return out.split("\n")[0]!.replace(/^["']|["'.]$/g, "").trim();
}

export interface SpendSummary {
  calls: number;
  costUsd: number;
  byKind: { kind: string; calls: number; costUsd: number; inputTokens: number; outputTokens: number }[];
}

/** Spend over the last days; with `refPrefix`, only calls made for files under that path (e.g. a user's root). */
export async function spend(sinceDays = 30, refPrefix?: string, db: Db = getDb()): Promise<SpendSummary> {
  const days = Number.isFinite(sinceDays) ? Math.max(1, Math.min(365, Math.round(sinceDays))) : 30;
  const scope = refPrefix ? sql`and ${modelCalls.ref} like ${refPrefix.replace(/[\\%_]/g, (m) => "\\" + m) + "/%"}` : sql``;
  const rows = await db
    .select({
      kind: modelCalls.kind,
      calls: sql<number>`count(*)::int`,
      costUsd: sql<number>`coalesce(sum(${modelCalls.costUsd}), 0)::float`,
      inputTokens: sql<number>`coalesce(sum(${modelCalls.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${modelCalls.outputTokens}), 0)::int`,
    })
    .from(modelCalls)
    .where(sql`${modelCalls.createdAt} > now() - (${days} || ' days')::interval ${scope}`)
    .groupBy(modelCalls.kind);
  return { calls: rows.reduce((a, r) => a + r.calls, 0), costUsd: rows.reduce((a, r) => a + r.costUsd, 0), byKind: rows };
}
