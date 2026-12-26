import { AsyncLocalStorage } from "node:async_hooks";
import { getOAuthState } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { users } from "../db/schema";
import { directory } from "../directory";
import { jwtClaims } from "../directory/claims";
import { currentPolicy } from "./policy";

type Proof = { idToken?: string; userId: string; role: string; revision: string; expiresAt: Date };
// Scope the proof to one redirect callback. Neither account rows nor the
// browser supply a token for the session hook, even on parallel sign-ins.
const proofs = new AsyncLocalStorage<{ staff?: Proof }>();
export function withStaffRequest<T>(run: () => T): T {
  return proofs.run({}, run);
}

export function recordProof(proof: Proof) {
  const request = proofs.getStore();
  if (request) request.staff = proof;
}

export async function sessionProof(userId: string) {
  const proof = proofs.getStore()?.staff;
  if (!proof || proof.userId !== userId || proof.expiresAt <= new Date()) return null;
  const db = getDb();
  if ((await currentPolicy(db))?.id !== proof.revision) return null;
  const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return user?.role === proof.role ? proof : null;
}

/**
 * Better Auth verifies the ID token against discovery, JWKS and nonce.
 * Also pin the issuer to the reviewed configuration and require the exact
 * subject link. A provider email never selects or changes an app user.
 */
export async function staffProfile(tokens: { idToken?: string; accessToken?: string }) {
  const request = proofs.getStore();
  const state = await getOAuthState();
  const revision = state?.serverContext?.staffRevision;
  const claims = jwtClaims(tokens.idToken);
  if (!request || !claims || typeof revision !== "string") return null;
  const { iss, sub, iat, exp, aud, azp } = claims;
  const db = getDb();
  const active = await currentPolicy(db);
  if (
    !active ||
    active.id !== revision ||
    active.policy.issuer !== iss ||
    typeof sub !== "string" ||
    !sub ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    iat > Date.now() / 1000 + 30 ||
    (((Array.isArray(aud) && aud.length > 1) || azp !== undefined) && azp !== active.policy.clientId)
  )
    return null;
  const policy = active.policy;
  const expiresAt = new Date(
    Math.min(exp, iat + policy.maxAgeSeconds, Date.now() / 1000 + policy.maxAgeSeconds) * 1000,
  );
  if (!(expiresAt > new Date())) return "expired" as const;
  const link = active.links.find((item) => item.subject === sub);
  if (!link) return "access_denied" as const;
  let unavailable = false;
  const role = await directory().admit(
    link.userId,
    {
      ...tokens,
      onUnavailable: () => {
        unavailable = true;
      },
    },
    revision,
  );
  if (!role) return unavailable ? ("unavailable" as const) : ("access_denied" as const);
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, link.userId), eq(users.directoryId, sub)));
  if (!user || user.role !== role) return null;
  request.staff = { userId: user.id, role, revision, expiresAt, idToken: tokens.idToken };
  return {
    sub,
    id: sub,
    email: user.email,
    emailVerified: false,
    name: user.name,
    image: user.image ?? undefined,
  };
}
