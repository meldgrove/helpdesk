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

export const zitadelId = z.string().regex(/^\d{1,32}$/);
const opaque = z.string().min(1).max(1024);
const groups = z.array(z.string()).transform((values) => [...new Set(values)].sort());
const identity = z.object({
  sub: z.string().regex(/^[\x21-\x7e]{1,255}$/),
  sid: opaque,
  auth_time: z.int().positive(),
  iat: z.int().positive(),
  exp: z.int().positive(),
});
const approval = z.object({ mg_rev: opaque, mg_protected: z.boolean().optional(), groups });
const status = z.object({
  protected: z.boolean().optional(),
  active: z.literal(true),
  sub: opaque,
  groups,
  revision: opaque,
});

const zitadelStatus = status.extend({ issuer: opaque, client_id: opaque, protected: z.boolean() }).strict();
// Individual approvals and access group rules both identify a grant. Compare
// the whole revision, including the optional approval after recovery.
const bundledRevision = z.union([
  z.string().regex(/^\d{1,32}:\d{1,32}$/),
  z.string().regex(/^rule:\d{1,32}:\d{1,32}:[a-f0-9]{32}:\d{0,32}$/),
]);
const bundledStatus = zitadelStatus.extend({
  sub: zitadelId,
  revision: bundledRevision,
});

export function nativeIdentity(claims: Record<string, unknown>, fresh: boolean) {
  const result = identity.safeParse(claims);
  if (!result.success) return null;
  const { auth_time, iat, exp } = result.data;
  const now = Date.now() / 1000;
  if (auth_time > iat || iat > now + 30) return null;
  if (exp <= now || auth_time + (fresh ? freshSeconds : nativeSessionSeconds) <= now)
    return "expired" as const;
  // ZITADEL establishes identity only. IAM supplies the complete authorization decision.
  const signed = config().IAM_ZITADEL_TOKEN ? null : approval.safeParse(claims);
  if (signed && !signed.success) return null;
  return { ...result.data, signed: signed?.data };
}

export function unchanged(left: string[] | null, right: string[]) {
  return left && left.length === right.length && left.every((value, i) => value === right[i]);
}

// The app switcher and notification worker check the person independently
// of a particular browser. Session refreshes always include the browser sid.
export async function verifyNative(
  sub: string,
  sid: string | undefined,
  expected: { mg_rev: string; groups: string[] } | undefined,
  privileged: boolean,
  onUnavailable?: () => void,
) {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, IAM_ZITADEL_TOKEN, IAM_ORIGIN, IAM_BUNDLED } =
    config();
  if (
    IAM_BUNDLED &&
    (!zitadelId.safeParse(sub).success || (sid !== undefined && !zitadelId.safeParse(sid).success))
  )
    return null;
  if (!IAM_ZITADEL_TOKEN && !expected) return null;
  const checkedAt = new Date();
  const body = { client_id: OIDC_CLIENT_ID, sub, sid };
  const url = IAM_ZITADEL_TOKEN
    ? IAM_ORIGIN + (IAM_BUNDLED ? "/api/v1/bundled/status" : "/pilot/status")
    : OIDC_ISSUER + "/native/status";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(IAM_ZITADEL_TOKEN && { authorization: "Bearer " + IAM_ZITADEL_TOKEN }),
      },
      body: JSON.stringify(
        IAM_ZITADEL_TOKEN ? { ...body, issuer: OIDC_ISSUER } : { ...body, client_secret: OIDC_CLIENT_SECRET },
      ),
      signal: AbortSignal.timeout(4000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status >= 500 || response.status === 429) onUnavailable?.();
      return null;
    }
    const data: unknown = await response.json();
    if (z.object({ active: z.literal(false) }).safeParse(data).success) return null;
    let current: z.infer<typeof status>;
    if (IAM_ZITADEL_TOKEN) {
      const bound = (IAM_BUNDLED ? bundledStatus : zitadelStatus).parse(data);
      if (bound.issuer !== OIDC_ISSUER || bound.client_id !== OIDC_CLIENT_ID) return null;
      current = bound;
    } else current = status.parse(data);
    if (
      (privileged && current.protected !== true) ||
      current.sub !== sub ||
      (expected && (current.revision !== expected.mg_rev || !unchanged(current.groups, expected.groups)))
    )
      return null;
    return { ...current, checkedAt };
  } catch {
    onUnavailable?.();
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
  const decision = await verifyNative(
    directoryId,
    session?.nativeSid ?? undefined,
    { mg_rev: nativeRevision, groups: nativeGroups },
    privileged(role),
  );
  if (!decision) return false;
  const checked = decision.checkedAt;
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
