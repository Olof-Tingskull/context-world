import type { ReactNode } from "react";

/** Small line icons (24px grid, drawn with currentColor) used in the tree and folder listings. */
function Svg({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`h-4 w-4 shrink-0 ${className}`}>
      {children}
    </svg>
  );
}

const FILE_OUTLINE = (
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </>
);

export function ChevronIcon({ open, className = "" }: { open: boolean; className?: string }) {
  return (
    <Svg className={`h-3.5 w-3.5 transition-transform duration-150 ${open ? "rotate-90" : ""} ${className}`}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  );
}

export function FolderIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.25l2 2h8.75A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="currentColor" fillOpacity={0.15} />
    </Svg>
  );
}

export function AppIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      <rect x="3" y="4" width="18" height="16" rx="3" fill="currentColor" fillOpacity={0.12} />
      <path d="M3 9h18" />
      <path d="M6.5 6.5h.01M9 6.5h.01" />
    </Svg>
  );
}

export function TextFileIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      {FILE_OUTLINE}
      <path d="M9 13h6M9 17h4" />
    </Svg>
  );
}

export function CodeFileIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      {FILE_OUTLINE}
      <path d="m10 12.5-2 2 2 2M14 12.5l2 2-2 2" />
    </Svg>
  );
}

export function PageIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.6 3.75 5.6 3.75 9s-1.25 6.4-3.75 9M12 3C9.5 5.6 8.25 8.6 8.25 12s1.25 6.4 3.75 9" />
    </Svg>
  );
}

export function ImageIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="1.5" />
      <path d="m21 16-4.5-4.5L7 21" />
    </Svg>
  );
}

export function DatabaseIcon({ className = "" }: { className?: string }) {
  return (
    <Svg className={className}>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v12c0 1.66 3.13 3 7 3s7-1.34 7-3V6M5 12c0 1.66 3.13 3 7 3s7-1.34 7-3" />
    </Svg>
  );
}

const CODE_EXT = /\.(ts|tsx|js|mjs|cjs|jsx|json|css|scss|py|sh|sql|yaml|yml|toml|xml|svg)$/i;

export interface IconEntry {
  name: string;
  kind: "folder" | "file";
  fileKind?: string | null;
  app?: { status?: string } | null;
}

/** The icon for a tree entry: folders, apps (with a red dot when the build failed), pages, and file kinds. */
export function EntryIcon({ entry }: { entry: IconEntry }) {
  if (entry.kind === "folder") {
    if (!entry.app) return <FolderIcon className="text-sky-600" />;
    return (
      <span className="relative inline-flex shrink-0" title={entry.app.status === "error" ? "App build failed" : "App"}>
        <AppIcon className="text-violet-600" />
        {entry.app.status === "error" && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-red-500 ring-1 ring-white" />}
      </span>
    );
  }
  if (entry.fileKind === "pdf") return <TextFileIcon className="text-red-600" />;
  if (entry.fileKind === "image") return <ImageIcon className="text-teal-600" />;
  if (entry.fileKind === "sqlite") return <DatabaseIcon className="text-amber-600" />;
  if (/\.html?$/i.test(entry.name)) return <PageIcon className="text-emerald-600" />;
  if (CODE_EXT.test(entry.name)) return <CodeFileIcon className="text-stone-500" />;
  return <TextFileIcon className="text-stone-500" />;
}
