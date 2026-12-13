import { eq, type SQL } from "drizzle-orm";
import { roleSchema } from "@helpdesk/shared/roles";
import { configured } from "./auth/policy";
import { getDb } from "./db/client";
import { staffRevisions, users } from "./db/schema";

type Identity = { issuer: string; subject: string };

/** Match the active, reviewed subject and check access in one database snapshot. */
async function staff(where: SQL) {
  const [row] = await getDb()
    .select({
      id: users.id,
      subject: users.directoryId,
      role: users.role,
      source: users.roleSource,
      checkedAt: users.roleCheckedAt,
      policy: staffRevisions.policy,
      links: staffRevisions.links,
    })
    .from(users)
    .innerJoin(staffRevisions, eq(staffRevisions.active, true))
    .where(where);
  if (!row?.subject || !configured(row.policy) || !roleSchema.safeParse(row.role).success) return null;
  const link = row.links.find((entry) => entry.userId === row.id && entry.subject === row.subject);
  if (!link) return null;
  if (row.policy.mode === "local") {
    if (row.source !== "local" || row.role !== link.role) return null;
  } else {
    if (
      row.source !== (row.policy.mode === "keycloak" ? "directory" : "sign_in") ||
      !row.checkedAt ||
      row.checkedAt.getTime() <= Date.now() - row.policy.maxAgeSeconds * 1000
    )
      return null;
  }
  return { role: row.role, identity: { issuer: row.policy.issuer, subject: row.subject } };
}

export async function switchAccess(identity: Identity): Promise<"superadmin" | "user" | null> {
  const user = await staff(eq(users.directoryId, identity.subject));
  if (!user || user.identity.issuer !== identity.issuer) return null;
  return user.role === "superadmin" ? "superadmin" : "user";
}

export async function switchIdentity(userId: string): Promise<Identity | null> {
  return (await staff(eq(users.id, userId)))?.identity ?? null;
}
