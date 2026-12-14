import { nativeAccess } from "./auth/native";
import { eq, type SQL } from "drizzle-orm";
import { roleSchema } from "@helpdesk/shared/roles";
import { config } from "./config";
import { normalizeGroup, roleGroups } from "./directory/groups";
import { configured } from "./auth/policy";
import { getDb } from "./db/client";
import { staffRevisions, users } from "./db/schema";

type Identity = { issuer: string; subject: string };

/** Match the active, reviewed subject and check access in one database snapshot. */
async function reviewed(where: SQL) {
  const [row] = await getDb()
    .select({ person: users, active: staffRevisions })
    .from(users)
    .innerJoin(staffRevisions, eq(staffRevisions.active, true))
    .where(where);
  if (!row) return null;
  const { person, active } = row;
  if (!person.directoryId || !configured(active.policy) || !roleSchema.safeParse(person.role).success)
    return null;
  const link = active.links.find(
    (entry) => entry.userId === person.id && entry.subject === person.directoryId,
  );
  if (!link) return null;
  let expired = false;
  if (active.policy.mode === "local") {
    if (person.roleSource !== "local" || person.role !== link.role) return null;
  } else if (!active.policy.native) {
    if (
      person.roleSource !== (active.policy.mode === "keycloak" ? "directory" : "sign_in") ||
      !person.roleCheckedAt
    )
      return null;
    expired = person.roleCheckedAt.getTime() <= Date.now() - active.policy.maxAgeSeconds * 1000;
  }
  return { person, active, expired, identity: { issuer: active.policy.issuer, subject: person.directoryId } };
}

// A removed role fails the reviewed mapping above. Never substitute a
// Keycloak lookup for IAM native status or a custom claim.
export async function expiredSwitchGroups(identity: Identity): Promise<string[]> {
  const row = await reviewed(eq(users.directoryId, identity.subject));
  if (
    !row ||
    row.identity.issuer !== identity.issuer ||
    !row.expired ||
    (row.active.policy.mode === "oidc" && config().OIDC_GROUPS_CLAIM !== "groups")
  )
    return [];
  return Object.values(roleGroups()).flatMap((group) => {
    const path = group && normalizeGroup(group);
    return path ? ["/" + path] : [];
  });
}

async function staff(where: SQL) {
  const row = await reviewed(where);
  if (!row || row.expired) return null;
  if (row.active.policy.native && !(await nativeAccess(getDb(), row.person, row.active))) return null;
  return { role: row.person.role, identity: row.identity };
}

export async function switchAccess(identity: Identity): Promise<"superadmin" | "user" | null> {
  const user = await staff(eq(users.directoryId, identity.subject));
  if (!user || user.identity.issuer !== identity.issuer) return null;
  return user.role === "superadmin" ? "superadmin" : "user";
}

export async function switchIdentity(userId: string): Promise<Identity | null> {
  return (await staff(eq(users.id, userId)))?.identity ?? null;
}
