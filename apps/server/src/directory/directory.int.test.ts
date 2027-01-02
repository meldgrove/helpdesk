import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { accounts, settings, users, staffRevisions, sessions } from "../db/schema";
import { logger } from "../logger";
import { confirmedRole } from "../auth/access";
import { currentPolicy, directoryFingerprint } from "../auth/policy";
import { config, resetConfigForTests } from "../config";
import { createUser, request, resetDatabase } from "../test/helpers";
import { createDirectory, type KeycloakClient, type KeycloakUser } from ".";

vi.mock("../auth/resolve", () => import("../test/resolve-mock"));

function idToken(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256" })}.${encode({ sub: "subject-1", ...claims })}.signature`;
}

const revision = "57f02fbd-e993-4abe-8436-9678b2c68d64";
async function mapUser(userId: string, subject: string, source: "id_token" | "userinfo" = "id_token") {
  const settings = config();
  const db = getDb();
  const [current] = await db.select().from(staffRevisions).where(eq(staffRevisions.id, revision));
  const links = [...(current?.links ?? []), { userId, subject }];
  if (current) await db.update(staffRevisions).set({ links }).where(eq(staffRevisions.id, revision));
  else
    await db.insert(staffRevisions).values({
      id: revision,
      links,
      policy: {
        issuer: settings.OIDC_ISSUER,
        clientId: settings.OIDC_CLIENT_ID,
        mode: settings.DIRECTORY,
        maxAgeSeconds: 600,
        source: settings.DIRECTORY === "oidc" ? source : undefined,
        directory: directoryFingerprint(),
      },
    });
  await db.update(users).set({ directoryId: subject }).where(eq(users.id, userId));
}
async function signedIn(
  email: string,
  claims: Record<string, unknown>,
  subject = "subject-1",
  source: "id_token" | "userinfo" = "id_token",
) {
  const user = await createUser(null, { email });
  await mapUser(user.id, subject, source);
  await getDb()
    .insert(accounts)
    .values({ accountId: subject, providerId: "oidc", userId: user.id, idToken: idToken(claims) });
  return { ...user, tokens: { idToken: idToken({ ...claims, sub: subject }) } };
}

const confirmed = async (id: string) =>
  confirmedRole(getDb(), await roleOf(id), (await currentPolicy(getDb()))!);
const roleOf = async (id: string) => (await getDb().select().from(users).where(eq(users.id, id)))[0]!;

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete process.env.DIRECTORY;
  delete process.env.OIDC_GROUPS_CLAIM;
  delete process.env.GROUP_ADMINS;
  delete process.env.GROUP_SUPERADMINS;
  resetConfigForTests();
});

