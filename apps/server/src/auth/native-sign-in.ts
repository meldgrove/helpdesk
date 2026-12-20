import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../core/audit";
import type { Tx } from "../db/client";
import { accounts, sessions, staffRevisions, users, type StaffBinding } from "../db/schema";
import { configured } from "./policy";
import {
  nativeIdentity,
  nativeRole,
  nativeSessionSeconds,
  privileged,
  unchanged,
  verifyNative,
} from "./native";

// Existing assignments, including disabled ones, reserve both the subject
// and the address. An email match can never establish ownership.
async function provision(
  tx: Tx,
  active: typeof staffRevisions.$inferSelect,
  subject: string,
  claims: Record<string, unknown>,
) {
  const profile = z
    .object({ name: z.string().trim().min(1).max(200), email: z.email().max(254).toLowerCase() })
    .safeParse(claims);
  if (!profile.success) return null;
  const [reserved] = await tx
    .select({ id: staffRevisions.id })
    .from(staffRevisions)
    .where(
      and(
        sql`${staffRevisions.policy}->>'issuer'=${active.policy.issuer}`,
        sql`${staffRevisions.links} @> ${JSON.stringify([{ subject }])}::jsonb`,
      ),
    )
    .limit(1);
  if (reserved) return null;
  const [person] = await tx
    .insert(users)
    .values({ ...profile.data, directoryId: subject })
    .onConflictDoNothing()
    .returning();
  if (!person) return null;
  const link: StaffBinding = { subject, userId: person.id };
  await tx.insert(accounts).values({ providerId: "oidc", accountId: subject, userId: person.id });
  await tx
    .update(staffRevisions)
    .set({ links: [...active.links, link] })
    .where(eq(staffRevisions.id, active.id));
  await audit(tx, null, {
    action: "staff.provisioned",
    entityType: "user",
    entityId: person.id,
    summary: "Created an account from approved IAM group membership",
  });
  return person;
}

// The ID token is already signature-, nonce-, issuer- and audience-checked.
// Serialize the first sign-in with revocation even before a user row exists.
export async function confirmNative(
  tx: Tx,
  revision: string,
  claims: Record<string, unknown>,
  freshUserId?: string,
  onFailure?: (reason: "expired" | "unavailable") => void,
) {
  const native = nativeIdentity(claims, !!freshUserId);
  if (native === "expired") {
    onFailure?.(native);
    return null;
  }
  if (!native) return null;
  const { sub, sid, signed } = native;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"iam-sub:" + sub}))`);
  const activeRevision = () =>
    tx
      .select()
      .from(staffRevisions)
      .where(and(eq(staffRevisions.active, true), eq(staffRevisions.id, revision)));
  const [policy] = await activeRevision();
  if (!policy?.policy.native || !configured(policy.policy) || claims.iss !== policy.policy.issuer)
    return null;
  const assigned = policy.links.find((link) => link.subject === sub);
  if (freshUserId && freshUserId !== assigned?.userId) return null;
  const admin = privileged(assigned?.role ?? "");
  if (signed && (!nativeRole(signed.groups, assigned) || (admin && signed.mg_protected !== true)))
    return null;
  const decision = await verifyNative(sub, sid, signed, admin, () => onFailure?.("unavailable"));
  if (!decision) return null;
  const { groups, revision: mg_rev, checkedAt: checked } = decision;
  const role = nativeRole(groups, assigned);
  if (!role) return null;
  const validUntil = new Date(checked.getTime() + policy.policy.maxAgeSeconds * 1000);
  const expiresAt = new Date((native.auth_time + nativeSessionSeconds) * 1000);
  if (validUntil <= new Date() || expiresAt <= new Date()) {
    onFailure?.("expired");
    return null;
  }

  // Serialize appending the first approved link, but never hold the whole
  // directory locked during the network call. Reviewed revisions are immutable.
  const [active] = await activeRevision().for(assigned ? "share" : "update");
  if (!active) return null;
  const person = assigned
    ? (
        await tx
          .select()
          .from(users)
          .where(and(eq(users.id, assigned.userId), eq(users.directoryId, sub)))
          .for("update")
      )[0]
    : await provision(tx, active, sub, claims);
  if (!person || (person.roleCheckedAt && person.roleCheckedAt > checked)) return null;
  if (person.role !== role || person.nativeRevision !== mg_rev || !unchanged(person.nativeGroups, groups))
    await tx.delete(sessions).where(eq(sessions.userId, person.id));
  await tx
    .update(users)
    .set({
      role,
      roleSource: privileged(role) ? "local" : "sign_in",
      roleCheckedAt: checked,
      nativeRevision: mg_rev,
      nativeGroups: groups,
      updatedAt: new Date(),
    })
    .where(eq(users.id, person.id));
  return { userId: person.id, role, native: { sub, sid, groups, mg_rev }, validUntil, expiresAt };
}
