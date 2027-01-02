// Files and folders picked or dropped in the browser, sent in batches.
import { api, ApiError } from "./api";

export interface Picked {
  file: File;
  /** The path inside what was picked, with the file's name last. */
  path: string;
}

export interface Selection {
  files: Picked[];
  /** Folders left out on purpose. */
  skipped: string[];
}

const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*)$/;
const SKIP = new Set([".git", "node_modules", "__pycache__", ".venv"]);
const MAX_FILE = 50 * 1024 * 1024;
/** Cloudflare takes at most 100 MB in one request. */
const BATCH_BYTES = 40 * 1024 * 1024;
const BATCH_FILES = 100;

export function fromInput(list: FileList): Selection {
  const files: Picked[] = [];
  const skipped = new Set<string>();
  for (const file of Array.from(list)) {
    const path = file.webkitRelativePath || file.name;
    const folder = path
      .split("/")
      .slice(0, -1)
      .find((s) => SKIP.has(s));
    if (folder) skipped.add(folder);
    else if (!JUNK.test(file.name)) files.push({ file, path });
  }
  return { files, skipped: [...skipped] };
}

/** Must be called straight from the drop: the browser empties the list right after. */
export async function fromDrop(data: DataTransfer): Promise<Selection> {
  const entries = Array.from(data.items).flatMap((i) => i.webkitGetAsEntry?.() ?? []);
  const plain = Array.from(data.files);
  if (!entries.length) return { files: plain.map((file) => ({ file, path: file.name })), skipped: [] };
  const files: Picked[] = [];
  const skipped = new Set<string>();
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (entry.isFile) {
      if (JUNK.test(entry.name)) return;
      files.push({ file: await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no)), path });
      return;
    }
    if (SKIP.has(entry.name)) return void skipped.add(entry.name);
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      // A reader gives about a hundred at a time, and an empty list at the end.
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!some.length) return;
      for (const e of some) await walk(e, `${path}/${e.name}`);
    }
  };
  for (const e of entries) await walk(e, e.name);
  return { files, skipped: [...skipped] };
}

type Result = { name: string; path?: string; error?: string };

async function send(folder: string, batch: Picked[]): Promise<Result[]> {
  const form = new FormData();
  form.set("folder", folder);
  for (const { file, path } of batch) {
    form.append("files", file, file.name);
    form.append("paths", path);
  }
  for (let tries = 0; ; tries++) {
    try {
      return (await api.upload<{ results: Result[] }>("/fs/upload", form)).results;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      // None of the files in this batch was accepted: each says why.
      if (Array.isArray(err.details?.results)) return err.details.results as Result[];
      if (err.status !== 429 || tries > 8) throw err;
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

/** Uploads into `folder`. `onProgress` hears how many files are done. */
export async function uploadAll(folder: string, files: Picked[], onProgress: (done: number) => void): Promise<{ done: number; failed: { path: string; error: string }[] }> {
  const failed = files.filter((f) => f.file.size > MAX_FILE).map((f) => ({ path: f.path, error: `${f.file.name} is larger than 50 MB.` }));
  const rest = files.filter((f) => f.file.size <= MAX_FILE);
  let done = 0;
  while (rest.length) {
    const batch = [rest.shift()!];
    let bytes = batch[0]!.file.size;
    while (rest.length && batch.length < BATCH_FILES && bytes + rest[0]!.file.size <= BATCH_BYTES) {
      bytes += rest[0]!.file.size;
      batch.push(rest.shift()!);
    }
    for (const r of await send(folder, batch)) {
      if (r.error) failed.push({ path: r.name, error: r.error });
      else done++;
    }
    onProgress(files.length - rest.length);
  }
  return { done, failed };
}
