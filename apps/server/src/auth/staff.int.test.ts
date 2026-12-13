import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { switchAccess, switchIdentity } from "../switch-access";
import { runCli } from "../cli/main";
import { resetConfigForTests } from "../config";
import { getDb } from "../db/client";
import { accounts, auditLog, sessions, tickets, users } from "../db/schema";
import { createUser, request, resetDatabase } from "../test/helpers";
import { resetAuthForTests } from "./auth";

// Run the actual Better Auth callback with a local, signed provider. Its
// answers are deliberately independent of the administrator's contact email.
let issuer: string;
let nonce: string;
let overrides: Record<string, unknown>;
let profile: Record<string, unknown> | null;
let badSignature: boolean;
const email = "admin@example.org";
const subject = "mapped";
const groups = ["/helpdesk/superadmins"];
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const server = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  const reply = (value: unknown) => res.end(JSON.stringify(value));
  if (req.url === "/.well-known/openid-configuration")
    reply({
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      userinfo_endpoint: issuer + "/userinfo",
      jwks_uri: issuer + "/keys",
      id_token_signing_alg_values_supported: ["RS256"],
    });
  else if (req.url === "/keys")
    reply({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256" }] });
  else if (req.url === "/userinfo" && profile) reply(profile);
  else if (req.url === "/token") {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: issuer,
      aud: "helpdesk",
      sub: subject,
      nonce,
      iat: now,
      exp: now + 300,
      groups,
      email,
      email_verified: true,
      ...overrides,
    };
    const data = encode({ alg: "RS256", kid: "fixture", typ: "JWT" }) + "." + encode(payload);
    const signature = sign("RSA-SHA256", Buffer.from(data), privateKey);
    if (badSignature) signature.fill(0);
    reply({
      access_token: "fixture",
      refresh_token: "fixture-refresh",
      token_type: "Bearer",
      id_token: data + "." + signature.toString("base64url"),
      expires_in: 300,
    });
  } else {
    res.statusCode = 503;
    reply({});
  }
});
const start = () =>
  request("POST", "/api/auth/sign-in/social", {
    body: { provider: "oidc", callbackURL: "/", errorCallbackURL: "/sign-in", disableRedirect: true },
  });
const cookies = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((item) => item.split(";")[0])
    .join("; ");
const me = (cookie: string) => request("GET", "/api/v1/me", { headers: { cookie } });
async function pending() {
  const result = await start();
  expect(result.status).toBe(200);
  const url = new URL(result.body.url);
  const params = url.searchParams;
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("nonce")).toBeTruthy();
  const path =
    "/api/auth/callback/oidc?" + new URLSearchParams({ state: params.get("state")!, code: "fixture" });
  return async () => {
    nonce = params.get("nonce")!;
    const callback = await request("GET", path, { headers: { cookie: cookies(result.headers) } });
    return cookies(callback.headers);
  };
}
const login = async () => me(await (await pending())());
async function staff(args: string[], input?: unknown, status = 0) {
  let out = "",
    error = "";
  const code = await runCli(["staff", ...args], {
    readStdin: async () => JSON.stringify(input),
    out: (value) => void (out += value),
    err: (value) => void (error += value),
  });
  expect(code, error).toBe(status);
  return (out ? JSON.parse(out) : {}) as { review: string; revision: string };
}
async function apply(input: unknown) {
  const { review } = await staff(["plan"], input);
  return staff(["apply", "--review", review], input);
}
const policy = () => ({ issuer, clientId: "helpdesk", mode: "local", maxAgeSeconds: 120 });
const groupPolicy = (source = "id_token") => ({ ...policy(), mode: "oidc", source });
const initial = () => ({ policy: groupPolicy(), assignments: [{ email, subject }] });
function configure(value: string) {
  vi.stubEnv("OIDC_ISSUER", value);
  resetConfigForTests();
  resetAuthForTests();
}

