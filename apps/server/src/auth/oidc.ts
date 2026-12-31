import { randomBytes } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";
import * as oidc from "openid-client";
import { and, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config";
import { acceptedAlgorithm } from "../core/signing";
import { decryptSecret, encryptSecret, sha256 } from "../core/crypto";
import { getDb } from "../db/client";
import { sessions, staffRevisions, users, verifications } from "../db/schema";
import { signedOut } from "./native";
import { currentPolicy } from "./policy";
import { confirmNative } from "./native-sign-in";
import { recordProof } from "./sign-in";

const CALLBACK = "/api/auth/callback/oidc";
const STATE_COOKIE = "helpdesk.oidc";
const lifetime = 300;
const cookieOptions = () => ({
  path: "/api/auth",
  httpOnly: true,
  sameSite: "lax" as const,
  secure: config().APP_URL.startsWith("https:"),
});
const pending = z.object({
  revision: z.uuid(),
  verifier: z.string(),
  nonce: z.string(),
  redirect: z.string(),
  freshUserId: z.uuid().optional(),
  silent: z.boolean().optional(),
});

export async function provider() {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = config();
  if (!config().IAM_NATIVE) throw new Error("Native IAM disabled");
  const issuer = new URL(OIDC_ISSUER);
  const local = issuer.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(issuer.hostname);
  const client = await oidc.discovery(issuer, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, undefined, {
    execute: [...(local ? [oidc.allowInsecureRequests] : []), oidc.enableNonRepudiationChecks],
    timeout: 10,
  });
  const metadata = client.serverMetadata();
  if (metadata.issuer !== OIDC_ISSUER || !metadata.jwks_uri) throw new Error("Unexpected provider");
  for (const endpoint of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.jwks_uri,
    metadata.end_session_endpoint,
  ]) {
    const url = endpoint && URL.parse(endpoint);
    if (!url || url.origin !== issuer.origin || url.username || url.password || url.hash)
      throw new Error("Unexpected native endpoint");
  }
  return client;
}

// The browser holds a random binding. The PKCE verifier and nonce never
// leave the server. Consume a pending login once, before exchanging its code.
async function start(callbackURL: string, freshUserId?: string, silent = false) {
  const db = getDb();
  const current = await currentPolicy(db);
  if (!current) return null;
  const { APP_URL, OIDC_SCOPES } = config();
  const redirect = new URL(callbackURL, APP_URL);
  const origin = new URL(APP_URL);
  if (
    redirect.origin !== origin.origin ||
    redirect.protocol !== origin.protocol ||
    redirect.username ||
    redirect.password
  )
    return null;
  const client = await provider();
  const verifier = oidc.randomPKCECodeVerifier();
  const nonce = oidc.randomNonce();
  const state = oidc.randomState();
  const binding = randomBytes(32).toString("base64url");
  const url = oidc.buildAuthorizationUrl(client, {
    redirect_uri: APP_URL + CALLBACK,
    scope: OIDC_SCOPES,
    ...(freshUserId ? { prompt: "login", max_age: "0" } : silent ? { prompt: "none" } : {}),
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
  });
  // Remove abandoned sign-in attempts even on OIDC-only installations.
  await db.delete(verifications).where(lte(verifications.expiresAt, new Date()));
  await db.insert(verifications).values({
    identifier: "staff-oidc:" + sha256(state + "." + binding),
    value: JSON.stringify({
      revision: current.id,
      nonce,
      verifier,
      freshUserId,
      silent,
      redirect: redirect.href,
    }),
    expiresAt: new Date(Date.now() + lifetime * 1000),
  });
  return { binding, url: url.href };
}

