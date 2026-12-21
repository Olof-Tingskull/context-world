// What the chat can offer: providers, their models and effort levels, and whether each CLI is installed.
import { agyBinary, claudeBinary, version } from "./cli";
import { CLAUDE_EFFORTS, CLAUDE_MODELS } from "./claude";
import { geminiCatalog } from "./gemini";

export interface ProviderInfo {
  id: "claude" | "gemini";
  name: string;
  available: boolean;
  version: string | null;
  error?: string;
  defaultModel: string | null;
  models: { id: string; name: string; efforts: { id: string; name: string }[]; defaultEffort: string | null }[];
}

const cap = (s: string) => (s === "xhigh" ? "Extra high" : s[0]!.toUpperCase() + s.slice(1));

export async function catalog(refresh = false): Promise<ProviderInfo[]> {
  const claudeBin = claudeBinary();
  const agyBin = agyBinary();
  const [claudeVersion, agyVersion] = await Promise.all([claudeBin ? version(claudeBin) : null, agyBin ? version(agyBin) : null]);
  const claude: ProviderInfo = {
    id: "claude",
    name: "Claude",
    available: !!claudeVersion,
    version: claudeVersion,
    error: claudeBin ? (claudeVersion ? undefined : "`claude --version` failed.") : "Claude Code (`claude`) is not installed on the server.",
    defaultModel: "sonnet",
    models: CLAUDE_MODELS.map((m) => ({ ...m, efforts: CLAUDE_EFFORTS.map((e) => ({ id: e, name: cap(e) })), defaultEffort: "medium" })),
  };
  const gemini: ProviderInfo = { id: "gemini", name: "Gemini", available: false, version: agyVersion, defaultModel: null, models: [] };
  if (!agyBin) gemini.error = "Antigravity (`agy`) is not installed on the server.";
  else if (!agyVersion) gemini.error = "`agy --version` failed.";
  else {
    try {
      const c = await geminiCatalog(refresh);
      gemini.models = c.models;
      gemini.defaultModel = c.defaultModel;
      gemini.available = c.models.length > 0;
      if (!gemini.available) gemini.error = "Antigravity offered no models. Is it signed in?";
    } catch (e) {
      gemini.error = `Could not read Antigravity's models: ${(e as Error).message}`;
    }
  }
  return [claude, gemini];
}
