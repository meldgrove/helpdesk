import { expect, it, vi } from "vitest";
import { createUser, resetDatabase } from "../test/helpers";
import { getDb } from "../db/client";
import { eq } from "drizzle-orm";
import { config } from "../config";
import { directoryFingerprint } from "./policy";
import { sessions, staffRevisions, users } from "../db/schema";
import { resolvePrincipal } from "./resolve";

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("./auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auth: () => ({ api: { getSession } }),
}));

it("requires a new sign-in when the session or its group check is stale", async () => {
  await resetDatabase();
  const user = await createUser("operator");
  const now = Date.now();
  const revision = "d3917c2d-91d2-48c8-893b-15e6cc36348f";
  await getDb()
    .insert(staffRevisions)
    .values({
      id: revision,
      links: [{ userId: user.id, subject: "known" }],
      policy: {
        mode: "oidc",
        source: "id_token",
        issuer: config().OIDC_ISSUER,
        clientId: config().OIDC_CLIENT_ID,
        directory: directoryFingerprint(),
        maxAgeSeconds: 600,
      },
    });
  await getDb()
    .update(users)
    .set({ roleCheckedAt: new Date(now), directoryId: "known" })
    .where(eq(users.id, user.id));
  const day = 24 * 60 * 60 * 1000;
  const [recent, old] = await getDb()
    .insert(sessions)
    .values([
      {
        token: "recent-test-session",
        userId: user.id,
        staffRevision: revision,
        createdAt: new Date(now - 1000),
        expiresAt: new Date(now + day),
      },
      {
        token: "old-test-session",
        userId: user.id,
        staffRevision: revision,
        createdAt: new Date(now - 8 * day),
        expiresAt: new Date(now + day),
      },
    ])
    .returning({ id: sessions.id });
  getSession.mockResolvedValueOnce({ session: recent }).mockResolvedValueOnce({ session: old });

  expect(await resolvePrincipal(getDb(), new Headers())).toMatchObject({ id: user.id, role: "operator" });
  expect(await resolvePrincipal(getDb(), new Headers())).toBeNull();
  await getDb()
    .update(users)
    .set({ roleCheckedAt: new Date(now - day) })
    .where(eq(users.id, user.id));
  getSession.mockResolvedValueOnce({ session: recent });
  expect(await resolvePrincipal(getDb(), new Headers())).toBeNull();
});
