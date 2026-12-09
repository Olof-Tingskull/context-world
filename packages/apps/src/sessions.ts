// Main-origin side of the app login handshake: login -> (consent) -> one-time code -> app origin cookie.
import { appsOrigin, env } from "@cw/config";
import { FsError, userActor } from "@cw/fs";
import { grantApp, hasGrant, revokeApp } from "./grants";
import { safeReturn } from "./origin";
import { type AppRecord, canUseApp, findApp, isAppOwner } from "./registry";
import { signLoginCode } from "./tokens";

async function appOr404(host: string): Promise<AppRecord> {
  const app = await findApp(host);
  if (!app) throw new FsError("NOT_FOUND", `No app at ${host}.`);
  return app;
}

/** Where /api/app-session sends the browser next. */
export async function appSessionTarget(user: { id: string; handle: string | null } | null, host: string, returnTo: string | undefined): Promise<string> {
  const back = safeReturn(returnTo);
  const self = `/api/app-session?host=${encodeURIComponent(host)}&return=${encodeURIComponent(back)}`;
  if (!user?.handle) return `${env.PUBLIC_URL}/login?return=${encodeURIComponent(self)}`;
  const app = await appOr404(host);
  const actor = userActor(user.id);
  if (!(await canUseApp(actor, app))) throw new FsError("FORBIDDEN", `You do not have access to ${app.meta.name}. Ask @${app.meta.owner} to share it with you.`);
  if (!(await isAppOwner(actor, app)) && !(await hasGrant(app.folder.id, user.id))) {
    return `${env.PUBLIC_URL}/apps/consent?host=${encodeURIComponent(host)}&return=${encodeURIComponent(back)}`;
  }
  return `${appsOrigin(host)}/__session?code=${encodeURIComponent(signLoginCode(user.id, host))}&return=${encodeURIComponent(back)}`;
}

/** What the consent page shows. */
export async function appConsentInfo(user: { id: string; handle: string | null }, host: string) {
  const app = await appOr404(host);
  const actor = userActor(user.id);
  return {
    host,
    url: app.meta.url,
    name: app.meta.name,
    description: app.meta.description,
    icon: app.meta.icon,
    owner: app.meta.owner,
    canUse: await canUseApp(actor, app),
    isOwner: await isAppOwner(actor, app),
    granted: await hasGrant(app.folder.id, user.id),
    dataFolder: `/${user.handle}/appdata/${app.meta.owner}--${app.meta.slug}`,
  };
}

export async function grantByHost(userId: string, host: string): Promise<void> {
  const app = await appOr404(host);
  if (!(await canUseApp(userActor(userId), app))) throw new FsError("FORBIDDEN", `You do not have access to ${app.meta.name}.`);
  await grantApp(app.folder.id, userId);
}

export async function revokeByHost(userId: string, host: string): Promise<void> {
  const app = await appOr404(host);
  await revokeApp(app.folder.id, userId);
}
