"use client";
// Presentational pieces of the chat: messages, thinking, tool cards, the composer and the model picker.
import Link from "next/link";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Message, Part, Provider, ProviderInfo } from "@/lib/chat";
import { mathText, REHYPE, REMARK } from "@/lib/markdown";
import { chatUrl, internalHref, linkCodePaths, wrapSpacedPaths } from "@/lib/chat-links";
import { BrainIcon, CheckIcon, ChevronIcon, CloseIcon, SendIcon, SparkIcon, StopIcon, UploadIcon, WrenchIcon } from "./Icons";
import { UPLOAD_ACCEPT } from "@/lib/api";
import { Alert, CopyButton, Spinner } from "./ui";

export const PROVIDER_STYLE: Record<Provider, { dot: string; text: string; ring: string }> = {
  claude: { dot: "bg-orange-500", text: "text-orange-600", ring: "ring-orange-200" },
  gemini: { dot: "bg-sky-500", text: "text-sky-600", ring: "ring-sky-200" },
};

export function ProviderMark({ provider, className = "" }: { provider: string | null; className?: string }) {
  const s = PROVIDER_STYLE[(provider as Provider) ?? "claude"] ?? PROVIDER_STYLE.claude;
  return (
    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white ring-1 ${s.ring} ${s.text} ${className}`} aria-hidden="true">
      <SparkIcon className="h-4 w-4" />
    </span>
  );
}

// ---------- Parts ----------

/** Tree paths open in the file browser; everything else in a new tab. */
function ChatLink({ href = "", children }: { href?: string; children?: ReactNode }) {
  const internal = internalHref(href);
  if (internal) return <Link href={internal}>{children}</Link>;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** Drawn again only when its text changes: while an answer comes in, the rest of a long chat stays as it is. */
const Markdown = memo(function Markdown({ text, handle }: { text: string; handle: string }) {
  return (
    <div className="prose-cw chat-md min-w-0 break-words">
      <ReactMarkdown remarkPlugins={[...REMARK, [linkCodePaths, { handle }]]} rehypePlugins={REHYPE} urlTransform={chatUrl} components={{ a: ({ href, children }) => <ChatLink href={href}>{children}</ChatLink> }}>
        {mathText(wrapSpacedPaths(text))}
      </ReactMarkdown>
    </div>
  );
});

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? live;
  return (
    <div className="my-2">
      <button className="inline-flex items-center gap-1.5 rounded-md py-1 pr-2 text-[13px] text-stone-500 hover:text-stone-800" onClick={() => setOpen(!shown)} aria-expanded={shown}>
        {live ? <Spinner className="h-3.5 w-3.5" /> : <BrainIcon className="h-3.5 w-3.5" />}
        {live ? "Thinking…" : "Thought"}
        <ChevronIcon open={shown} className="h-3 w-3" />
      </button>
      {shown && <div className="mt-1 max-h-80 overflow-auto border-l-2 border-stone-200 pl-3 text-[13px] leading-6 whitespace-pre-wrap text-stone-500">{text}</div>}
    </div>
  );
}

/** A one-line hint of a tool call's arguments: the path, query or pattern. */
function argSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  for (const k of ["path", "from", "query", "pattern", "target"]) if (typeof o[k] === "string") return String(o[k]);
  const first = Object.values(o).find((v) => typeof v === "string");
  return typeof first === "string" ? first.slice(0, 80) : "";
}

function ToolCard({ part }: { part: Extract<Part, { type: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const summary = argSummary(part.input);
  const icon =
    part.status === "running" ? (
      <Spinner className="h-3.5 w-3.5 text-indigo-500" />
    ) : part.status === "done" ? (
      <CheckIcon className="h-3.5 w-3.5 text-emerald-600" />
    ) : (
      <CloseIcon className="h-3.5 w-3.5 text-red-600" />
    );
  const input = JSON.stringify(part.input ?? {}, null, 2);
  return (
    <div className={`my-2 overflow-hidden rounded-lg border bg-white ${part.status === "error" ? "border-red-200" : "border-stone-200"}`}>
      <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-stone-50" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-stone-100 text-stone-500">
          <WrenchIcon className="h-3 w-3" />
        </span>
        <span className="font-mono font-medium text-stone-800">{part.name}</span>
        {summary && <span className="min-w-0 truncate font-mono text-stone-500">{summary}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-stone-400">
          {part.status === "running" ? "running" : part.status === "error" ? <span className="text-red-600">failed</span> : "done"}
          {icon}
          <ChevronIcon open={open} className="h-3 w-3" />
        </span>
      </button>
      {open && (
        <div className="border-t border-stone-100 bg-stone-50/60 px-3 py-2 text-xs">
          <div className="label mb-1">Input</div>
          <pre className="max-h-48 overflow-auto rounded bg-white p-2 font-mono leading-5 whitespace-pre-wrap text-stone-700 ring-1 ring-stone-200">{input}</pre>
          {part.output !== undefined && (
            <>
              <div className="label mt-2 mb-1">Result</div>
              <pre className={`max-h-72 overflow-auto rounded bg-white p-2 font-mono leading-5 whitespace-pre-wrap ring-1 ${part.status === "error" ? "text-red-700 ring-red-200" : "text-stone-700 ring-stone-200"}`}>
                {part.output || "(empty)"}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Messages ----------

function UserMessage({ m }: { m: Message }) {
  const text = m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-stone-900 px-4 py-2.5 text-[15px] leading-6 whitespace-pre-wrap text-white shadow-xs">{text}</div>
    </div>
  );
}

function AssistantMessage({ m, handle, modelName }: { m: Message; handle: string; modelName: (provider: string | null, model: string | null) => string }) {
  const running = m.status === "running";
  const last = m.parts[m.parts.length - 1];
  const text = m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n\n");
  return (
    <div className="group flex gap-3">
      <ProviderMark provider={m.provider} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-2 text-xs text-stone-400">
          <span className="font-medium text-stone-600">{modelName(m.provider, m.model)}</span>
          {m.effort && <span>· {m.effort}</span>}
        </div>
        {m.parts.map((p, i) =>
          p.type === "text" ? (
            <Markdown key={i} text={p.text} handle={handle} />
          ) : p.type === "thinking" ? (
            <Thinking key={i} text={p.text} live={running && i === m.parts.length - 1} />
          ) : (
            <ToolCard key={p.id} part={p} />
          ),
        )}
        {running && (!last || last.type !== "thinking") && (
          <div className="mt-1 flex items-center gap-2 text-[13px] text-stone-400">
            <span className="flex gap-1" aria-hidden="true">
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-stone-400 [animation-delay:-0.3s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-stone-400 [animation-delay:-0.15s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-stone-400" />
            </span>
            {!last ? (m.provider === "gemini" ? "Starting Gemini…" : "Starting…") : last.type === "tool" && last.status === "running" ? `Running ${last.name}…` : ""}
          </div>
        )}
        {m.status === "stopped" && <div className="mt-2 text-xs font-medium text-stone-400">Stopped</div>}
        {m.status === "error" && <Alert className="mt-2">{m.error || "Something went wrong."}</Alert>}
        {!running && text && (
          <div className="mt-1 opacity-0 transition-opacity group-hover:opacity-100">
            <CopyButton text={text} label="" className="btn-icon h-7 w-7" />
          </div>
        )}
      </div>
    </div>
  );
}

export function MessageList({ messages, handle, modelName }: { messages: Message[]; handle: string; modelName: (provider: string | null, model: string | null) => string }) {
  return (
    <div className="flex flex-col gap-6">
      {messages.map((m) => (m.role === "user" ? <UserMessage key={m.id} m={m} /> : <AssistantMessage key={m.id} m={m} handle={handle} modelName={modelName} />))}
    </div>
  );
}

// ---------- Picker and composer ----------

export interface Selection {
  provider: Provider;
  model: string;
  effort: string | null;
}

function Select({ value, onChange, children, label, disabled }: { value: string; onChange: (v: string) => void; children: ReactNode; label: string; disabled?: boolean }) {
  return (
    <select
      className="h-7 max-w-40 cursor-pointer truncate rounded-md border-0 bg-transparent pr-6 pl-2 text-[13px] font-medium text-stone-600 hover:bg-stone-100 focus:ring-2 focus:ring-indigo-100 disabled:cursor-default disabled:opacity-60"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      title={label}
      disabled={disabled}
    >
      {children}
    </select>
  );
}

export function ModelPicker({ catalog, sel, onChange, providerLocked }: { catalog: ProviderInfo[] | null; sel: Selection; onChange: (s: Selection) => void; providerLocked: boolean }) {
  const prov = catalog?.find((p) => p.id === sel.provider);
  const model = prov?.models.find((m) => m.id === sel.model);
  const pick = (provider: Provider) => {
    const p = catalog?.find((x) => x.id === provider);
    const m = p?.models.find((x) => x.id === p.defaultModel) ?? p?.models[0];
    onChange({ provider, model: m?.id ?? "", effort: m?.defaultEffort ?? m?.efforts[0]?.id ?? null });
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <div className="inline-flex rounded-md bg-stone-100 p-0.5" role="group" aria-label="Provider">
        {(["claude", "gemini"] as const).map((id) => {
          const p = catalog?.find((x) => x.id === id);
          const active = sel.provider === id;
          const disabled = (providerLocked && !active) || (p !== undefined && !p.available);
          return (
            <button
              key={id}
              type="button"
              className={`inline-flex h-6 items-center gap-1.5 rounded px-2 text-xs font-medium ${active ? "bg-white text-stone-900 shadow-xs" : "text-stone-500 hover:text-stone-900"} disabled:cursor-not-allowed disabled:opacity-40`}
              onClick={() => pick(id)}
              disabled={disabled}
              title={providerLocked && !active ? "A chat keeps its provider. Start a new chat to switch." : p?.error ?? (p?.version ? `${p.name} · ${p.version}` : undefined)}
              aria-pressed={active}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${PROVIDER_STYLE[id].dot}`} />
              {id === "claude" ? "Claude" : "Gemini"}
            </button>
          );
        })}
      </div>
      {!catalog || (!prov?.models.length && prov?.available !== false) ? (
        <span className="flex items-center gap-1.5 px-2 text-xs text-stone-400">
          <Spinner className="h-3 w-3" /> Loading models…
        </span>
      ) : prov && !prov.available ? (
        <span className="px-2 text-xs text-red-600" title={prov.error}>
          Not available
        </span>
      ) : (
        <>
          <Select
            label="Model"
            value={sel.model}
            onChange={(id) => {
              const m = prov!.models.find((x) => x.id === id);
              const effort = m?.efforts.some((e) => e.id === sel.effort) ? sel.effort : (m?.defaultEffort ?? m?.efforts[0]?.id ?? null);
              onChange({ ...sel, model: id, effort });
            }}
          >
            {prov!.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
          {model && model.efforts.length > 0 && (
            <Select label="Effort" value={sel.effort ?? ""} onChange={(e) => onChange({ ...sel, effort: e })}>
              {model.efforts.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} effort
                </option>
              ))}
            </Select>
          )}
        </>
      )}
    </div>
  );
}

