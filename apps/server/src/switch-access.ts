import { eq, type SQL } from "drizzle-orm";
import { config } from "./config";
import { normalizeGroup, roleGroups } from "./directory/groups";
import { confirmedRole, mappedRole } from "./auth/access";
import { configured } from "./auth/policy";
import { getDb } from "./db/client";
import { staffRevisions, users } from "./db/schema";

type Identity = { issuer: string; subject: string };

/** The person and the active policy, from one database snapshot. */
async function find(where: SQL) {
  const [row] = await getDb()
    .select({ person: users, active: staffRevisions })
    .from(users)
    .innerJoin(staffRevisions, eq(staffRevisions.active, true))
    .where(where);
  if (!row?.person.directoryId || !configured(row.active.policy)) return null;
  const identity = { issuer: row.active.policy.issuer, subject: row.person.directoryId };
  return { ...row, identity };
}

// A removed role fails `mappedRole`. Never substitute a Keycloak lookup for IAM native status or a custom claim.
export async function expiredSwitchGroups(identity: Identity): Promise<string[]> {
  const row = await find(eq(users.directoryId, identity.subject));
  if (
    !row ||
    row.identity.issuer !== identity.issuer ||
    !mappedRole(row.person, row.active)?.expired ||
    (row.active.policy.mode === "oidc" && config().OIDC_GROUPS_CLAIM !== "groups")
  )
    return [];
  return Object.values(roleGroups()).flatMap((group) => {
    const path = group && normalizeGroup(group);
    return path ? ["/" + path] : [];
  });
}

async function staff(where: SQL) {
  const row = await find(where);
  const role = row && (await confirmedRole(getDb(), row.person, row.active));
  return role ? { role, identity: row.identity } : null;
}

export async function switchAccess(identity: Identity): Promise<"superadmin" | "user" | null> {
  const user = await staff(eq(users.directoryId, identity.subject));
  if (!user || user.identity.issuer !== identity.issuer) return null;
  return user.role === "superadmin" ? "superadmin" : "user";
}

export async function switchIdentity(userId: string): Promise<Identity | null> {
  return (await staff(eq(users.id, userId)))?.identity ?? null;
}
