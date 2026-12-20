import { and, eq } from "drizzle-orm";
import type { Role } from "@helpdesk/shared/roles";
import { configured } from "../auth/policy";
import { getDb, type Tx } from "../db/client";
import { sessions, staffRevisions, users, type StaffPolicy } from "../db/schema";
import { logger } from "../logger";
import { jwtClaims } from "./claims";
import { roleFromGroups } from "./groups";

export type SignInTokens = {
  onUnavailable?: () => void;
  idToken?: string | null;
  accessToken?: string | null;
};
export type SignInGroups = {
  source: "directory" | "sign_in";
  read(
    claims: Record<string, unknown>,
    subject: string,
    tokens: SignInTokens,
    policy: StaffPolicy,
  ): Promise<string[]>;
};

/** Never let a browser session survive a role change, including a promotion. */
export async function saveRole(
  tx: Tx,
  user: typeof users.$inferSelect,
  role: Role | null,
  source: SignInGroups["source"],
  checkedAt: Date,
) {
  if (user.role !== role || !role) await tx.delete(sessions).where(eq(sessions.userId, user.id));
  await tx
    .update(users)
    .set({ role, roleSource: role ? source : null, roleCheckedAt: checkedAt, updatedAt: new Date() })
    .where(eq(users.id, user.id));
}

/** The redirect handler verifies the ID token and pins the policy revision first. */
export async function admit(
  groups: SignInGroups | null,
  userId: string,
  tokens: SignInTokens,
  revision: string,
): Promise<Role | null> {
  const claims = jwtClaims(tokens.idToken);
  const subject = claims?.sub;
  if (!claims || typeof subject !== "string" || !subject) return null;
  const db = getDb();
  const [active] = await db
    .select()
    .from(staffRevisions)
    .where(and(eq(staffRevisions.id, revision), eq(staffRevisions.active, true)));
  if (!active || !configured(active.policy)) return null;
  const link = active.links.find((item) => item.userId === userId && item.subject === subject);
  if (!link) return null;
  if (!groups) {
    if (active.policy.mode !== "local" || !link.role) return null;
    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.directoryId, subject)));
    return user?.roleSource === "local" && user.role === link.role ? link.role : null;
  }
  if (active.policy.mode !== (groups.source === "directory" ? "keycloak" : "oidc")) return null;
  const started = new Date();
  let role: Role | null = null;
  try {
    role = roleFromGroups(await groups.read(claims, subject, tokens, active.policy));
  } catch {
    tokens.onUnavailable?.();
    logger.warn({ userId }, "could not read the groups at sign-in");
  }
  return db.transaction(async (tx) => {
    const [live] = await tx
      .select({ id: staffRevisions.id })
      .from(staffRevisions)
      .where(and(eq(staffRevisions.id, revision), eq(staffRevisions.active, true)))
      .for("share");
    if (!live) return null;
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.directoryId, subject)))
      .for("update");
    // Discard a delayed group lookup if a more recent check already won.
    if (!user || (user.roleCheckedAt && user.roleCheckedAt > started)) return null;
    await saveRole(tx, user, role, groups.source, started);
    return role;
  });
}