describe("staff sign-in and provider migration", () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    issuer = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
    vi.unstubAllEnvs();
    resetConfigForTests();
    resetAuthForTests();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.stubEnv("DIRECTORY", "oidc");
    vi.stubEnv("GROUP_SUPERADMINS", groups[0]);
    vi.stubEnv("SUPERADMIN_EMAILS", email);
    configure(issuer);
    overrides = {};
    profile = { sub: subject, groups };
    badSignature = false;
  });
  it("starts locked, never provisions on login, and ignores a recycled email even for a group admin", async () => {
    expect((await start()).status).toBe(403);
    const input = initial();
    const { review } = await staff(["plan"], input);
    expect(await getDb().$count(users)).toBe(0);
    await staff(["plan"], { ...input, assignments: [{ email, subject, role: "superadmin" }] }, 1);
    await staff(["plan"], { ...input, policy: policy() }, 1);
    await staff(
      ["apply", "--review", review],
      { ...input, assignments: [{ email, subject: "different" }] },
      1,
    );
    await apply(input);
    overrides = { sub: "another" };
    expect((await login()).status).toBe(401);
    expect(await getDb().$count(users)).toBe(1);
    overrides = { email: "changed@example.org", email_verified: false };
    expect((await login()).body.email).toBe(email);
    const [account] = await getDb().select().from(accounts);
    expect(account).toMatchObject({ idToken: null, accessToken: null, refreshToken: null });
    expect(
      (
        await request("POST", "/api/auth/sign-in/social", {
          body: { provider: "oidc", idToken: { token: "fixture" } },
        })
      ).status,
    ).toBe(400);
  });
  it("requires a fresh reviewed subject for the switcher, independent of sessions", async () => {
    await apply(initial());
    const identity = { issuer, subject };
    expect(await switchAccess(identity)).toBeNull();
    const user = (await login()).body;
    await getDb().delete(sessions);
    expect(await switchIdentity(user.id)).toEqual(identity);
    expect(await switchAccess(identity)).toBe("superadmin");
    expect(await switchAccess({ issuer, subject: email })).toBeNull();
    expect(await switchAccess({ issuer: issuer + "/other", subject })).toBeNull();
    await getDb()
      .update(users)
      .set({ roleCheckedAt: new Date(0) })
      .where(eq(users.id, user.id));
    expect(await switchAccess(identity)).toBeNull();
    expect(await switchIdentity(user.id)).toBeNull();
  });
  it("enforces signed token, issuer, audience, party, nonce, issue time and expiry", async () => {
    await apply(initial());
    const now = Math.floor(Date.now() / 1000);
    for (const claims of [
      { iss: issuer + "/other" },
      { aud: "other" },
      { aud: ["helpdesk", "other"] },
      { azp: "other" },
      { nonce: "other" },
      { iat: now - 121 },
      { iat: now + 600 },
      { exp: now - 1 },
    ]) {
      overrides = claims;
      expect((await login()).status, JSON.stringify(claims)).toBe(401);
    }
    overrides = {};
    badSignature = true;
    expect((await login()).status).toBe(401);
    expect(await getDb().$count(sessions)).toBe(0);
  });
  it("uses only the selected directory source, revokes sessions on removal and requires fresh sign-in", async () => {
    await apply({ ...initial(), policy: groupPolicy("userinfo") });
    const iat = Math.floor(Date.now() / 1000) - 30;
    overrides = { iat, groups: [] };
    const first = await (await pending())();
    expect((await me(first)).status).toBe(200);
    const [session] = await getDb().select().from(sessions);
    expect(session?.expiresAt.getTime()).toBe((iat + 120) * 1000);
    overrides = {};
    for (const value of [
      null,
      { sub: "another", groups },
      { sub: subject, groups: [...groups, 4] },
      { sub: subject, groups: [] },
    ]) {
      profile = value;
      expect((await login()).status).toBe(401);
      expect((await me(first)).status).toBe(401);
    }
    profile = { sub: subject, groups };
    const cookie = await (await pending())();
    expect((await me(cookie)).status).toBe(200);
    vi.stubEnv("GROUP_SUPERADMINS", "-");
    configure(issuer);
    expect((await me(cookie)).status).toBe(401);
    expect((await start()).status).toBe(403);
  });
  it("accepts local administrators only by explicit assignment and honors offboarding through rollback", async () => {
    vi.stubEnv("DIRECTORY", "local");
    configure(issuer);
    const admin = await createUser("superadmin", { email });
    const other = await createUser(null);
    const original = { policy: policy(), assignments: [{ userId: admin.id, role: "superadmin", subject }] };
    await staff(
      ["plan"],
      {
        ...original,
        assignments: [...original.assignments, { userId: other.id, role: "requester", subject: "other" }],
      },
      1,
    );
    await apply(original);
    expect(await switchAccess({ issuer, subject })).toBe("superadmin");
    overrides = { groups: [] };
    const first = await (await pending())();
    expect((await me(first)).body.id).toBe(admin.id);
    const retained = { userId: other.id, role: "requester", subject: "other", enable: true };
    await apply({ ...original, assignments: [...original.assignments, retained] });
    const { revision } = await apply({ policy: policy(), assignments: [retained], unassigned: [admin.id] });
    expect((await me(first)).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect(await switchAccess({ issuer, subject })).toBeNull();
    expect(await switchAccess({ issuer, subject: "other" })).toBe("user");
    await staff(["rollback", "--revision", revision]);
    expect((await login()).status).toBe(401);
    overrides = { sub: "other", groups: [] };
    const cookie = await (await pending())();
    expect((await me(cookie)).body).toMatchObject({ id: other.id, role: "requester" });
    expect((await request("GET", "/api/v1/users", { headers: { cookie } })).status).toBe(403);
    await apply({ policy: policy(), assignments: [{ ...retained, role: "operator" }] });
    expect((await me(cookie)).status).toBe(401);
    expect((await login()).body.role).toBe("operator");
    await apply({ policy: policy(), assignments: [], unassigned: [other.id] });
    expect((await login()).status).toBe(401);
  });
  it("preserves user IDs and audit ownership on replacement, invalidates old callbacks and restores the former issuer", async () => {
    vi.stubEnv("DIRECTORY", "local");
    configure(issuer);
    const admin = await createUser("superadmin", { email });
    await getDb().insert(auditLog).values({
      actorUserId: admin.id,
      actorEmail: email,
      action: "existing",
      entityType: "user",
      summary: "Existing entry",
    });
    await getDb().insert(tickets).values({
      title: "Assigned ticket",
      source: "staff",
      assigneeId: admin.id,
      requesterId: admin.id,
      createdById: admin.id,
    });
    const old = { policy: policy(), assignments: [{ userId: admin.id, role: "superadmin", subject }] };
    await apply(old);
    const stale = await pending();
    const cookie = await (await pending())();
    const destination = issuer + "/next";
    configure(destination);
    expect((await me(cookie)).status).toBe(401);
    const { revision } = await apply({
      policy: { ...policy(), issuer: destination },
      assignments: [{ userId: admin.id, role: "superadmin", subject: "next" }],
    });
    expect(await getDb().$count(sessions)).toBe(0);
    await staff(["rollback", "--revision", revision], undefined, 1);
    configure(issuer);
    await staff(["rollback", "--revision", revision]);
    expect((await me(await stale())).status).toBe(401);
    expect((await login()).body.id).toBe(admin.id);
    expect(await getDb().$count(auditLog, eq(auditLog.actorUserId, admin.id))).toBe(1);
    expect(await getDb().$count(auditLog, eq(auditLog.action, "staff.rollback"))).toBe(1);
    expect((await getDb().select().from(tickets))[0]).toMatchObject({
      assigneeId: admin.id,
      requesterId: admin.id,
      createdById: admin.id,
    });
  });
  it("rejects collisions and stale reviews while allowing verified distinct issuers to use the same subject", async () => {
    vi.stubEnv("DIRECTORY", "local");
    configure(issuer);
    const a = await createUser("superadmin", { email });
    const b = await createUser("operator");
    await getDb().insert(accounts).values({ providerId: "oidc", userId: a.id, accountId: subject });
    const plan = {
      policy: policy(),
      assignments: [
        { userId: a.id, role: "superadmin", subject: "new" },
        { userId: b.id, role: "operator", subject },
      ],
    };
    await staff(["plan"], plan, 1);
    await staff(["plan"], { ...plan, legacyIssuer: issuer }, 1);
    const legacyIssuer = issuer + "/old";
    const first = { ...plan, legacyIssuer };
    const { review } = await staff(["plan"], first);
    await getDb().update(users).set({ email: "updated@example.org" }).where(eq(users.id, b.id));
    await staff(["apply", "--review", review], first, 1);
    await apply(first);
    expect((await login()).body.id).toBe(b.id);
    await staff(["plan"], first, 1);
    configure(legacyIssuer);
    await staff(["plan"], { ...plan, policy: { ...plan.policy, issuer: legacyIssuer } }, 1);
  });
});