interface ComposerProps {
  running: boolean;
  disabled?: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  picker: ReactNode;
  autoFocus?: boolean;
  /** Tree paths of uploaded files that go with the next message. */
  files: string[];
  uploading: boolean;
  onFiles: (files: File[]) => void;
  onRemoveFile: (path: string) => void;
}

export function Composer({ running, disabled, onSend, onStop, picker, autoFocus, files, uploading, onFiles, onRemoveFile }: ComposerProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);
  const send = () => {
    const t = text.trim();
    if ((!t && !files.length) || running || disabled || uploading) return;
    onSend(t);
    setText("");
  };
  return (
    <div className="rounded-2xl border border-stone-200 bg-white shadow-sm transition-shadow focus-within:border-stone-300 focus-within:shadow-md">
      {(files.length > 0 || uploading) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3">
          {files.map((path) => {
            const name = path.split("/").pop();
            return (
              <span key={path} className="inline-flex max-w-full items-center gap-1 rounded-md bg-stone-100 py-1 pr-1 pl-2 text-xs text-stone-700" title={path}>
                <span className="truncate">{name}</span>
                <button type="button" className="shrink-0 rounded p-0.5 text-stone-400 hover:text-stone-900" onClick={() => onRemoveFile(path)} aria-label={`Do not attach ${name}`} title="Do not attach (the file stays in your uploads folder)">
                  <CloseIcon className="h-3 w-3" />
                </button>
              </span>
            );
          })}
          {uploading && (
            <span className="inline-flex items-center gap-1.5 text-xs text-stone-500">
              <Spinner className="h-3 w-3" /> Uploading…
            </span>
          )}
        </div>
      )}
      <textarea
        ref={ref}
        className="block max-h-60 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-6 outline-none placeholder:text-stone-400"
        rows={1}
        placeholder="Ask anything, or ask about your files…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        onPaste={(e) => {
          const { files: pasted, types } = e.clipboardData;
          // Office programs put a picture of copied text beside the text: then the text is what was meant.
          if (!pasted.length || (types.includes("text/plain") && types.includes("text/html"))) return;
          e.preventDefault();
          onFiles(Array.from(pasted));
        }}
        autoFocus={autoFocus}
        aria-label="Message"
      />
      <div className="flex items-center gap-2 px-2 pb-2">
        <button type="button" className="btn-icon shrink-0" onClick={() => fileInput.current?.click()} aria-label="Attach files" title="Attach PDFs, images or text files (or drop or paste them)">
          <UploadIcon />
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          accept={UPLOAD_ACCEPT}
          onChange={(e) => {
            onFiles(Array.from(e.target.files ?? []));
            e.target.value = ""; // so that the same file can be picked again
          }}
        />
        <div className="min-w-0 flex-1">{picker}</div>
        {running ? (
          <button className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-stone-900 text-white hover:bg-stone-700" onClick={onStop} aria-label="Stop" title="Stop">
            <StopIcon className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-stone-900 text-white hover:bg-stone-700 disabled:bg-stone-200 disabled:text-stone-400"
            onClick={send}
            disabled={(!text.trim() && !files.length) || disabled || uploading}
            aria-label="Send"
            title="Send (Enter)"
          >
            <SendIcon className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