describe("roles at sign-in from the groups claim (DIRECTORY=oidc)", () => {
  it("gives the highest role of the claimed groups, or none", async () => {
    const directory = createDirectory();
    const operator = await signedIn("op@example.org", {
      groups: ["/helpdesk/employees", "/helpdesk/operators/it"],
    });
    expect(await directory.admit(operator.id, operator.tokens, revision)).toBe("operator");
    expect(await roleOf(operator.id)).toMatchObject({
      role: "operator",
      roleSource: "sign_in",
      directoryId: "subject-1",
    });

    const outsider = await signedIn("out@example.org", { groups: ["/marketing"] }, "subject-2");
    expect(await directory.admit(outsider.id, outsider.tokens, revision)).toBeNull();
    expect((await roleOf(outsider.id)).role).toBeNull();
  });

  it("reads a nested claim", async () => {
    process.env.OIDC_GROUPS_CLAIM = "realm_access.roles";
    resetConfigForTests();
    const admin = await signedIn("admin@example.org", { realm_access: { roles: ["helpdesk/admins"] } });
    expect(await createDirectory().admit(admin.id, admin.tokens, revision)).toBe("admin");
  });

  it("uses UserInfo groups only for the signed-in subject", async () => {
    const user = await signedIn("op@example.org", {}, "subject-1", "userinfo");
    const tokens = { ...user.tokens, accessToken: "test-token" };
    const issuer = process.env.OIDC_ISSUER!;
    let subject = "subject-1";
    const fetchStub = vi.fn(async (url: string) => {
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({ issuer, userinfo_endpoint: `${issuer}/userinfo` });
      }
      return Response.json({ sub: subject, groups: ["helpdesk/operators"] });
    });
    vi.stubGlobal("fetch", fetchStub);
    const directory = createDirectory();

    expect(await directory.admit(user.id, tokens, revision)).toBe("operator");
    subject = "different-subject";
    expect(await directory.admit(user.id, tokens, revision)).toBeNull();

    const warn = vi.spyOn(logger, "warn");
    fetchStub.mockRejectedValueOnce(new Error("private request data"));
    try {
      expect(await directory.admit(user.id, tokens, revision)).toBeNull();
      expect(warn).toHaveBeenLastCalledWith({ userId: user.id }, "could not read the groups at sign-in");
    } finally {
      warn.mockRestore();
    }
  });

  it("requires a current ID token and keeps an existing subject binding", async () => {
    const directory = createDirectory();
    const user = await signedIn("op@example.org", { groups: ["helpdesk/operators"] });
    expect(await directory.admit(user.id, {}, revision)).toBeNull();
    expect(await directory.admit(user.id, user.tokens, revision)).toBe("operator");
    const other = { idToken: idToken({ sub: "other", groups: ["helpdesk/superadmins"] }) };
    expect(await directory.admit(user.id, other, revision)).toBeNull();
    expect((await roleOf(user.id)).role).toBe("operator");
  });

  it("never moves a mapped subject to another user", async () => {
    const directory = createDirectory();
    const before = await signedIn("old@example.org", { groups: ["helpdesk/operators"] });
    const after = await createUser(null, { email: "new@example.org" });
    expect(await directory.admit(before.id, before.tokens, revision)).toBe("operator");
    expect(await directory.admit(after.id, before.tokens, revision)).toBeNull();
    expect(await roleOf(before.id)).toMatchObject({ role: "operator", directoryId: "subject-1" });
    expect(await roleOf(after.id)).toMatchObject({ role: null, directoryId: null });
  });
  it("never grants an address from the old SUPERADMIN_EMAILS list", async () => {
    vi.stubEnv("SUPERADMIN_EMAILS", "root@example.org");
    const root = await signedIn("root@example.org", { groups: [] });
    expect(await createDirectory().admit(root.id, root.tokens, revision)).toBeNull();
  });

  it("matches groups and subgroups, reads the claim as a list, and skips turned-off groups", async () => {
    process.env.GROUP_ADMINS = "helpdesk/admins";
    process.env.GROUP_SUPERADMINS = "-";
    resetConfigForTests();
    const directory = createDirectory();
    const user = await signedIn("member@example.org", {});
    const roleFor = (groups: unknown) => directory.admit(user.id, { idToken: idToken({ groups }) }, revision);
    expect(await roleFor(["/helpdesk/operators"])).toBe("operator");
    expect(await roleFor(["helpdesk/operators/"])).toBe("operator");
    expect(await roleFor(["/helpdesk/operators/finance"])).toBe("operator");
    expect(await roleFor(["/helpdesk/operators-old"])).toBeNull();
    expect(await roleFor(["/helpdesk"])).toBeNull();
    expect(await roleFor(["/helpdesk/employees"])).toBe("requester");
    expect(await roleFor(["/helpdesk/employees", "/helpdesk/admins"])).toBe("admin");
    expect(await roleFor(["/helpdesk/superadmins"])).toBeNull();
    expect(await roleFor(["/other"])).toBeNull();
    expect(await roleFor([])).toBeNull();
    expect(await roleFor(["/a", 3, "/helpdesk/operators"])).toBeNull();
    expect(await roleFor("/helpdesk/employees")).toBe("requester");
    expect(await roleFor({ path: "/helpdesk/operators" })).toBeNull();
  });

  it("has nothing to sync or check in claim mode", async () => {
    const directory = createDirectory();
    expect(directory.sync).toBeNull();
    expect(await directory.status()).toEqual({
      mode: "oidc",
      groups: {
        requester: "/helpdesk/employees",
        operator: "/helpdesk/operators",
        admin: "/helpdesk/admins",
        superadmin: "/helpdesk/superadmins",
      },
      syncMinutes: null,
      lastSync: null,
    });

    const superadmin = await createUser("superadmin");
    const sync = await request("POST", "/api/v1/directory/sync", { userId: superadmin.id });
    expect(sync.status).toBe(409);
    expect(sync.body.error).toMatchObject({
      code: "conflict",
      message: "This directory does not support a sync",
    });
    const check = await request("POST", "/api/v1/directory/check", { userId: superadmin.id });
    expect(check.status).toBe(409);
    expect(check.body.error.message).toBe("This directory has no service account to check");
    const status = await request("GET", "/api/v1/directory", { userId: superadmin.id });
    expect(status.body).toMatchObject({ mode: "oidc", syncMinutes: null, lastSync: null });
  });
});

function fakeKeycloak(
  groups: Record<string, KeycloakUser[]>,
  userGroups: Record<string, string[]> = {},
): KeycloakClient {
  return {
    async membersOf(path) {
      return new Map((groups[path] ?? []).map((user) => [user.id, user]));
    },
    async userGroups(id) {
      return userGroups[id] ?? [];
    },
    async check() {},
  };
}

