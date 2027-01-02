import { roleSchema, type Role } from "@helpdesk/shared/roles";
import type { DbOrTx } from "../db/client";
import type { staffRevisions, users, StaffPolicy } from "../db/schema";
import { nativeAccess } from "./native";

type Person = typeof users.$inferSelect;
type Revision = Pick<typeof staffRevisions.$inferSelect, "id" | "policy" | "links">;

/** True when a role from a directory was last checked too long ago. Native roles: see `nativeAccess`. */
export function roleExpired(person: Pick<Person, "roleCheckedAt">, policy: StaffPolicy): boolean {
  if (policy.mode === "local" || policy.native) return false;
  return !person.roleCheckedAt || person.roleCheckedAt.getTime() <= Date.now() - policy.maxAgeSeconds * 1000;
}

/**
 * The role the active reviewed mapping gives a person, which may have expired.
 * Null: their subject is not in the mapping, or the role came another way or was never checked.
 */
export function mappedRole(person: Person, active: Revision): { role: Role; expired: boolean } | null {
  const { policy } = active;
  const role = roleSchema.safeParse(person.role).data;
  const link = active.links.find(
    (entry) => entry.userId === person.id && entry.subject === person.directoryId,
  );
  if (!role || !link) return null;
  if (policy.mode === "local") {
    if (person.roleSource !== "local" || role !== link.role) return null;
  } else if (!policy.native) {
    const source = policy.mode === "keycloak" ? "directory" : "sign_in";
    if (person.roleSource !== source || !person.roleCheckedAt) return null;
  }
  return { role, expired: roleExpired(person, policy) };
}

/**
 * The role a person has now, without a browser session: for messages to them
 * and for other apps that ask. `active` is the current policy
 * (`currentPolicy`). Null: no confirmed access.
 */
export async function confirmedRole(db: DbOrTx, person: Person, active: Revision): Promise<Role | null> {
  const mapped = mappedRole(person, active);
  if (!mapped || mapped.expired) return null;
  if (active.policy.native && !(await nativeAccess(db, person, active))) return null;
  return mapped.role;
}
