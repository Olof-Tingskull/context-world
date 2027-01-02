"use client";
// The PDF reader: pdf.js draws the pages (only those near the view), and the controls are our own. Its worker, fonts and character
// maps are served from public/pdfjs, where next.config.ts copies them.
import "pdfjs-dist/web/pdf_viewer.css";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EventBus, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { ChevronDownIcon, CloseIcon, FitIcon, MinusIcon, PlusIcon, SearchIcon } from "./Icons";
import { Alert, Loading } from "./ui";

interface Reader {
  viewer: PDFViewer;
  bus: EventBus;
}

const BUTTON = "flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-300 transition-colors hover:bg-white/15 hover:text-white disabled:pointer-events-none disabled:opacity-35";
const LINE = <span className="mx-1 h-4 w-px shrink-0 bg-white/20" />;

export function PdfView({ url, name }: { url: string; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const reader = useRef<Reader | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ current: number; total: number } | null>(null);

  useEffect(() => {
    const container = box.current!;
    let gone = false;
    let close = () => {};
    setError(null);
    setPages(0);
    (async () => {
      const pdfjs = await import("pdfjs-dist");
      // The viewer looks for the library there.
      (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
      const { EventBus, PDFFindController, PDFLinkService, PDFViewer } = await import("pdfjs-dist/web/pdf_viewer.mjs");
      if (gone) return;
      const files = `/pdfjs/${pdfjs.version}/`;
      pdfjs.GlobalWorkerOptions.workerSrc = `${files}pdf.worker.min.mjs`;
      // Without WebAssembly, which the page's security policy does not allow.
      const task = pdfjs.getDocument({ url, cMapUrl: `${files}cmaps/`, cMapPacked: true, standardFontDataUrl: `${files}standard_fonts/`, wasmUrl: `${files}wasm/`, iccUrl: `${files}iccs/`, useWasm: false });
      const stop = new AbortController();
      const bus = new EventBus();
      const linkService = new PDFLinkService({ eventBus: bus, externalLinkTarget: 2 });
      const findController = new PDFFindController({ eventBus: bus, linkService });
      const viewer = new PDFViewer({ container, eventBus: bus, linkService, findController, removePageBorders: true, abortSignal: stop.signal } as ConstructorParameters<typeof PDFViewer>[0]);
      linkService.setViewer(viewer);
      const resized = new ResizeObserver(() => {
        // "auto" and "page-width" follow the size of the panel.
        const fit = viewer.currentScaleValue;
        if (viewer.pagesCount && Number.isNaN(Number(fit))) viewer.currentScaleValue = fit;
      });
      close = () => {
        resized.disconnect();
        stop.abort();
        viewer.setDocument(null as never);
        void task.destroy();
        reader.current = null;
      };
      bus.on("pagesinit", () => {
        viewer.currentScaleValue = "auto";
        container.scrollTop = 0;
        setPages(viewer.pagesCount);
        setPage(1);
        reader.current = { viewer, bus };
        resized.observe(container);
      });
      bus.on("pagechanging", (e: { pageNumber: number }) => setPage(e.pageNumber));
      bus.on("scalechanging", (e: { scale: number }) => setZoom(Math.round(e.scale * 100)));
      const count = (e: { matchesCount: { current: number; total: number } }) => setHits(e.matchesCount);
      bus.on("updatefindmatchescount", count);
      bus.on("updatefindcontrolstate", count);
      const doc = await task.promise;
      if (gone) return;
      viewer.setDocument(doc);
      linkService.setDocument(doc, null);
    })().catch((err: Error) => !gone && setError(err.message));
    return () => {
      gone = true;
      close();
    };
  }, [url]);

  const scaleBy = useCallback((steps: number) => reader.current?.viewer.updateScale({ steps }), []);

  // Pinching on a trackpad arrives as a wheel with Ctrl held.
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      reader.current?.viewer.updateScale({ scaleFactor: Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) / 100), origin: [e.clientX, e.clientY] });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const find = useCallback((text: string, again = false, back = false) => {
    if (!text) setHits(null);
    reader.current?.bus.dispatch("find", { source: null, type: again ? "again" : "", query: text, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: back, matchDiacritics: false });
  }, []);
  const stopFinding = useCallback(() => {
    setFinding(false);
    setQuery("");
    setHits(null);
    reader.current?.bus.dispatch("findbarclose", { source: null });
    box.current?.focus();
  }, []);

  // The browser's own search would only find what is drawn just now.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f" || e.shiftKey || box.current?.closest("[inert]")) return;
      e.preventDefault();
      setFinding(true);
      searchInput.current?.select();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const go = (n: number) => {
    const at = reader.current?.viewer;
    if (at && n >= 1 && n <= at.pagesCount) at.currentPageNumber = n;
  };

  if (error)
    return (
      <div className="p-4">
        <Alert>
          The PDF could not be shown: {error}{" "}
          <a href={url} target="_blank" rel="noreferrer" className="font-medium underline">
            Open it in the browser&apos;s own reader
          </a>
        </Alert>
      </div>
    );
  return (
    <div className="pdf-view relative min-h-0 flex-1 bg-stone-200/70" aria-label={name}>
      <div ref={box} className="absolute inset-0 overflow-auto outline-none" tabIndex={0}>
        <div className="pdfViewer" />
      </div>
      {!pages && <Loading className="appear-late absolute inset-0" />}
      {pages > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-3">
          <div className="pointer-events-auto flex max-w-full items-center rounded-full bg-stone-900/90 p-1 text-[13px] text-white shadow-lg ring-1 ring-white/10 backdrop-blur" role="toolbar" aria-label="PDF">
            {finding ? (
              <>
                <SearchIcon className="ml-2.5 h-4 w-4 shrink-0 text-stone-400" />
                <input
                  ref={searchInput}
                  className="h-8 w-36 min-w-0 bg-transparent px-2 outline-none placeholder:text-stone-400 sm:w-52"
                  placeholder="Find in the PDF"
                  aria-label="Find in the PDF"
                  value={query}
                  autoFocus
                  onChange={(e) => {
                    setQuery(e.target.value);
                    find(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") stopFinding();
                    if (e.key === "Enter") find(query, true, e.shiftKey);
                  }}
                />
                {query && hits && <span className="shrink-0 px-1 text-xs whitespace-nowrap text-stone-400 tabular-nums">{hits.total ? `${hits.current} of ${hits.total}` : "None"}</span>}
                <button className={BUTTON} onClick={() => find(query, true, true)} disabled={!hits?.total} aria-label="Previous match" title="Previous match (Shift+Enter)">
                  <ChevronDownIcon className="h-4 w-4 rotate-180" />
                </button>
                <button className={BUTTON} onClick={() => find(query, true)} disabled={!hits?.total} aria-label="Next match" title="Next match (Enter)">
                  <ChevronDownIcon className="h-4 w-4" />
                </button>
                <button className={BUTTON} onClick={stopFinding} aria-label="Close search" title="Close (Esc)">
                  <CloseIcon className="h-4 w-4" />
                </button>
              </>
            ) : (
              <>
                <button className={BUTTON} onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Previous page" title="Previous page">
                  <ChevronDownIcon className="h-4 w-4 rotate-90" />
                </button>
                <label className="flex items-center gap-1 whitespace-nowrap tabular-nums">
                  <input
                    className="h-6 w-8 rounded bg-white/10 text-center outline-none focus:bg-white/20"
                    inputMode="numeric"
                    aria-label="Page"
                    value={typed ?? page}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => setTyped(e.target.value)}
                    onBlur={() => {
                      if (typed) go(Number(typed));
                      setTyped(null);
                    }}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                  <span className="text-stone-400">/ {pages}</span>
                </label>
                <button className={BUTTON} onClick={() => go(page + 1)} disabled={page >= pages} aria-label="Next page" title="Next page">
                  <ChevronDownIcon className="h-4 w-4 -rotate-90" />
                </button>
                {LINE}
                <button className={BUTTON} onClick={() => scaleBy(-1)} aria-label="Zoom out" title="Zoom out">
                  <MinusIcon className="h-4 w-4" />
                </button>
                <span className="w-10 text-center text-xs text-stone-300 tabular-nums max-sm:hidden">{zoom}%</span>
                <button className={BUTTON} onClick={() => scaleBy(1)} aria-label="Zoom in" title="Zoom in">
                  <PlusIcon className="h-4 w-4" />
                </button>
                <button
                  className={BUTTON}
                  onClick={() => {
                    const v = reader.current?.viewer;
                    if (v) v.currentScaleValue = v.currentScaleValue === "page-width" ? "page-fit" : "page-width";
                  }}
                  aria-label="Fit the width or the whole page"
                  title="Fit the width, or the whole page"
                >
                  <FitIcon className="h-4 w-4" />
                </button>
                {LINE}
                <button className={BUTTON} onClick={() => setFinding(true)} aria-label="Find in the PDF" title="Find (⌘F)">
                  <SearchIcon className="h-4 w-4" />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