async function complete(request: Request, binding: string) {
  const db = getDb();
  const url = new URL(config().APP_URL + CALLBACK);
  url.search = new URL(request.url).search;
  const state = url.searchParams.get("state");
  if (!state || !binding) return "expired" as const;
  const [saved] = await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.identifier, "staff-oidc:" + sha256(state + "." + binding)),
        gt(verifications.expiresAt, new Date()),
      ),
    )
    .returning();
  if (!saved) return "expired" as const;
  const { revision, nonce, verifier, redirect, freshUserId, silent } = pending.parse(JSON.parse(saved.value));
  const current = await currentPolicy(db);
  if (!current || revision !== current.id) return "expired" as const;
  const error = url.searchParams.get("error");
  // Only return to the checked, same-origin destination from this browser's saved attempt.
  if (
    silent &&
    error &&
    ["login_required", "interaction_required", "account_selection_required", "consent_required"].includes(
      error,
    )
  )
    return { signedOut: true, redirect } as const;
  if (error === "access_denied") return "access_denied" as const;
  if (error === "server_error" || error === "temporarily_unavailable") return "unavailable" as const;
  const client = await provider().catch(() => null);
  if (!client) return "unavailable" as const;
  const tokens = await oidc.authorizationCodeGrant(client, url, {
    expectedNonce: nonce,
    expectedState: state,
    pkceCodeVerifier: verifier,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (
    !claims ||
    !tokens.id_token ||
    // The provider names its algorithm in its metadata; IAM may only use an accepted one.
    !acceptedAlgorithm(tokens.id_token) ||
    (((Array.isArray(claims.aud) && claims.aud.length > 1) || claims.azp !== undefined) &&
      claims.azp !== config().OIDC_CLIENT_ID)
  )
    return null;
  const logoutUrl = encryptSecret(
    oidc.buildEndSessionUrl(client, {
      id_token_hint: tokens.id_token,
      post_logout_redirect_uri: config().APP_URL + "/sign-in",
    }).href,
  );
  let failure: "expired" | "unavailable" | "access_denied" = "access_denied";
  const account = await db.transaction((tx) =>
    confirmNative(tx, revision, claims, freshUserId, (reason) => {
      failure = reason;
    }),
  );
  if (!account) return failure;
  return { ...account, revision, redirect, logoutUrl };
}

// Keep Better Auth's own session and cookie implementation. No account
// linking or password fallback. Keep the encrypted logout hint on this browser’s session.
export const staffLogout = {
  id: "staff-logout",
  endpoints: {
    endStaffLogin: createAuthEndpoint(
      "/staff-oidc/sign-out",
      { method: "POST", requireHeaders: true },
      async (ctx) => {
        const token = await ctx.getSignedCookie(
          ctx.context.authCookies.sessionToken.name,
          ctx.context.secret,
        );
        const [ended] = token
          ? await getDb()
              .delete(sessions)
              .where(eq(sessions.token, token))
              .returning({ logout: sessions.nativeLogoutUrl })
          : [];
        deleteSessionCookie(ctx);
        const url = ended?.logout ? decryptSecret(ended.logout) : undefined;
        return ctx.json({ success: true, url, redirect: false });
      },
    ),
  },
} satisfies BetterAuthPlugin;

export const staffOIDC = {
  id: "staff-oidc",
  endpoints: {
    startStaffLogin: createAuthEndpoint(
      "/staff-oidc/start",
      {
        method: "POST",
        metadata: { allowedMediaTypes: ["application/json", "application/x-www-form-urlencoded"] },
        requireHeaders: true,
        body: z.object({
          provider: z.literal("oidc"),
          idToken: z.never().optional(),
          fresh: z.literal("1").optional(),
          additionalParams: z.object({ prompt: z.literal("none") }).optional(),
          callbackURL: z.string().max(2048).default("/"),
        }),
      },
      async (ctx) => {
        let freshUserId: string | undefined;
        if (
          ctx.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") &&
          (!ctx.body.fresh || ctx.headers.get("origin") !== config().APP_URL)
        )
          throw new APIError("FORBIDDEN");
        if (ctx.body.fresh) {
          const token = await ctx.getSignedCookie(
            ctx.context.authCookies.sessionToken.name,
            ctx.context.secret,
          );
          const [current] =
            token && config().IAM_NATIVE
              ? await getDb()
                  .select({ userId: sessions.userId, sid: sessions.nativeSid })
                  .from(sessions)
                  .where(and(eq(sessions.token, token), gt(sessions.expiresAt, new Date())))
              : [];
          if (!current?.sid) throw new APIError("FORBIDDEN");
          freshUserId = current.userId;
        }
        const silent = ctx.body.additionalParams?.prompt === "none" && !freshUserId;
        const login = await start(ctx.body.callbackURL, freshUserId, silent).catch(() => null);
        if (!login) throw new APIError("FORBIDDEN", { message: "Single sign-on is unavailable." });
        ctx.setCookie(STATE_COOKIE, login.binding, { ...cookieOptions(), maxAge: lifetime });
        if (freshUserId) throw ctx.redirect(login.url);
        return ctx.json({ url: login.url, redirect: !silent });
      },
    ),
    completeStaffLogin: createAuthEndpoint(
      "/staff-oidc/callback",
      { method: "GET", requireRequest: true },
      async (ctx) => {
        const binding = ctx.getCookie(STATE_COOKIE) ?? "";
        ctx.setCookie(STATE_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
        const denied = () => ctx.redirect(config().APP_URL + "/sign-in?error=access_denied");
        const login = await complete(ctx.request, binding).catch(() => null);
        if (!login) throw ctx.redirect(config().APP_URL + "/sign-in?error=failed");
        if (typeof login === "string") throw ctx.redirect(config().APP_URL + "/sign-in?error=" + login);
        if ("signedOut" in login) throw ctx.redirect(login.redirect);
        const user = await ctx.context.internalAdapter.findUserById(login.userId);
        if (!user) throw denied();
        recordProof({
          userId: user.id,
          role: login.role,
          revision: login.revision,
          expiresAt: login.expiresAt,
        });
        const session = await ctx.context.internalAdapter.createSession(user.id);
        if (!session) throw denied();
        // A concurrent deactivation or group denial between token verification
        // and session creation must not leave a usable session behind.
        const [bound] = await getDb().transaction(async (tx) => {
          if (await signedOut(tx, login.native.sid, login.native.sub)) return [];
          return tx
            .update(sessions)
            .set({
              staffRevision: login.revision,
              expiresAt: login.expiresAt,
              nativeSid: login.native.sid,
              nativeValidUntil: login.validUntil,
              nativeLogoutUrl: login.logoutUrl,
            })
            .from(users)
            .innerJoin(staffRevisions, eq(staffRevisions.active, true))
            .where(
              and(
                eq(sessions.id, session.id),
                eq(sessions.userId, user.id),
                eq(staffRevisions.id, login.revision),
                eq(users.id, user.id),
                eq(users.role, login.role),
                eq(users.directoryId, login.native.sub),
                eq(users.nativeRevision, login.native.mg_rev),
                eq(users.nativeGroups, login.native.groups),
              ),
            )
            .returning({ id: sessions.id });
        });
        if (!bound) {
          await getDb().delete(sessions).where(eq(sessions.id, session.id));
          throw denied();
        }
        await setSessionCookie(ctx, { session: { ...session, expiresAt: login.expiresAt }, user });
        throw ctx.redirect(login.redirect);
      },
    ),
  },
} satisfies BetterAuthPlugin;
