// Bundles an app's server code with esbuild, from files held in memory. Nothing is executed here.
import { build, type Message, type Plugin, transform } from "esbuild";

export class BundleError extends Error {}

const EXTENSIONS = ["", ".ts", ".js", ".mjs", ".json", "/index.ts", "/index.js"];
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;

function dirOf(p: string): string {
  return p.slice(0, p.lastIndexOf("/")) || "/";
}

function join(dir: string, rel: string): string {
  const parts = dir.split("/").filter(Boolean);
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return `/${parts.join("/")}`;
}

function formatMessages(messages: Message[], appPath: string): string {
  return messages
    .slice(0, 10)
    .map((m) => {
      const loc = m.location ? `${appPath}${m.location.file.replace(/^cw:/, "")}:${m.location.line}:${m.location.column + 1}: ` : "";
      return `${loc}${m.text}${m.location?.lineText ? `\n    ${m.location.lineText.trim()}` : ""}`;
    })
    .join("\n");
}

/**
 * Bundles `entry` (a path relative to the app folder, e.g. /server/index.ts) into one script that sets
 * `globalThis.__app` to the module's exports. Only relative imports inside the app folder are allowed.
 */
export async function bundleServer(files: Map<string, string>, entry: string, appPath: string): Promise<{ code: string; exports: string[] }> {
  const plugin: Plugin = {
    name: "cw-tree",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point") return { path: args.path, namespace: "cw" };
        if (!args.path.startsWith(".") && !args.path.startsWith("/")) {
          return {
            errors: [
              {
                text: `Cannot import "${args.path}": app server code may only import files inside the app folder with relative paths (./util.ts). There are no npm packages and no network in the runtime; use ctx for data.`,
              },
            ],
          };
        }
        const base = args.path.startsWith("/") ? args.path : join(dirOf(args.importer), args.path);
        for (const ext of EXTENSIONS) {
          const candidate = base + ext;
          if (files.has(candidate)) return { path: candidate, namespace: "cw" };
        }
        return { errors: [{ text: `Cannot find ${appPath}${base} (imported from ${appPath}${args.importer}).` }] };
      });
      b.onLoad({ filter: /.*/, namespace: "cw" }, (args) => {
        const contents = files.get(args.path);
        if (contents === undefined) return { errors: [{ text: `Missing file ${appPath}${args.path}.` }] };
        const ext = args.path.slice(args.path.lastIndexOf(".") + 1);
        const loader = ext === "ts" ? "ts" : ext === "json" ? "json" : "js";
        return { contents, loader };
      });
    },
  };
  let esm: string;
  let exports: string[];
  try {
    const res = await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      metafile: true,
      logLevel: "silent",
      plugins: [plugin],
    });
    esm = res.outputFiles[0]!.text;
    exports = Object.values(res.metafile.outputs)[0]?.exports ?? [];
  } catch (err) {
    const errors = (err as { errors?: Message[] }).errors;
    throw new BundleError(errors?.length ? formatMessages(errors, appPath) : String((err as Error).message));
  }
  const iife = await transform(esm, { format: "iife", globalName: "__app", target: "es2022", loader: "js" });
  if (iife.code.length > MAX_BUNDLE_BYTES) throw new BundleError(`The bundled server code is ${Math.round(iife.code.length / 1024)} KB; the limit is ${MAX_BUNDLE_BYTES / 1024} KB.`);
  return { code: iife.code, exports: exports.filter((e) => e !== "default") };
}
