import { and, eq, gt } from "drizzle-orm";
import { notifyChannelSchema, roleSchema } from "@helpdesk/shared/roles";
import type { Db } from "../db/client";
import { sessions, users, staffRevisions } from "../db/schema";
import { auth } from "./auth";
import { configured } from "./policy";
import type { UserPrincipal } from "./principal";

/** The signed-in person of a request, or null (no session, revoked session, no role). */
export async function resolvePrincipal(db: Db, headers: Headers): Promise<UserPrincipal | null> {
  const session = await auth().api.getSession({ headers });
  if (!session) return null;
  const now = new Date();
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      image: users.image,
      notifyVia: users.notifyVia,
      policy: staffRevisions.policy,
      createdAt: sessions.createdAt,
      roleCheckedAt: users.roleCheckedAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(staffRevisions, eq(staffRevisions.id, sessions.staffRevision))
    .where(
      and(eq(sessions.id, session.session.id), gt(sessions.expiresAt, now), eq(staffRevisions.active, true)),
    );
  if (!row || !configured(row.policy)) return null;
  const validAfter = new Date(now.getTime() - row.policy.maxAgeSeconds * 1000);
  if (
    row.createdAt <= validAfter ||
    (row.policy.mode !== "local" && (!row.roleCheckedAt || row.roleCheckedAt <= validAfter))
  )
    return null;
  const role = roleSchema.safeParse(row.role);
  if (!role.success) return null;
  return {
    kind: "user",
    id: row.id,
    email: row.email,
    name: row.name,
    role: role.data,
    image: row.image,
    notifyVia: notifyChannelSchema.safeParse(row.notifyVia).data ?? "email",
  };
}
