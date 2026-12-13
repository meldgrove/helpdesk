import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import type { Role } from "@helpdesk/shared/roles";
import { z } from "zod";
import { config } from "../config";
import { sha256 } from "../core/crypto";
import type { DbOrTx, Tx } from "../db/client";
import {
  iamLogoutReceipts,
  sessions,
  staffRevisions,
  users,
  type StaffBinding,
  type StaffPolicy,
} from "../db/schema";

export const nativeSessionSeconds = 12 * 60 * 60;
export const freshSeconds = 5 * 60;

const opaque = z.string().min(1).max(1024);
const groups = z.array(z.string()).transform((values) => [...new Set(values)].sort());
const identity = z.object({
  sub: z.string().regex(/^[\x21-\x7e]{1,255}$/),
  sid: opaque,
  mg_rev: opaque,
  mg_protected: z.boolean().optional(),
  groups,
  auth_time: z.int().positive(),
  iat: z.int().positive(),
  exp: z.int().positive(),
});
const status = z.object({
  protected: z.boolean().optional(),
  active: z.literal(true),
  sub: opaque,
  groups,
  revision: opaque,
});

export function nativeIdentity(claims: Record<string, unknown>, fresh: boolean) {
  const result = identity.safeParse(claims);
  if (!result.success) return null;
  const { auth_time, iat, exp } = result.data;
  const now = Date.now() / 1000;
  if (
    exp <= now ||
    auth_time > iat ||
    iat > now + 30 ||
    auth_time + (fresh ? freshSeconds : nativeSessionSeconds) <= now
  )
    return null;
  return result.data;
}

export function unchanged(left: string[] | null, right: string[]) {
  return left && left.length === right.length && left.every((value, i) => value === right[i]);
}

// The app switcher and notification worker check the person independently
// of a particular browser. Session refreshes always include the browser sid.
export async function verifyNative(
  sub: string,
  sid: string | undefined,
  revision: string,
  expectedGroups: string[],
  privileged: boolean,
) {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = config();
  const checkedAt = new Date();
  try {
    const response = await fetch(OIDC_ISSUER + "/native/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: OIDC_CLIENT_ID, client_secret: OIDC_CLIENT_SECRET, sub, sid }),
      signal: AbortSignal.timeout(4000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const current = status.parse(await response.json());
    if (
      (privileged && current.protected !== true) ||
      current.sub !== sub ||
      current.revision !== revision ||
      !unchanged(current.groups, expectedGroups)
    )
      return null;
    return checkedAt;
  } catch {
    // Network failures and incomplete responses must never renew access.
    return null;
  }
}

// Only exact operator-approved names grant ordinary access. A privileged
// assignment must be explicit in the reviewed mapping for this subject.
export function nativeRole(groups: string[], link?: StaffBinding): Role | null {
  if (link?.role === "admin" || link?.role === "superadmin") return link.role;
  const { GROUP_OPERATORS, GROUP_REQUESTERS } = config();
  if (GROUP_OPERATORS && groups.includes(GROUP_OPERATORS)) return "operator";
  if (GROUP_REQUESTERS && groups.includes(GROUP_REQUESTERS)) return "requester";
  return null;
}

export const privileged = (role: string) => role === "admin" || role === "superadmin";

type Person = Pick<
  typeof users.$inferSelect,
  "id" | "directoryId" | "role" | "roleSource" | "roleCheckedAt" | "nativeRevision" | "nativeGroups"
>;
type Browser = Pick<typeof sessions.$inferSelect, "id" | "nativeSid" | "nativeValidUntil" | "expiresAt">;
type Revision = { id: string; policy: StaffPolicy; links: StaffBinding[] };

// Keep the role and each browser on independent deadlines. A successful
// check in one tab cannot refresh a signed-out browser on another device.
export async function nativeAccess(db: DbOrTx, person: Person, active: Revision, session?: Browser) {
  const { id, directoryId, role, roleCheckedAt, nativeRevision, nativeGroups } = person;
  const link = active.links.find((item) => item.userId === id && item.subject === directoryId);
  if (
    !link ||
    !directoryId ||
    !role ||
    !nativeRevision ||
    !nativeGroups ||
    !roleCheckedAt ||
    nativeRole(nativeGroups, link) !== role ||
    person.roleSource !== (privileged(role) ? "local" : "sign_in")
  )
    return false;
  const now = new Date();
  const maxAge = active.policy.maxAgeSeconds * 1000;
  if (session && (!session.nativeSid || !session.nativeValidUntil || session.expiresAt <= now)) return false;
  if (roleCheckedAt.getTime() + maxAge > now.getTime() && (!session || session.nativeValidUntil! > now))
    return true;
  const checked = await verifyNative(
    directoryId,
    session?.nativeSid ?? undefined,
    nativeRevision,
    nativeGroups,
    privileged(role),
  );
  if (!checked) return false;
  const until = new Date(checked.getTime() + maxAge);
  if (until <= new Date()) return false;
  const [updated] = await db
    .update(users)
    .set({ roleCheckedAt: checked })
    .where(
      and(
        eq(users.id, id),
        eq(users.role, role),
        eq(users.directoryId, directoryId),
        eq(users.nativeRevision, nativeRevision),
        eq(users.nativeGroups, nativeGroups),
        isNotNull(users.roleCheckedAt),
        sql`exists(select 1 from ${staffRevisions} where ${staffRevisions.id}=${active.id} and ${staffRevisions.active})`,
      ),
    )
    .returning({ id: users.id });
  if (!updated) return false;
  if (session?.nativeSid) {
    const [live] = await db
      .update(sessions)
      .set({ nativeValidUntil: until })
      .where(
        and(
          eq(sessions.id, session.id),
          eq(sessions.userId, id),
          eq(sessions.nativeSid, session.nativeSid),
          eq(sessions.staffRevision, active.id),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .returning({ id: sessions.id });
    if (!live) return false;
  }
  return until > new Date();
}

export async function revokeNative(tx: Tx, userId: string) {
  await tx.delete(sessions).where(eq(sessions.userId, userId));
  // Preserve the reviewed subject, privileged assignment and all tickets.
  await tx
    .update(users)
    .set({ role: null, roleSource: null, roleCheckedAt: null, nativeRevision: null, nativeGroups: null })
    .where(eq(users.id, userId));
}

// A logout can arrive after IAM accepted a code but before Better Auth
// has created the local session row. Serialize the final binding and logout
// on the same sid. A notification that wins the race leaves a short tombstone.
function browserDigest(sid: string, sub: string) {
  return sha256(JSON.stringify(["sid", config().OIDC_ISSUER, config().OIDC_CLIENT_ID, sid, sub]));
}

export async function markSignedOut(tx: Tx, sid: string, sub: string) {
  const digest = browserDigest(sid, sub);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${digest}))`);
  await tx
    .insert(iamLogoutReceipts)
    .values({
      digest,
      expiresAt: new Date(Date.now() + 600_000),
    })
    .onConflictDoNothing();
}

export async function signedOut(tx: Tx, sid: string, sub: string) {
  const digest = browserDigest(sid, sub);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${digest}))`);
  const [ended] = await tx
    .select()
    .from(iamLogoutReceipts)
    .where(and(eq(iamLogoutReceipts.digest, digest), gt(iamLogoutReceipts.expiresAt, new Date())));
  return !!ended;
}
