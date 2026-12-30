"use client";
import type { ListEntry, Sharing } from "@/lib/api";
import { ExternalIcon } from "./Icons";
import { Badge } from "./ui";

/** Who reaches it, in words. */
export function sharingText(s: Sharing): string {
  const who = [s.level === "public" && "anyone with the link, without logging in", s.everyone && "everyone who is logged in", s.people > 0 && `${s.people} ${s.people === 1 ? "person" : "people"}`]
    .filter(Boolean)
    .join(", and ");
  return `Open to ${who}${s.own ? "" : ` (set on ${s.from})`}.`;
}

/**
 * The word beside an entry in the tree. Your own entries that only you reach have none, and neither do those that are shared because
 * the folder around them is: there the word stands on the folder.
 */
export function sharingLabel(e: ListEntry): { text: string; title: string; color: string } | null {
  if (e.access === "none") return null;
  if (e.access !== "owner") return { text: e.access, title: `Someone else's. You can ${e.access} it.`, color: "text-stone-400" };
  if (!e.sharing?.own) return null;
  return { text: e.sharing.level, title: sharingText(e.sharing), color: e.sharing.level === "public" ? "text-amber-700" : "text-indigo-600" };
}

/** Who reaches it, for the folder's list and the page's head. */
export function AccessBadge({ access, sharing, sentence = false }: { access: ListEntry["access"]; sharing?: Sharing; sentence?: boolean }) {
  if (access !== "owner") return <Badge tone={access === "write" ? "indigo" : access === "none" ? "neutral" : "amber"}>{sentence ? `you can ${access}` : access}</Badge>;
  if (!sharing) return sentence ? <Badge>only you</Badge> : <span className="text-stone-400">only you</span>;
  return (
    <span title={sharingText(sharing)} className="inline-flex">
      <Badge tone={sharing.level === "public" ? "amber" : "indigo"}>{sharing.level}</Badge>
    </span>
  );
}

/** The small arrow that opens an app straight from a list. */
export function OpenApp({ entry }: { entry: ListEntry }) {
  if (!entry.app?.url) return null;
  return (
    <a
      href={entry.app.url}
      target="_blank"
      rel="noreferrer"
      draggable={false}
      className="-mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-violet-600 hover:bg-violet-100 hover:text-violet-800"
      aria-label={`Open the app ${entry.name}`}
      title="Open the app"
    >
      <ExternalIcon className="h-3.5 w-3.5" />
    </a>
  );
}
