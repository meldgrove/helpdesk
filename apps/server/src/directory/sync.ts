import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { highestRole, type Role } from "@helpdesk/shared/roles";
import type { DirectoryStatus } from "@helpdesk/shared/api/integrations";
import { config } from "../config";
import { currentPolicy } from "../auth/policy";
import { getDb, type DbOrTx } from "../db/client";
import { settings, users, staffRevisions } from "../db/schema";
import { putSetting } from "../core/settings";
import { logger } from "../logger";
import { roleGroups } from "./groups";
import { type KeycloakClient, type KeycloakUser } from "./keycloak";
import { saveRole } from "./sign-in";

const lastSyncSchema = z.object({
  at: z.string(),
  ok: z.boolean(),
  message: z.string(),
  people: z.number().int(),
});

export async function directoryStatus(
  db: DbOrTx,
  mode: DirectoryStatus["mode"],
  syncMinutes: number | null,
): Promise<DirectoryStatus> {
  const settingsRow = await db.select().from(settings).where(eq(settings.key, "directory"));
  const lastSync = lastSyncSchema.safeParse(settingsRow[0]?.value);
  const groups =
    mode === "local" ? { requester: null, operator: null, admin: null, superadmin: null } : roleGroups();
  return {
    mode,
    ...(config().IAM_NATIVE ? { native: true as const } : {}),
    groups: {
      requester: groups.requester,
      operator: groups.operator,
      admin: groups.admin,
      superadmin: groups.superadmin,
    },
    syncMinutes,
    lastSync: mode === "keycloak" && lastSync.success ? lastSync.data : null,
  };
}

type Found = { user: KeycloakUser; roles: Set<Role> };

/** A directory can grant roles only to reviewed subjects of the active issuer.
 * A replacement while a sync is running invalidates its results. */
export async function syncDirectory(client: KeycloakClient): Promise<{ people: number }> {
  const db = getDb();
  const active = await currentPolicy(db);
  if (!active || active.policy.mode !== "keycloak") return { people: 0 };
  const started = new Date();
  try {
    const found = new Map<string, Found>();
    for (const [role, path] of Object.entries(roleGroups()) as [Role, string | null][]) {
      if (!path) continue;
      for (const [id, user] of await client.membersOf(path)) {
        const entry = found.get(id) ?? { user, roles: new Set<Role>() };
        entry.roles.add(role);
        found.set(id, entry);
      }
    }
    const count = await db.transaction(async (tx) => {
      const [lock] = await tx
        .execute<{ locked: boolean }>(
          sql`select pg_try_advisory_xact_lock(hashtext('helpdesk.directory_sync')) as locked`,
        )
        .then((result) => result.rows);
      if (!lock?.locked) return null;
      const [live] = await tx
        .select({ id: staffRevisions.id })
        .from(staffRevisions)
        .where(and(eq(staffRevisions.id, active.id), eq(staffRevisions.active, true)))
        .for("share");
      if (!live) return null;
      let assigned = 0;
      for (const link of active.links) {
        const [user] = await tx
          .select()
          .from(users)
          .where(and(eq(users.id, link.userId), eq(users.directoryId, link.subject)))
          .for("update");
        if (!user || (user.roleCheckedAt && user.roleCheckedAt > started)) continue;
        const entry = found.get(link.subject);
        const role = entry && entry.user.enabled !== false ? highestRole(entry.roles) : null;
        await saveRole(tx, user, role, "directory", started);
        if (role) assigned++;
      }
      await putSetting(tx, "directory", {
        at: started.toISOString(),
        ok: true,
        message: `Synced ${assigned} people`,
        people: assigned,
      });
      return assigned;
    });
    if (count === null) {
      logger.info("directory sync skipped: another process is syncing");
      return { people: 0 };
    }
    logger.info({ people: count }, "directory synced");
    return { people: count };
  } catch (error) {
    const message = "Could not read the Keycloak role groups.";
    await putSetting(db, "directory", { at: new Date().toISOString(), ok: false, message, people: 0 }).catch(
      () => undefined,
    );
    throw error;
  }
}
