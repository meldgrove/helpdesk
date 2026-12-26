import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, addOAuthServerContext } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import { encryptSecret } from "../core/crypto";
import { config } from "../config";
import { getDb } from "../db/client";
import { accounts, authRateLimits, sessions, users, verifications } from "../db/schema";
import { CLIENT_IP_HEADER } from "../http/client-ip";
import { logger } from "../logger";
import { sessionProof, staffProfile } from "./sign-in";
import { staffLogout, staffOIDC } from "./oidc";
import { nativeSessionSeconds } from "./native";
import { currentPolicy } from "./policy";

/** One OIDC provider per installation. A reviewed staff mapping is required. */
function createAuth() {
  const settings = config();
  const appUrl = new URL(settings.APP_URL);
  return betterAuth({
    appName: settings.APP_NAME,
    baseURL: settings.APP_URL,
    basePath: "/api/auth",
    secret: settings.AUTH_SECRET,
    trustedOrigins: [settings.APP_URL],
    onAPIError: {
      // Let the app handle unexpected failures before the router can log them.
      throw: true,
      errorURL: new URL("/sign-in", appUrl).toString(),
    },
    // Auth library diagnostics can contain provider responses and query values.
    logger: {
      log: (level) => logger[level]("authentication library reported a problem"),
    },
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        rateLimit: authRateLimits,
      },
    }),
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: "helpdesk",
      useSecureCookies: appUrl.protocol === "https:",
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    emailAndPassword: { enabled: false },
    session: {
      expiresIn: settings.IAM_NATIVE ? nativeSessionSeconds : 3600,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
      additionalFields: {
        nativeLogoutUrl: { type: "string", required: false, input: false, returned: false },
        staffRevision: { type: "string", required: false, input: false },
      },
    },
    account: {
      accountLinking: { enabled: false, disableImplicitLinking: true },
      updateAccountOnSignIn: false,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      // Starting a sign-in only redirects to the provider (no passwords here).
      // The default of 3 per 10 seconds would lock out an office whose people
      // share one public address and sign in at nine.
      customRules: { "/sign-in/social": { window: 60, max: 60 } },
    },
    hooks: {
      // Sign-in only through the provider's redirect (authorization code
      // flow), never with an ID token the browser sends.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-in/social") {
          if ((ctx.body as { idToken?: unknown } | undefined)?.idToken !== undefined)
            throw new APIError("BAD_REQUEST", { message: "Sign in through the OpenID Connect provider" });
          const provider = ctx.context.socialProviders.find((item) => item.id === "oidc");
          const policy = await currentPolicy(getDb());
          if (!policy || (provider && provider.issuer !== policy.policy.issuer))
            throw new APIError("FORBIDDEN", {
              code: "staff_locked",
              message: "Staff sign-in is unavailable.",
            });
          await addOAuthServerContext({ staffRevision: policy.id });
        }
      }),
    },
    plugins: [
      staffLogout,
      settings.IAM_NATIVE
        ? staffOIDC
        : genericOAuth({
            config: [
              {
                providerId: "oidc",
                discoveryUrl: `${settings.OIDC_ISSUER.replace(/\/+$/, "")}/.well-known/openid-configuration`,
                clientId: settings.OIDC_CLIENT_ID,
                clientSecret: settings.OIDC_CLIENT_SECRET,
                scopes: settings.OIDC_SCOPES.split(/\s+/).filter(Boolean),
                pkce: true,
                requireIdTokenVerification: true,
                disableSignUp: true,
                disableImplicitSignUp: true,
                overrideUserInfo: false,
                getUserInfo: async (tokens) => {
                  const profile = await staffProfile(tokens);
                  // Better Auth would turn every null profile into the same opaque callback error.
                  if (typeof profile === "string")
                    throw new APIError("FOUND", undefined, {
                      location: new URL("/sign-in?error=" + profile, appUrl).href,
                    });
                  return profile;
                },
                accountSubject: ({ profile }) => profile.sub ?? "",
              },
            ],
          }),
    ],
    databaseHooks: {
      session: {
        create: {
          // Access is checked at every sign-in; no access, no session.
          before: async (session, context) => {
            const proof = await sessionProof(session.userId);
            if (!proof) return false;
            // Keep the hint from this verified exchange, never another device's account token.
            const provider = context?.context.socialProviders.find((item) => item.id === "oidc");
            const logout =
              proof.idToken &&
              (await provider?.createEndSessionURL?.({
                idToken: proof.idToken,
                postLogoutRedirectURI: settings.APP_URL + "/",
              }));
            const url = logout && URL.parse(logout.toString());
            const logoutUrl =
              url &&
              url.origin === new URL(settings.OIDC_ISSUER).origin &&
              !url.username &&
              !url.password &&
              !url.hash
                ? encryptSecret(url.href)
                : undefined;
            return {
              data: {
                ...session,
                nativeLogoutUrl: logoutUrl,
                staffRevision: proof.revision,
                expiresAt: new Date(Math.min(session.expiresAt.getTime(), proof.expiresAt.getTime())),
              },
            };
          },
          after: async (session) => {
            await getDb()
              .update(users)
              .set({ lastSignInAt: sql`now()` })
              .where(eq(users.id, session.userId))
              .catch((error: unknown) => logger.warn({ err: error }, "could not record the sign-in time"));
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
let instance: Auth | undefined;

// Better Auth discovers the issuer only at initialization. Recheck on a new
// sign-in after ten seconds, even if discovery previously found no provider.
// Ordinary session checks and callbacks share the existing instance.
let refreshAfter = 0;
export function auth(startingSignIn = false): Auth {
  if (!instance || (startingSignIn && Date.now() >= refreshAfter)) {
    instance = createAuth();
    refreshAfter = Date.now() + 10_000;
  }
  return instance;
}

/** Tests only: build the instance again after changing the configuration. */
export function resetAuthForTests() {
  instance = undefined;
}