describe("Keycloak (DIRECTORY=keycloak)", () => {
  beforeEach(() => {
    process.env.DIRECTORY = "keycloak";
    resetConfigForTests();
  });

  it("reads the person's groups at sign-in", async () => {
    const directory = createDirectory({ keycloak: fakeKeycloak({}, { "kc-1": ["/helpdesk/superadmins"] }) });
    const user = await signedIn("ada@example.org", {}, "kc-1");
    expect(await directory.admit(user.id, user.tokens, revision)).toBe("superadmin");
    expect((await roleOf(user.id)).roleSource).toBe("directory");
    expect(await confirmed(user.id)).toBe("superadmin");
  });

  it("rejects stale access when Keycloak cannot be read", async () => {
    const directory = createDirectory({
      keycloak: { ...fakeKeycloak({}), userGroups: async () => Promise.reject(new Error("down")) },
    });
    const user = await signedIn("op@example.org", {}, "kc-2");
    await getDb().update(users).set({ role: "operator", directoryId: "kc-2" }).where(eq(users.id, user.id));
    expect(await directory.admit(user.id, user.tokens, revision)).toBeNull();
    expect((await roleOf(user.id)).role).toBeNull();
  });

  it("syncs mapped people in the groups and removes roles of people who left", async () => {
    const leaver = await createUser("operator", { email: "leaver@example.org" });
    await mapUser(leaver.id, "kc-old");
    await getDb()
      .insert(sessions)
      .values({
        token: "leaver",
        userId: leaver.id,
        staffRevision: revision,
        expiresAt: new Date(Date.now() + 60000),
      });
    const known = await createUser(null, { email: "erin@example.org", name: "Erin Employee" });
    await mapUser(known.id, "kc-erin");
    const assigned = await createUser(null, { email: "oscar@example.org", name: "Oscar" });
    await mapUser(assigned.id, "kc-oscar");
    const collision = await createUser(null, { email: "collision@example.org" });
    const result = await createDirectory({
      keycloak: fakeKeycloak({
        "/helpdesk/employees": [
          { id: "kc-erin", email: "Erin@example.org", firstName: "Erin", lastName: "Employee" },
          { id: "kc-off", email: "off@example.org", enabled: false },
          { id: "kc-nomail", username: "nomail" },
        ],
        "/helpdesk/operators": [{ id: "kc-oscar", email: "oscar@example.org", firstName: "Oscar" }],
        "/helpdesk/admins": [
          { id: "kc-erin", email: "erin@example.org" },
          { id: "unassigned", email: collision.email },
        ],
      }),
    }).sync!.run();
    expect(result).toEqual({ people: 2 });
    expect(await roleOf(known.id)).toMatchObject({
      role: "admin",
      name: "Erin Employee",
      directoryId: "kc-erin",
    });
    const [oscar] = await getDb().select().from(users).where(eq(users.email, "oscar@example.org"));
    expect(oscar).toMatchObject({ role: "operator", roleSource: "directory", name: "Oscar" });
    expect(await confirmed(assigned.id)).toBe("operator");
    expect(await confirmed(leaver.id)).toBeNull();
    expect((await roleOf(leaver.id)).role).toBeNull();
    expect(await getDb().$count(sessions)).toBe(0);
    expect(await roleOf(collision.id)).toMatchObject({ directoryId: null, role: null });
    const [status] = await getDb().select().from(settings).where(eq(settings.key, "directory"));
    expect(status!.value).toMatchObject({ ok: true, people: 2 });
  });

  it("reports the sync interval and the last sync, also a failed one", async () => {
    const directory = createDirectory({
      keycloak: fakeKeycloak({ "/helpdesk/operators": [{ id: "kc-oscar", email: "oscar@example.org" }] }),
    });
    await signedIn("oscar@example.org", {}, "kc-oscar");
    expect(await directory.status()).toMatchObject({ mode: "keycloak", syncMinutes: 15, lastSync: null });
    await directory.sync!.run();
    expect((await directory.status()).lastSync).toMatchObject({
      ok: true,
      message: "Synced 1 people",
      people: 1,
    });

    const failing = createDirectory({
      keycloak: { ...fakeKeycloak({}), membersOf: async () => Promise.reject(new Error("Keycloak is down")) },
    });
    await expect(failing.sync!.run()).rejects.toThrow("Keycloak is down");
    expect((await failing.status()).lastSync).toMatchObject({
      ok: false,
      message: "Could not read the Keycloak role groups.",
      people: 0,
    });
  });

  it("checks that the service account can read every role group that is turned on", async () => {
    process.env.GROUP_ADMINS = "-";
    resetConfigForTests();
    const checked: string[][] = [];
    const directory = createDirectory({
      keycloak: {
        ...fakeKeycloak({}),
        async check(paths) {
          checked.push(paths);
          if (paths.includes("/helpdesk/operators"))
            throw new Error("The Keycloak group /helpdesk/operators does not exist");
        },
      },
    });
    await expect(directory.sync!.check()).rejects.toThrow(
      "The Keycloak group /helpdesk/operators does not exist",
    );
    expect(checked).toEqual([["/helpdesk/employees", "/helpdesk/operators", "/helpdesk/superadmins"]]);
  });
});
