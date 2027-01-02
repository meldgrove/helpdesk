import { and, eq, lte, sql } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { config } from "../config";
import { sha256 } from "../core/crypto";
import { SIGNING_ALGORITHMS } from "../core/signing";
import { getDb } from "../db/client";
import { iamLogoutReceipts, sessions, staffRevisions, users } from "../db/schema";
import { markSignedOut, revokeNative, zitadelId } from "./native";
import { provider } from "./oidc";
import { audit } from "../core/audit";
import { configured } from "./policy";

const event = "http://schemas.openid.net/event/backchannel-logout";
const id = z.string().min(1).max(1024);
const claims = z.object({
  jti: id,
  sub: id,
  exp: z.int().positive(),
  iat: z.int().positive(),
  sid: id.optional(),
  nonce: z.never().optional(),
  events: z.object({ [event]: z.object({}) }),
});
const logout = claims.refine((value) => value.exp > value.iat && value.exp - value.iat <= 300);
// ZITADEL can issue a longer-lived JWT. Still accept it only within five minutes.
const bundledLogout = claims
  .extend({
    sub: zitadelId,
    sid: zitadelId,
    jti: id.max(255),
    events: z.object({ [event]: z.strictObject({}) }),
  })
  .refine((value) => value.exp > value.iat);

let keys: { uri: string; set: ReturnType<typeof createRemoteJWKSet> } | undefined;

// Anyone can call this endpoint. Keep the checked key address for a while and
// share one lookup, so forged tokens cannot make the app call IAM each time.
const keepMetadataMs = 5 * 60_000;
let metadata: { issuer: string; until: number; uri: Promise<string> } | undefined;

const keptUri = () =>
  metadata?.issuer === config().OIDC_ISSUER && metadata.until > Date.now() ? metadata.uri : undefined;

function lookUpUri(): Promise<string> {
  const entry = {
    issuer: config().OIDC_ISSUER,
    until: Date.now() + keepMetadataMs,
    uri: provider().then((client) => client.serverMetadata().jwks_uri!),
  };
  metadata = entry;
  // Never keep a failed lookup.
  entry.uri.catch(() => {
    if (metadata === entry) metadata = undefined;
  });
  return entry.uri;
}

// When a lookup that another event started fails, look once more: a forged
// event must not take a real one down with it.
const keysUri = () => keptUri()?.catch(() => keptUri() ?? lookUpUri()) ?? lookUpUri();

async function verified(token: string) {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, IAM_BUNDLED } = config();
  const uri = await keysUri();
  if (keys?.uri !== uri) keys = { uri, set: createRemoteJWKSet(new URL(uri), { timeoutDuration: 4000 }) };
  const { payload, protectedHeader } = await jwtVerify(token, keys.set, {
    algorithms: SIGNING_ALGORITHMS,
    issuer: OIDC_ISSUER,
    audience: OIDC_CLIENT_ID,
    // jose adds clock tolerance to the age limit. Keep the bundled five-minute ceiling.
    maxTokenAge: IAM_BUNDLED ? 295 : 300,
    ...(IAM_BUNDLED ? { clockTolerance: 5 } : { typ: "logout+jwt", clockTolerance: 15 }),
  });
  if (!IAM_BUNDLED) return logout.parse(payload);
  z.enum(["JWT", "logout+jwt"]).optional().parse(protectedHeader.typ);
  return bundledLogout.parse(payload);
}

// Provider-to-provider only. Ignore cookies entirely. Keep one replay record
// across replicas and policy changes, in the same transaction as revocation.
export async function backchannelLogout(token: string) {
  if (!config().IAM_NATIVE || !token || token.length > 16384) return false;
  const claims = await verified(token).catch(() => null);
  if (!claims) return false;
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"iam-sub:" + claims.sub}))`);
    const [current] = await tx
      .select()
      .from(staffRevisions)
      .where(eq(staffRevisions.active, true))
      .for("share");
    if (!current || !configured(current.policy)) return false;
    await tx.delete(iamLogoutReceipts).where(lte(iamLogoutReceipts.expiresAt, new Date()));
    const receipt = await tx
      .insert(iamLogoutReceipts)
      .values({
        digest: sha256(JSON.stringify([config().OIDC_ISSUER, config().OIDC_CLIENT_ID, claims.jti])),
        expiresAt: new Date(Date.now() + 360_000),
      })
      .onConflictDoNothing()
      .returning();
    if (!receipt.length) return true;
    const assigned = current.links.find((link) => link.subject === claims.sub);
    if (!assigned) return true;
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, assigned.userId), eq(users.directoryId, claims.sub)))
      .for("update");
    if (!person) return true;
    if (claims.sid) {
      await markSignedOut(tx, claims.sid, claims.sub);
      await tx
        .delete(sessions)
        .where(
          and(
            eq(sessions.staffRevision, current.id),
            eq(sessions.nativeSid, claims.sid),
            eq(sessions.userId, person.id),
          ),
        );
    } else {
      await revokeNative(tx, person.id);
      await audit(tx, null, {
        action: "staff.iam_revoked",
        entityType: "user",
        entityId: person.id,
        summary: "Revoked Helpdesk access on an IAM notification",
      });
    }
    return true;
  });
}
