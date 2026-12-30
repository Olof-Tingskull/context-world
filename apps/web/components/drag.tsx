"use client";
// Dragging in the files: entries onto folders, and files or folders from the computer onto either.
import type { DragEvent } from "react";
import type { ListEntry } from "@/lib/api";
import { moveInto, useFiles } from "@/lib/files";
import { canMove, isUnder, parentOf, same } from "@/lib/paths";
import { fromDrop } from "@/lib/upload";

/** What is dragged: its data cannot be read until it is dropped. */
let dragged: string | null = null;

export const isDragging = (path: string) => dragged !== null && same(dragged, path);

export function useDragSource() {
  const { setTarget } = useFiles();
  return (entry: ListEntry) =>
    canMove(entry)
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.stopPropagation();
            dragged = entry.path;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", entry.path);
          },
          onDragEnd: () => {
            dragged = null;
            setTarget(null);
          },
        }
      : {};
}

/**
 * Makes an element take what is dropped on it into `folder`. The innermost target decides, also when it says no: otherwise a folder
 * held over itself would land in the folder above. `area` tells apart two targets for the same folder.
 */
export function useDropTarget() {
  const files = useFiles();
  return (area: string, folder: string, writable: boolean) => {
    const id = `${area}:${folder.toLowerCase()}`;
    const accepts = (e: DragEvent): "move" | "copy" | null => {
      if (!writable) return null;
      if (dragged !== null) return isUnder(folder, dragged) || same(parentOf(dragged), folder) ? null : "move";
      return e.dataTransfer.types.includes("Files") ? "copy" : null;
    };
    return {
      over: files.target === id,
      moving: dragged !== null,
      props: {
        onDragOver: (e: DragEvent) => {
          if (dragged === null && !e.dataTransfer.types.includes("Files")) return;
          e.stopPropagation();
          e.preventDefault();
          const effect = accepts(e);
          e.dataTransfer.dropEffect = effect ?? "none";
          files.setTarget(effect && id);
        },
        onDragLeave: (e: DragEvent) => {
          if (files.target === id && !e.currentTarget.contains(e.relatedTarget as Node | null)) files.setTarget(null);
        },
        onDrop: (e: DragEvent) => {
          if (dragged === null && !e.dataTransfer.types.includes("Files")) return;
          e.stopPropagation();
          e.preventDefault();
          files.setTarget(null);
          const effect = accepts(e);
          const path = dragged;
          dragged = null;
          if (effect === "move") void moveInto(files, path!, folder);
          else if (effect === "copy") void files.upload(folder, fromDrop(e.dataTransfer));
        },
      },
    };
  };
}
