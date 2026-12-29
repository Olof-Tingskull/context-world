import { internal, mkdir, systemActor } from "@cw/fs";

/** Creates a folder that belongs to an app's own data, if it is missing. The parent must exist. */
export async function ensureFolder(path: string, purpose: string): Promise<void> {
  if (await internal.getLiveNodeByPath(path)) return;
  await mkdir(systemActor, path, purpose, { via: "app" });
}

/** The folder an app's server code and incoming files are stored under. */
export async function ensureDataFolder(appPath: string, appName: string): Promise<string> {
  await ensureFolder(`${appPath}/data`, `Data of the app ${appName}, written by its server code`);
  return `${appPath}/data`;
}
