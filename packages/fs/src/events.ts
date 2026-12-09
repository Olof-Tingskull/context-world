import type { Via } from "@cw/db";

export interface ChangeEvent {
  type: "write" | "mkdir" | "move" | "remove" | "restore";
  nodeId: string;
  path: string;
  /** For moves: the path before the move. */
  oldPath?: string;
  via: Via;
}

type Listener = (events: ChangeEvent[]) => void | Promise<void>;
const listeners = new Set<Listener>();

/** Subscribe to committed changes (used to queue controller reconciles). Returns an unsubscribe function. */
export function onChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function emitChanges(events: ChangeEvent[]): Promise<void> {
  if (events.length === 0) return;
  for (const l of listeners) {
    try {
      await l(events);
    } catch (err) {
      console.error("[fs] change listener failed", err);
    }
  }
}
