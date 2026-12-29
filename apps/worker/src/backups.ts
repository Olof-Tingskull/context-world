import { getUserByHandle } from "@cw/auth";
import { env } from "@cw/config";
import { getDb } from "@cw/db";
import { userActor } from "@cw/fs";
import { notify } from "@cw/notify";
import { sql } from "drizzle-orm";

const TITLE = "Backupen fungerar inte";

/**
 * Notifies BACKUP_ALERT_HANDLE when the nightly backup has not succeeded for 30 hours or the weekly restore test for
 * 10 days, whatever the reason: also when the backup container is not running at all. At most one notification a day.
 */
export async function watchBackups(): Promise<string | null> {
  if (!env.BACKUP_ALERT_HANDLE) return null;
  const late = async (kind: string, hours: number) => {
    const res = await getDb().execute(sql`
      select count(*)::int as runs, coalesce(max(created_at) filter (where ok), min(created_at)) < now() - make_interval(hours => ${hours}) as late
        from backup_runs where kind = ${kind}`);
    return (res.rows[0] as { late: boolean | null }).late === true;
  };
  const body = (await late("run", 30))
    ? "Ingen backup av Context World har lyckats på över ett dygn. Be Claude kolla."
    : (await late("verify", 240))
      ? "Backuper görs, men testet som återställer dem har inte lyckats på över tio dagar. Be Claude kolla."
      : null;
  if (!body) return null;
  const user = await getUserByHandle(env.BACKUP_ALERT_HANDLE);
  if (!user) return null;
  const recent = await getDb().execute(sql`select 1 from notifications where user_id = ${user.id} and title = ${TITLE} and created_at > now() - interval '24 hours'`);
  if (recent.rows.length) return null;
  await notify(userActor(user.id), { title: TITLE, body });
  return body;
}
