import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type TestContext } from "vitest";
import { expiredSwitchGroups, switchAccess, switchIdentity } from "../switch-access";
import { createApp } from "../http/app";
import { runCli } from "../cli/main";
import { config, resetConfigForTests } from "../config";
import { getDb } from "../db/client";
import { accounts, auditLog, sessions, tickets, users } from "../db/schema";
import { createUser, request, resetDatabase } from "../test/helpers";
import { resetAuthForTests } from "./auth";
import { confirmNative } from "./native-sign-in";

// Run the actual Better Auth callback with a local, signed provider. Its
// answers are deliberately independent of the administrator's contact email.
let issuer: string;
let nonce: string;
let overrides: Record<string, unknown>;
let profile: Record<string, unknown> | null;
let badSignature: boolean;
let statusOverride: Record<string, unknown> | null;
let checkedSid: string | undefined;
const email = "admin@example.org";
const subject = "mapped";
const groups = ["/helpdesk/superadmins"];
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
// The provider's algorithm: RS256 today, ES256 is accepted too, RS384 is not.
let alg: "RS256" | "ES256" | "RS384" = "RS256";
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
let rotatedKid: string | undefined;
const rotatedRsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const signingKid = () => rotatedKid ?? (alg === "RS256" ? "fixture" : alg);
const signature = (data: string) =>
  alg === "ES256"
    ? sign("sha256", Buffer.from(data), { key: ec.privateKey, dsaEncoding: "ieee-p1363" })
    : sign(
        alg === "RS384" ? "sha384" : "sha256",
        Buffer.from(data),
        (rotatedKid ? rotatedRsa : rsa).privateKey,
      );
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
      end_session_endpoint: issuer + "/logout",
      id_token_signing_alg_values_supported: ["RS256", "ES256", "RS384"],
    });
  else if (req.url === "/keys")
    reply({
      keys: [
        ...(rotatedKid
          ? [{ ...rotatedRsa.publicKey.export({ format: "jwk" }), kid: rotatedKid, alg: "RS256" }]
          : []),
        { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256" },
        { ...rsa.publicKey.export({ format: "jwk" }), kid: "RS384", alg: "RS384" },
        { ...ec.publicKey.export({ format: "jwk" }), kid: "ES256", alg: "ES256" },
      ],
    });
  else if (req.url === "/userinfo" && profile) reply(profile);
  else if (req.url === "/native/status") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const input = JSON.parse(body);
      checkedSid = input.sid;
      if (
        statusOverride === null ||
        input.client_id !== "helpdesk" ||
        !input.client_secret ||
        req.method !== "POST"
      ) {
        res.statusCode = 503;
        return reply({});
      }
      reply({
        active: true,
        protected: true,
        sub: input.sub,
        groups: overrides.groups ?? groups,
        revision: overrides.mg_rev,
        ...statusOverride,
      });
    });
  } else if (req.url === "/token") {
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
    const data = encode({ alg, kid: signingKid(), typ: "JWT" }) + "." + encode(payload);
    const signed = signature(data);
    if (badSignature) signed.fill(0);
    reply({
      access_token: "fixture",
      refresh_token: "fixture-refresh",
      token_type: "Bearer",
      id_token: data + "." + signed.toString("base64url"),
      expires_in: 300,
    });
  } else {
    res.statusCode = 503;
    reply({});
  }
});
const start = () =>
  request("POST", "/api/auth/sign-in/social", {
    headers: { origin: config().APP_URL },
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
  if (config().IAM_BUNDLED) expect(params.get("scope")).toBe("openid profile email");
  const path =
    "/api/auth/callback/oidc?" + new URLSearchParams({ state: params.get("state")!, code: "fixture" });
  return async (expectedError?: string) => {
    nonce = params.get("nonce")!;
    const callback = await request("GET", path, {
      headers: { origin: config().APP_URL, cookie: cookies(result.headers) },
    });
    if (expectedError) {
      expect(callback.status).toBe(302);
      expect(new URL(callback.headers.get("location")!, config().APP_URL).searchParams.get("error")).toBe(
        expectedError,
      );
    }
    return cookies(callback.headers);
  };
}
const logout = (fields: Record<string, unknown>, typ = "logout+jwt") => {
  const iat = Math.floor(Date.now() / 1000);
  const payload = {
    iss: issuer,
    aud: "helpdesk",
    iat,
    exp: iat + 120,
    jti: "event-1",
    sub: subject,
    events: { "http://schemas.openid.net/event/backchannel-logout": {} },
    ...fields,
  };
  const data = encode({ alg, typ, kid: signingKid() }) + "." + encode(payload);
  const body = new URLSearchParams({ logout_token: data + "." + signature(data).toString("base64url") });
  return createApp().request("/api/auth/backchannel-logout", { method: "POST", body });
};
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
    alg = "RS256";
  });
  it("ends the external login with this browser's hint and the registered return address", async () => {
    await apply(initial());
    overrides = { sid: "first" };
    const first = await (await pending())();
    overrides = { sid: "second" };
    const second = await (await pending())();
    const result = await request("POST", "/api/auth/sign-out", { headers: { cookie: first }, body: {} });
    expect(result.status).toBe(200);
    expect(result.headers.has("location")).toBe(false);
    const url = new URL(result.body.url);
    expect(url.origin + url.pathname).toBe(issuer + "/logout");
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(config().APP_URL + "/");
    const hint = url.searchParams.get("id_token_hint")!;
    expect(JSON.parse(Buffer.from(hint.split(".")[1]!, "base64url").toString())).toMatchObject({
      sid: "first",
    });
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
  });

  it("distinguishes an expired callback from a verified subject without access", async () => {
    await apply(initial());
    overrides = { sub: "unassigned" };
    const finish = await pending();
    expect((await me(await finish("access_denied"))).status).toBe(401);
    expect((await me(await finish("state_mismatch"))).status).toBe(401);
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
    expect(await expiredSwitchGroups(identity)).toContain("/helpdesk/superadmins");
    expect(await expiredSwitchGroups({ ...identity, issuer: issuer + "/other" })).toEqual([]);
    overrides = { groups: [] };
    expect((await login()).status).toBe(401);
    expect(await expiredSwitchGroups(identity)).toEqual([]);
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
  describe("native IAM", () => {
    const initialNative = () => ({
      policy: { ...groupPolicy(), native: true },
      assignments: [{ email, name: "Admin", subject, role: "superadmin" }],
    });
    beforeEach(async () => {
      vi.stubEnv("IAM_NATIVE", "1");
      vi.stubEnv("GROUP_OPERATORS", "helpdesk-operators");
      vi.stubEnv("GROUP_REQUESTERS", "helpdesk-requesters");
      configure(issuer);
      statusOverride = {};
      checkedSid = undefined;
      overrides = {
        sid: "browser-1",
        mg_rev: "v1",
        auth_time: Math.floor(Date.now() / 1000),
        mg_protected: true,
        name: "Staff",
      };
      await apply(initialNative());
    });
    it("separates IAM downtime, an expired callback and a denied session", async () => {
      statusOverride = null;
      const finish = await pending();
      expect((await me(await finish("unavailable"))).status).toBe(401);
      expect((await me(await finish("expired"))).status).toBe(401);
      statusOverride = { active: false };
      expect((await me(await (await pending())("access_denied"))).status).toBe(401);
    });
    it("signs in and out when IAM signs with another accepted algorithm, and refuses others", async () => {
      alg = "ES256";
      const cookie = await (await pending())();
      expect((await me(cookie)).status).toBe(200);
      alg = "RS384";
      expect((await me(await (await pending())())).status).toBe(401);
      expect((await logout({ sid: "browser-1" })).status).toBe(400);
      alg = "ES256";
      expect((await logout({ sid: "browser-1" })).status).toBe(200);
      expect((await me(cookie)).status).toBe(401);
    });
    it("reports expired authentication without creating a session", async () => {
      overrides.auth_time = Math.floor(Date.now() / 1000) - 43200;
      expect((await me(await (await pending())("expired"))).status).toBe(401);
    });
    it("pins the reviewed mode and ordinary group rules and requires a separate admin mapping", async () => {
      const [person] = await getDb().select().from(users);
      const admin = { userId: person!.id, subject, role: "superadmin" };
      const input = { policy: initialNative().policy, assignments: [admin] };
      expect(await staff(["status"])).toMatchObject({
        people: [{ subject, assignedRole: "superadmin", role: null }],
      });
      for (const invalid of [
        { ...input.policy, maxAgeSeconds: 601 },
        { ...input.policy, source: "userinfo" },
        groupPolicy(),
      ]) {
        await staff(["plan"], { ...input, policy: invalid }, 1);
      }
      await staff(["plan"], { ...input, assignments: [{ userId: person!.id, subject }] }, 1);
      await staff(
        ["plan"],
        {
          ...input,
          assignments: [admin, { email: "staff@example.org", subject: "staff", role: "operator" }],
        },
        1,
      );
      vi.stubEnv("GROUP_OPERATORS", "another");
      configure(issuer);
      expect((await start()).status).toBe(403);
      vi.stubEnv("IAM_NATIVE", "0");
      configure(issuer);
      expect((await start()).status).toBe(403);
      await staff(["plan"], { policy: groupPolicy(), assignments: [{ userId: person!.id, subject }] }, 1);
    });
    it("binds protected administrators to reviewed subjects, keeps provider tokens private and signs out through IAM", async () => {
      const cookie = await (await pending())();
      const user = await me(cookie);
      expect(user.body).toMatchObject({ role: "superadmin", email });
      expect(checkedSid).toBe("browser-1");
      const [session] = await getDb().select().from(sessions);
      expect(session?.expiresAt.getTime()).toBe((Number(overrides.auth_time) + 43200) * 1000);
      expect(session?.nativeLogoutUrl).not.toContain("id_token_hint");
      expect(session?.nativeLogoutUrl).not.toContain(issuer);
      const [account] = await getDb().select().from(accounts);
      expect(account).toMatchObject({ idToken: null, refreshToken: null, accessToken: null });
      const result = await request("POST", "/api/auth/sign-out", { headers: { cookie }, body: {} });
      expect(result.status).toBe(200);
      const url = new URL(result.body.url);
      expect(url.origin + url.pathname).toBe(issuer + "/logout");
      expect(url.searchParams.get("id_token_hint")).toBeTruthy();
      expect(url.searchParams.get("post_logout_redirect_uri")).toBe("http://localhost:3000/sign-in");
      expect((await me(cookie)).status).toBe(401);
    });
    it("rejects foreign redirects, invalid signatures and a second use of the callback", async () => {
      const redirected = await request("POST", "/api/auth/sign-in/social", {
        body: { provider: "oidc", callbackURL: "https://other.example.org" },
      });
      expect(redirected.status).toBe(403);
      badSignature = true;
      expect((await login()).status).toBe(401);
      badSignature = false;
      const callback = await pending();
      const cookie = await callback();
      expect((await me(cookie)).status).toBe(200);
      expect((await me(await callback())).status).toBe(401);
      expect((await request("GET", "/api/v1/directory", { headers: { cookie } })).body).toMatchObject({
        native: true,
        groups: { operator: "helpdesk-operators", admin: null, superadmin: null },
      });
    });
    it("requires a protected subject, fresh session ID and current grant revision", async () => {
      const initialClaims = overrides;
      for (const changes of [
        { mg_protected: false },
        { mg_protected: undefined },
        { mg_rev: "" },
        { sid: undefined },
        { auth_time: undefined },
        { nonce: "wrong" },
      ]) {
        overrides = { ...initialClaims, ...changes };
        expect((await login()).status).toBe(401);
      }
      overrides = initialClaims;
      for (const invalid of [
        { protected: false },
        { protected: undefined },
        { active: false },
        { sub: "unrelated" },
        { revision: "v2" },
        { groups: [] },
        null,
      ]) {
        statusOverride = invalid;
        expect((await login()).status).toBe(401);
      }
      expect(await getDb().$count(sessions)).toBe(0);
    });

    it("limits just-in-time creation to ordinary exact group matches and isolates requests", async () => {
      const admin = (await login()).body;
      overrides = { ...overrides, sub: "new-person", groups: ["helpdesk-operators"] };
      expect((await login()).status).toBe(401); // existing email
      overrides = {
        ...overrides,
        email: "new@example.org",
        groups: [...groups, "helpdesk-operators/subgroup"],
      };
      expect((await login()).status).toBe(401);
      expect(await getDb().$count(users)).toBe(1);
      overrides.groups = [...groups, "helpdesk-requesters"];
      const cookie = await (await pending())();
      const person = (await me(cookie)).body;
      expect(person).toMatchObject({ email: overrides.email, role: "requester" });
      const get = (path: string) => request("GET", "/api/v1/" + path, { headers: { cookie } });
      expect((await get("tickets")).status).toBe(403);
      const [own, other] = await getDb()
        .insert(tickets)
        .values(
          [person.id, admin.id].map((requesterId) => ({
            title: "Private",
            source: "staff",
            requesterId,
            createdById: admin.id,
          })),
        )
        .returning();
      expect((await get("requests/" + own!.number)).status).toBe(200);
      expect((await get("requests/" + other!.number)).status).toBe(404);

      overrides.groups = ["helpdesk-operators", ...groups];
      overrides.mg_rev = "v2";
      expect((await login()).body).toMatchObject({ id: person.id, role: "operator" });
      expect((await me(cookie)).status).toBe(401);
      expect(await getDb().$count(users)).toBe(2);

      // A removed subject is reserved even when it comes back with a new email.
      await apply({
        ...initialNative(),
        assignments: [{ subject, userId: admin.id, role: "superadmin" }],
        unassigned: [person.id],
      });
      overrides.email = "changed@example.org";
      expect((await login()).status).toBe(401);
      expect(await getDb().$count(users)).toBe(2);
      expect(await getDb().$count(tickets)).toBe(2);
    });

    it("rechecks the session and switcher independently, and never extends a failed check", async () => {
      const cookie = await (await pending())();
      const identity = { issuer, subject };
      const db = getDb();
      const stale = new Date(0);
      await db.update(sessions).set({ nativeValidUntil: stale, createdAt: stale });
      await db.update(users).set({ roleCheckedAt: stale });
      statusOverride = null;
      expect((await me(cookie)).status).toBe(401);
      expect(await switchAccess(identity)).toBeNull();
      const [session] = await db.select().from(sessions);
      expect(session?.nativeValidUntil).toEqual(stale);
      statusOverride = {};
      expect(await switchAccess(identity)).toBe("superadmin");
      expect(checkedSid).toBeUndefined();
      statusOverride = { active: false };
      expect((await me(cookie)).status).toBe(401);
      expect(checkedSid).toBe("browser-1");
      statusOverride = {};
      expect((await me(cookie)).status).toBe(200);
      const [refreshed] = await db.select().from(sessions);
      expect(refreshed?.expiresAt).toEqual(session?.expiresAt);
      expect(refreshed?.nativeValidUntil?.getTime()).toBeLessThanOrEqual(Date.now() + 120000);
      await db.update(sessions).set({ nativeValidUntil: stale });
      for (const changed of [{ groups: [] }, { protected: false }, { revision: "v2" }]) {
        statusOverride = changed;
        expect((await me(cookie)).status).toBe(401);
      }
    });

    it("requires a same-person verification within five minutes for sensitive changes", async () => {
      overrides.auth_time = Math.floor(Date.now() / 1000) - 301;
      const cookie = await (await pending())();
      const change = (cookie: string) =>
        request("POST", "/api/v1/updates/channel", { headers: { cookie }, body: {} });
      expect((await change(cookie)).body.error.code).toBe("reauth_required");
      expect(
        (await request("POST", "/api/v1/tickets/1/identity-requests", { headers: { cookie }, body: {} })).body
          .error.code,
      ).toBe("reauth_required");
      const verify = async () => {
        const result = await createApp().request("/api/auth/sign-in/social", {
          method: "POST",
          headers: { origin: "http://localhost:3000", cookie },
          body: new URLSearchParams({ provider: "oidc", fresh: "1" }),
        });
        expect(result.status).toBe(302);
        const params = new URL(result.headers.get("location")!).searchParams;
        expect(params.get("prompt")).toBe("login");
        expect(params.get("max_age")).toBe("0");
        nonce = params.get("nonce")!;
        const path =
          "/api/auth/callback/oidc?" + new URLSearchParams({ state: params.get("state")!, code: "fixture" });
        return cookies(
          (await request("GET", path, { headers: { cookie: cookies(result.headers) } })).headers,
        );
      };
      expect((await me(await verify())).status).toBe(401);
      overrides.auth_time = Math.floor(Date.now() / 1000);
      const admin = overrides;
      overrides = { ...admin, sub: "other", email: "other@example.org", groups: ["helpdesk-operators"] };
      expect((await me(await verify())).status).toBe(401);
      overrides = admin;
      const fresh = await verify();
      expect((await me(fresh)).status).toBe(200);
      expect((await change(fresh)).status).not.toBe(403);
    });

    it("ends the right session after IAM changes its signing key", async ({ onTestFinished }) => {
      const first = await (await pending())();
      overrides.sid = "browser-2";
      const second = await (await pending())();
      expect((await logout({ sid: "other" })).status).toBe(200); // loads the keys
      rotatedKid = "rotated";
      onTestFinished(() => {
        rotatedKid = undefined;
        vi.useRealTimers();
      });
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
      expect((await logout({ sid: "browser-1", jti: "rotated" })).status).toBe(200);
      expect((await me(first)).status).toBe(401);
      expect((await me(second)).status).toBe(200);
    });
    it("does not ask IAM for its metadata again on every forged logout", async ({ onTestFinished }) => {
      const read = vi.spyOn(globalThis, "fetch");
      onTestFinished(() => read.mockRestore());
      const discoveries = () =>
        read.mock.calls.filter(([input]) => String(input).includes("/.well-known/")).length;
      const app = createApp();
      const forged = async () =>
        app.request("/api/auth/backchannel-logout", {
          method: "POST",
          body: new URLSearchParams({
            logout_token: `${encode({ alg, typ: "logout+jwt", kid: "fixture" })}.${encode({ iss: issuer, aud: "helpdesk" })}.AAAA`,
          }),
        });
      for (const answer of await Promise.all(Array.from({ length: 20 }, forged)))
        expect(answer.status).toBe(400);
      expect((await forged()).status).toBe(400);
      expect(discoveries()).toBeLessThanOrEqual(1);
      expect((await logout({ jti: "after-forged" })).status).toBe(200);

      // Later, IAM is down for one lookup. That failure is not kept.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
      onTestFinished(() => void vi.useRealTimers());
      read.mockRejectedValueOnce(new Error("offline"));
      expect((await logout({ jti: "during-outage" })).status).toBe(400);
      expect((await logout({ jti: "during-outage" })).status).toBe(200);

      // A real event that shares the failing lookup of forged ones still counts,
      // and they don't all look again.
      vi.setSystemTime(Date.now() + 6 * 60_000);
      const before = discoveries();
      read.mockRejectedValueOnce(new Error("offline"));
      const [, real] = await Promise.all([
        forged(),
        logout({ jti: "shared" }),
        ...Array.from({ length: 10 }, forged),
      ]);
      expect(real!.status).toBe(200);
      expect(discoveries() - before).toBe(2);
    });
    it("verifies signed logout, limits browser sign-out by sid and invalidates all access on sub-only events", async () => {
      const a = await (await pending())();
      overrides.sid = "browser-2";
      const b = await (await pending())();
      for (const invalid of [
        { nonce: "no" },
        { iss: "other" },
        { aud: "other" },
        { events: {} },
        { exp: 1 },
        { exp: undefined },
        { iat: undefined },
        { jti: undefined },
        { sub: undefined },
        { sid: "" },
      ])
        expect((await logout(invalid)).status).toBe(400);
      expect((await logout({}, "JWT")).status).toBe(400);
      expect((await me(a)).status).toBe(200);
      expect((await logout({ sid: "browser-1" })).status).toBe(200);
      expect((await me(a)).status).toBe(401);
      expect((await me(b)).status).toBe(200);
      expect((await logout({})).status).toBe(200); // same jti, no duplicate effect
      expect((await me(b)).status).toBe(200);
      const identity = { issuer, subject };
      expect(await switchAccess(identity)).toBe("superadmin");
      expect((await logout({ jti: "event-2" })).status).toBe(200);
      expect((await me(b)).status).toBe(401);
      expect(await switchAccess(identity)).toBeNull();
      expect(await getDb().$count(auditLog, eq(auditLog.action, "staff.iam_revoked"))).toBe(1);
    });
  });

  it("binds the ZITADEL pilot to IAM's decision on sign-in and renewal", async ({ onTestFinished }) => {
    const provider = "https://login.localhost:8443";
    const origin = "https://iam.localhost:8443";
    const token = "b".repeat(64);
    vi.stubEnv("IAM_NATIVE", "1");
    vi.stubEnv("IAM_ORIGIN", origin);
    vi.stubEnv("IAM_ZITADEL_TOKEN", token);
    vi.stubEnv("APP_URL", "https://helpdesk.localhost:8443");
    vi.stubEnv("GROUP_REQUESTERS", "requesters");
    vi.stubEnv("GROUP_OPERATORS", "operators");
    configure(provider);
    const policy = { ...groupPolicy(), issuer: provider, native: true };
    const { revision } = await apply({
      policy,
      assignments: [
        { email, subject, role: "superadmin" },
        { email: "member@example.invalid", subject: "member" },
      ],
    });
    const db = getDb();
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: provider, sub: subject, sid: "browser", auth_time: now, iat: now, exp: now + 60 };
    const signIn = (extra = {}) =>
      db.transaction((tx) => confirmNative(tx, revision, { ...claims, ...extra }));
    const answer = {
      issuer: provider,
      client_id: "helpdesk",
      sub: subject,
      active: true,
      protected: true,
      groups: [],
      revision: "approved",
    };
    const read = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(answer));
    onTestFinished(() => read.mockRestore());
    const admin = await signIn();
    expect(admin?.role).toBe("superadmin");
    const [url, options] = read.mock.calls[0]!;
    expect(url).toBe(origin + "/pilot/status");
    expect(options).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      issuer: provider,
      client_id: "helpdesk",
      sub: subject,
      sid: "browser",
    });
    for (const invalid of [
      { active: false },
      { issuer: "https://other.invalid" },
      { client_id: "other" },
      { sub: "member" },
      { protected: undefined },
      { protected: false },
      { groups: "operators" },
      { revision: "" },
    ]) {
      read.mockResolvedValueOnce(Response.json({ ...answer, ...invalid }));
      expect(await signIn({ mg_protected: true })).toBeNull();
    }
    read.mockResolvedValueOnce(
      Response.json({ ...answer, sub: "member", protected: false, groups: ["requesters"] }),
    );
    const member = await signIn({ sub: "member", groups: ["operators"], mg_rev: "forged" });
    expect(member).toMatchObject({ role: "requester", native: { mg_rev: "approved" } });
    await db.update(users).set({ roleCheckedAt: new Date(0) });
    const identity = { issuer: provider, subject };
    read.mockRejectedValueOnce(new Error("offline"));
    expect(await switchAccess(identity)).toBeNull();
    read.mockResolvedValueOnce(Response.json({ ...answer, revision: "changed" }));
    expect(await switchAccess(identity)).toBeNull();
    read.mockResolvedValueOnce(Response.json(answer));
    expect(await switchAccess(identity)).toBe("superadmin");
    expect(JSON.parse(String(read.mock.lastCall?.[1]?.body))).toEqual({
      issuer: provider,
      client_id: "helpdesk",
      sub: subject,
    });
    vi.stubEnv("IAM_ORIGIN", "");
    vi.stubEnv("IAM_ZITADEL_TOKEN", "");
    configure(provider);
    expect(await switchAccess(identity)).toBeNull();
    await staff(
      ["plan"],
      {
        policy,
        assignments: [
          { userId: admin!.userId, subject, role: "superadmin" },
          { userId: member!.userId, subject: "member" },
        ],
      },
      1,
    );
  });

  describe("bundled ZITADEL", () => {
    const provider = "https://login.example.org";
    const origin = "https://iam.example.org";
    const app = "https://helpdesk.example.org";
    const token = "b".repeat(64);
    const admin = { email, subject: "123", role: "superadmin" };
    const mapping = () => ({
      policy: { ...groupPolicy(), issuer: provider, native: true },
      assignments: [admin],
    });
    beforeEach(({ onTestFinished }) => {
      vi.stubEnv("IAM_BUNDLED", "1");
      vi.stubEnv("IAM_NATIVE", "1");
      vi.stubEnv("IAM_ORIGIN", origin);
      vi.stubEnv("IAM_ZITADEL_TOKEN", token);
      vi.stubEnv("APP_URL", app);
      vi.stubEnv("GROUP_REQUESTERS", "requesters");
      vi.stubEnv("GROUP_OPERATORS", "operators");
      configure(provider);
      onTestFinished(() => {
        vi.unstubAllEnvs();
        resetAuthForTests();
        resetConfigForTests();
      });
    });
    it("pins the client and three reviewed origins from first setup", async () => {
      await staff(["plan"], { ...mapping(), assignments: [{ ...admin, subject: "invalid" }] }, 1);
      const legacy = await createUser("superadmin");
      await staff(
        ["plan"],
        { ...mapping(), assignments: [{ userId: legacy.id, subject: admin.subject, role: admin.role }] },
        1,
      );
      await resetDatabase();
      const { review } = await staff(["plan"], mapping());
      vi.stubEnv("IAM_ORIGIN", "https://other.example.org");
      configure(provider);
      await staff(["apply", "--review", review], mapping(), 1);
      vi.stubEnv("IAM_ORIGIN", origin);
      configure(provider);
      await apply(mapping());
      const [person] = await getDb().select().from(users);
      const update = {
        policy: mapping().policy,
        assignments: [{ userId: person!.id, subject: admin.subject, role: admin.role }],
      };
      await staff(["plan"], update);
      for (const field of ["IAM_ORIGIN", "APP_URL", "OIDC_CLIENT_ID", "OIDC_ISSUER"]) {
        const previous = process.env[field]!;
        vi.stubEnv(field, "https://other.example.org");
        resetConfigForTests();
        expect(await staff(["status"])).toMatchObject({ configured: false });
        await staff(
          ["plan"],
          {
            ...update,
            policy: { ...update.policy, issuer: config().OIDC_ISSUER, clientId: config().OIDC_CLIENT_ID },
          },
          1,
        );
        vi.stubEnv(field, previous);
      }
      vi.stubEnv("IAM_BUNDLED", "0");
      vi.stubEnv("IAM_ORIGIN", "");
      vi.stubEnv("IAM_ZITADEL_TOKEN", "");
      configure(provider);
      await staff(["plan"], update, 1);
      expect(await staff(["status"])).toMatchObject({ configured: false });
    });

    function bundledLogin(onTestFinished: TestContext["onTestFinished"]) {
      const answer = {
        issuer: provider,
        client_id: "helpdesk",
        active: true,
        protected: true,
        groups: [],
        revision: "123:2",
        sub: admin.subject,
      };
      let status: Record<string, unknown> | null = answer;
      // Keep discovery, signed tokens and JWKS on the same local test provider.
      const local = issuer;
      issuer = provider;
      const fetchLocal = globalThis.fetch;
      const requests: RequestInit[] = [];
      const read = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.startsWith(provider + "/")) return fetchLocal(local + url.slice(provider.length), init);
        if (url !== origin + "/api/v1/bundled/status" || !init) throw new Error("Unexpected request");
        requests.push(init);
        if (status === null) throw new Error("offline");
        return Response.json(status);
      });
      onTestFinished(() => {
        issuer = local;
        read.mockRestore();
      });

      return {
        answer,
        requests,
        setStatus: (value: typeof status) => {
          status = value;
        },
      };
    }

    it("uses the full IAM access group revision for requester sign-in and renewal", async ({
      onTestFinished,
    }) => {
      vi.stubEnv("GROUP_REQUESTERS", "helpdesk-requesters");
      configure(provider);
      await apply(mapping());
      const { answer, setStatus } = bundledLogin(onTestFinished);
      const db = getDb();
      const sub = "246";
      const rule = "rule:27:0:" + "b".repeat(32) + ":";
      const approved = { ...answer, sub, groups: ["helpdesk-requesters"], revision: rule };
      overrides = {
        sub,
        sid: "789",
        auth_time: Math.floor(Date.now() / 1000),
        name: "Member",
        email: "member@example.org",
        groups: ["operators"],
      };
      for (const revision of ["rule:27:0:bad:", rule.slice(0, -1), rule + "extra"]) {
        setStatus({ ...approved, revision });
        expect((await login()).status).toBe(401);
      }
      setStatus({ ...approved, groups: [] });
      expect((await login()).status).toBe(401);
      expect(await db.$count(users)).toBe(1);
      setStatus(approved);
      const cookie = await (await pending())();
      const account = (await me(cookie)).body;
      expect(account).toMatchObject({ role: "requester", email: "member@example.org" });
      const identity = { issuer: provider, subject: sub };
      const expire = async () => {
        await db.update(sessions).set({ nativeValidUntil: new Date(0) });
        await db.update(users).set({ roleCheckedAt: new Date(0) });
      };
      await expire();
      expect((await me(cookie)).body.id).toBe(account.id);
      await expire();
      expect(await switchAccess(identity)).toBe("user");
      await expire();
      setStatus({ ...approved, revision: rule + "7" });
      expect((await me(cookie)).status).toBe(401);
      expect(await switchAccess(identity)).toBeNull();
      expect((await login()).body.id).toBe(account.id);
      expect((await me(cookie)).status).toBe(401);
      await expire();
      setStatus({ active: false });
      expect(await switchAccess(identity)).toBeNull();
      expect((await login()).status).toBe(401);
    });

    it("requires a live IAM decision before session creation, renewal and app switching", async ({
      onTestFinished,
    }) => {
      await apply(mapping());
      const { answer, requests, setStatus } = bundledLogin(onTestFinished);
      const db = getDb();
      const now = Math.floor(Date.now() / 1000);
      overrides = {
        sub: admin.subject,
        sid: "456",
        auth_time: now - 120,
        mg_rev: "forged",
        mg_protected: true,
        groups: ["operators"],
      };
      const valid = overrides;
      for (const invalid of [
        { sid: undefined },
        { sid: "invalid" },
        { sub: "invalid" },
        { auth_time: now - 43200 },
      ]) {
        overrides = { ...valid, ...invalid };
        expect((await login()).status).toBe(401);
      }
      overrides = valid;
      badSignature = true;
      expect((await login()).status).toBe(401);
      badSignature = false;
      expect(requests).toHaveLength(0);
      for (const invalid of [
        { issuer: "other" },
        { client_id: "other" },
        { sub: "321" },
        { protected: undefined },
        { protected: false },
        { groups: "operator" },
        { revision: "2" },
      ]) {
        setStatus({ ...answer, ...invalid });
        expect((await login()).status).toBe(401);
      }
      setStatus({ active: false });
      expect((await login()).status).toBe(401);
      setStatus(null);
      expect((await login()).status).toBe(401);
      expect(await db.$count(sessions)).toBe(0);
      setStatus(answer);
      const first = await (await pending())();
      expect((await me(first)).body.role).toBe("superadmin");
      const [person] = await db.select().from(users);
      expect(person).toMatchObject({ nativeGroups: [], nativeRevision: answer.revision });
      expect(requests.at(-1)).toMatchObject({
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { authorization: "Bearer " + token },
      });
      expect(JSON.parse(String(requests.at(-1)?.body))).toEqual({
        issuer: provider,
        client_id: "helpdesk",
        sub: admin.subject,
        sid: "456",
      });
      const [session] = await db.select().from(sessions);
      expect(session?.expiresAt.getTime()).toBe((now - 120 + 43200) * 1000);
      expect(session!.nativeValidUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 120000);
      overrides = { ...valid, sid: "789" };
      const second = await (await pending())();
      const event = {
        iat: Math.floor(Date.now() / 1000) + 3,
        iss: provider,
        sub: admin.subject,
        sid: "456",
        exp: now + 3600,
      };
      for (const invalid of [
        { sid: undefined },
        { sub: "name" },
        { nonce: "n" },
        { aud: "other" },
        { events: { "http://schemas.openid.net/event/backchannel-logout": { a: 1 } } },
        { iat: now - 301 },
        { iat: now + 30 },
      ])
        expect((await logout({ ...event, ...invalid }, "JWT")).status).toBe(400);
      expect((await logout(event, "invalid")).status).toBe(400);
      expect((await logout(event, "JWT")).status).toBe(200);
      expect((await logout(event, "JWT")).status).toBe(200);
      expect((await me(first)).status).toBe(401);
      expect((await me(second)).status).toBe(200);
      await db.update(sessions).set({ nativeValidUntil: new Date(1) });
      setStatus(null);
      expect((await me(second)).status).toBe(401);
      expect(JSON.parse(String(requests.at(-1)?.body)).sid).toBe("789");
      setStatus({ ...answer, revision: "123:3" });
      expect((await me(second)).status).toBe(401);
      await db.update(users).set({ roleCheckedAt: new Date(1) });
      expect(await switchAccess({ issuer: provider, subject: admin.subject })).toBeNull();
      expect(JSON.parse(String(requests.at(-1)?.body))).toEqual({
        issuer: provider,
        client_id: "helpdesk",
        sub: admin.subject,
      });
      expect((await login()).body.role).toBe("superadmin");
      expect((await me(second)).status).toBe(401);
    });
  });
});
