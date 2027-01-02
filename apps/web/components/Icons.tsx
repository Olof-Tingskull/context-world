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

/** Toolbar and UI icons. */
const ui = (d: ReactNode) =>
  function UiIcon({ className = "" }: { className?: string }) {
    return <Svg className={className}>{d}</Svg>;
  };

export const MenuIcon = ui(<path d="M4 6h16M4 12h16M4 18h16" />);
export const CloseIcon = ui(<path d="M6 6l12 12M18 6 6 18" />);
export const FolderPlusIcon = ui(<><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.25l2 2h8.75A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" /><path d="M12 11v5M9.5 13.5h5" /></>);
export const FolderUpIcon = ui(<><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.25l2 2h8.75A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" /><path d="M12 16.5v-5.5M9.5 13.2 12 10.7l2.5 2.5" /></>);
export const FilePlusIcon = ui(<>{FILE_OUTLINE}<path d="M12 11v6M9 14h6" /></>);
export const UploadIcon = ui(<><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const DownloadIcon = ui(<><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const ShareIcon = ui(<><circle cx="18" cy="5.5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="18.5" r="2.5" /><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1" /></>);
export const TrashIcon = ui(<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></>);
export const EditIcon = ui(<><path d="M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>);
export const HistoryIcon = ui(<><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></>);
export const MoreIcon = ui(<path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth={3} />);
export const ExternalIcon = ui(<><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></>);
export const CopyIcon = ui(<><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>);
export const CheckIcon = ui(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const LockIcon = ui(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
export const ArrowLeftIcon = ui(<path d="M19 12H5M11 6l-6 6 6 6" />);
export const ArrowRightIcon = ui(<path d="M5 12h14M13 6l6 6-6 6" />);
export const AlertIcon = ui(<><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16h.01" /></>);
export const CodeIcon = ui(<path d="m8 8-4 4 4 4M16 8l4 4-4 4" />);
export const EyeIcon = ui(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>);
export const PlayIcon = ui(<path d="M7 5v14l11-7z" />);
export const TagIcon = ui(<><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z" /><path d="M7.5 7.5h.01" /></>);
export const ChatIcon = ui(<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z" />);
export const ChatPanelIcon = ui(<><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M14 4.5v15M16.5 9h1.5M16.5 12h1.5" /></>);
export const SearchIcon = ui(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>);
export const PlusIcon = ui(<path d="M12 5v14M5 12h14" />);
export const MinusIcon = ui(<path d="M5 12h14" />);
export const FitIcon = ui(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />);
export const SendIcon = ui(<path d="M12 19V5M6 11l6-6 6 6" />);
export const StopIcon = ui(<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />);
export const SparkIcon = ui(<path d="M12 3c.6 4.8 3.2 7.4 8 8-4.8.6-7.4 3.2-8 8-.6-4.8-3.2-7.4-8-8 4.8-.6 7.4-3.2 8-8z" fill="currentColor" fillOpacity={0.2} />);
export const BrainIcon = ui(<><path d="M9 4a3 3 0 0 0-3 3v.5A3 3 0 0 0 4 10.5a3 3 0 0 0 1 2.2A3 3 0 0 0 7 18a3 3 0 0 0 5 1.5V5.5A3 3 0 0 0 9 4z" /><path d="M15 4a3 3 0 0 1 3 3v.5a3 3 0 0 1 2 3 3 3 0 0 1-1 2.2A3 3 0 0 1 17 18a3 3 0 0 1-5 1.5" /></>);
export const WrenchIcon = ui(<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.5-.5-.5-2.5z" />);
export const ChevronDownIcon = ui(<path d="m6 9 6 6 6-6" />);
export const BellIcon = ui(<><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7" /><path d="M10 20a2 2 0 0 0 4 0" /></>);
export const DashboardIcon = ui(<><rect x="4" y="4" width="7" height="9" rx="1.5" /><rect x="4" y="16" width="7" height="4" rx="1.5" /><rect x="14" y="4" width="6" height="4" rx="1.5" /><rect x="14" y="11" width="6" height="9" rx="1.5" /></>);
export const PlugIcon = ui(<><path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0z" /><path d="M12 17v5" /></>);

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
