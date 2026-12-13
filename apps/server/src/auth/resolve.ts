import { nativeAccess, nativeSessionSeconds, freshSeconds } from "./native";
import { and, eq, gt, sql } from "drizzle-orm";
import { notifyChannelSchema, roleSchema } from "@helpdesk/shared/roles";
import { config } from "../config";
import type { Db } from "../db/client";
import { sessions, users, staffRevisions, type StaffBinding } from "../db/schema";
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
      person: users,
      active: {
        id: staffRevisions.id,
        policy: staffRevisions.policy,
        // Existing providers never load the directory on each page. Native
        // sessions only need this person's reviewed subject and assignment.
        links: config().IAM_NATIVE
          ? sql<
              StaffBinding[]
            >`jsonb_path_query_array(${staffRevisions.links}, '$[*] ? (@.userId == $id)', jsonb_build_object('id', ${users.id}::text))`
          : sql<StaffBinding[]>`'[]'::jsonb`,
      },
      browser: {
        id: sessions.id,
        createdAt: sessions.createdAt,
        expiresAt: sessions.expiresAt,
        nativeSid: sessions.nativeSid,
        nativeValidUntil: sessions.nativeValidUntil,
      },
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(staffRevisions, eq(staffRevisions.id, sessions.staffRevision))
    .where(
      and(eq(sessions.id, session.session.id), gt(sessions.expiresAt, now), eq(staffRevisions.active, true)),
    );
  if (!row || !configured(row.active.policy)) return null;
  const { active, person, browser } = row;
  const policy = active.policy;
  if (policy.native) {
    if (!(await nativeAccess(db, person, active, browser))) return null;
  } else {
    const validAfter = new Date(now.getTime() - policy.maxAgeSeconds * 1000);
    if (
      browser.createdAt <= validAfter ||
      (policy.mode !== "local" && (!person.roleCheckedAt || person.roleCheckedAt <= validAfter))
    )
      return null;
  }
  const role = roleSchema.safeParse(person.role);
  if (!role.success) return null;
  return {
    kind: "user",
    ...(policy.native
      ? { nativeFreshUntil: browser.expiresAt.getTime() - (nativeSessionSeconds - freshSeconds) * 1000 }
      : {}),
    id: person.id,
    email: person.email,
    name: person.name,
    role: role.data,
    image: person.image,
    notifyVia: notifyChannelSchema.safeParse(person.notifyVia).data ?? "email",
  };
}
