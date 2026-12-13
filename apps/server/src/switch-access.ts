import { nativeAccess } from "./auth/native";
import { eq, type SQL } from "drizzle-orm";
import { roleSchema } from "@helpdesk/shared/roles";
import { configured } from "./auth/policy";
import { getDb } from "./db/client";
import { staffRevisions, users } from "./db/schema";

type Identity = { issuer: string; subject: string };

/** Match the active, reviewed subject and check access in one database snapshot. */
async function staff(where: SQL) {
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
  if (active.policy.native) {
    if (!(await nativeAccess(getDb(), person, active))) return null;
  } else if (active.policy.mode === "local") {
    if (person.roleSource !== "local" || person.role !== link.role) return null;
  } else {
    if (
      person.roleSource !== (active.policy.mode === "keycloak" ? "directory" : "sign_in") ||
      !person.roleCheckedAt ||
      person.roleCheckedAt.getTime() <= Date.now() - active.policy.maxAgeSeconds * 1000
    )
      return null;
  }
  return { role: person.role, identity: { issuer: active.policy.issuer, subject: person.directoryId } };
}

export async function switchAccess(identity: Identity): Promise<"superadmin" | "user" | null> {
  const user = await staff(eq(users.directoryId, identity.subject));
  if (!user || user.identity.issuer !== identity.issuer) return null;
  return user.role === "superadmin" ? "superadmin" : "user";
}

export async function switchIdentity(userId: string): Promise<Identity | null> {
  return (await staff(eq(users.id, userId)))?.identity ?? null;
}
