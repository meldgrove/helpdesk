import { z } from "zod";
import { parseKeys } from "./core/envelope";

/**
 * Settings from the environment. Read them only through `config()`; blank
 * values count as unset. Document every variable in docs/configuration.md.
 * Everything else (the form, categories, email, Slack) is configured in the
 * app and stored in the database.
 */
const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema.optional());
const withDefault = <T extends z.ZodType>(schema: T, fallback: z.input<T>) =>
  z.preprocess(blankToUndefined, schema.default(fallback as never));
const flag = (fallback: boolean) =>
  z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() !== ""
        ? ["1", "true", "yes", "on"].includes(value.trim().toLowerCase())
        : undefined,
    z.boolean().default(fallback),
  );
/** A group name or path; "-" turns the role off. */
const group = (fallback: string) =>
  z.preprocess(
    blankToUndefined,
    z
      .string()
      .max(255)
      .default(fallback)
      .transform((value) => (value.trim() === "-" ? null : value.trim())),
  );

const EXAMPLE_SECRET = "change-me-to-a-long-random-value";
const DEFAULT_UPDATER_URL = "http://updater:8080";

// Exact DNS origins only. Check the original spelling too, as z.url() trims input.
function bundledOrigin(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return (
    !!url &&
    url.protocol === "https:" &&
    !url.port &&
    url.origin === value &&
    z.regexes.domain.test(url.hostname) &&
    !url.hostname.endsWith(".localhost")
  );
}

const schema = z
  .object({
    NODE_ENV: withDefault(z.enum(["development", "test", "production"]), "development"),
    /** Which part of the application this process runs. */
    APP_ROLE: withDefault(z.enum(["all", "web", "worker", "migrate"]), "all"),
    PORT: withDefault(z.coerce.number().int().min(1).max(65535), 3000),
    HOST: withDefault(z.string(), "0.0.0.0"),
    /** The public URL of the app, e.g. https://helpdesk.example.org */
    HUB_ORIGIN: optional(
      z.string().refine((value) => {
        const url = URL.parse(value);
        return url?.protocol === "https:" && value === url.origin;
      }, "Use an exact HTTPS origin without a path"),
    ),
    APP_URL: withDefault(z.url(), "http://localhost:3000"),
    APP_NAME: withDefault(z.string().min(1).max(100), "Helpdesk"),
    DATABASE_URL: z.string().min(1),
    DATABASE_POOL_SIZE: withDefault(z.coerce.number().int().min(1).max(200), 10),
    /** Signs sessions. At least 32 characters. */
    AUTH_SECRET: z.string().min(32),
    /** Encrypts stored passwords and tokens (email, Slack). 32 bytes, base64; several separated by commas: the first encrypts, all decrypt. */
    ENCRYPTION_KEY: z.string().min(1),
    LOG_LEVEL: withDefault(z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]), "info"),
    /**
     * Reverse proxies in front of the app that append to X-Forwarded-For:
     * `true` (one), a number of hops, or `false`/0 (use the socket address).
     */
    TRUST_PROXY: z.preprocess((value) => {
      if (typeof value !== "string" || value.trim() === "") return undefined;
      const text = value.trim().toLowerCase();
      if (["true", "yes", "on"].includes(text)) return 1;
      if (["false", "no", "off"].includes(text)) return 0;
      return text;
    }, z.coerce.number().int().min(0).max(10).default(0)),
    /** Apply database migrations when the process starts (single-container setups). */
    RUN_MIGRATIONS: flag(false),
    /** Directory with the built web app. */
    WEB_DIST_DIR: optional(z.string()),
    MIGRATIONS_DIR: optional(z.string()),
    /** Where uploaded files are stored. Keep it on a volume and in backups. */
    ATTACHMENTS_DIR: withDefault(z.string(), ".data/attachments"),
    /** Sign-in with an OpenID Connect provider (Keycloak, Microsoft Entra ID, Authentik, …). */
    IAM_BUNDLED: withDefault(z.enum(["0", "1"]), "0").transform((value) => value === "1"),
    IAM_NATIVE: withDefault(z.enum(["0", "1"]), "0").transform((value) => value === "1"),
    IAM_ORIGIN: optional(z.string().min(1)),
    IAM_ZITADEL_TOKEN: optional(z.string().regex(/^[a-f0-9]{64}$/)),
    OIDC_ISSUER: z.url(),
    OIDC_CLIENT_ID: z.string().min(1),
    OIDC_CLIENT_SECRET: z.string().min(1),
    OIDC_PROVIDER_NAME: withDefault(z.string().max(40), "single sign-on"),
    OIDC_SCOPES: withDefault(z.string(), "openid email profile"),
    /**
     * Where roles come from:
     * - keycloak: the Keycloak Admin API, synced every DIRECTORY_SYNC_MINUTES
     *   and at each sign-in; everyone in the groups can be assigned at once.
     * - oidc: the groups claim of the sign-in (any OpenID Connect provider);
     *   mapped people get a role after their first sign-in.
     * - local: roles explicitly assigned by the operator.
     */
    DIRECTORY: withDefault(z.enum(["keycloak", "oidc", "local"]), "oidc"),
    /** The claim with a person's groups (DIRECTORY=oidc). */
    OIDC_GROUPS_CLAIM: withDefault(z.string().min(1).max(100), "groups"),
    /** Groups (paths in Keycloak) that give each role; members of subgroups count. */
    GROUP_REQUESTERS: group("/helpdesk/employees"),
    GROUP_OPERATORS: group("/helpdesk/operators"),
    GROUP_ADMINS: group("/helpdesk/admins"),
    GROUP_SUPERADMINS: group("/helpdesk/superadmins"),
    /** Client with a service account that may view users (DIRECTORY=keycloak); defaults to the sign-in client. */
    KEYCLOAK_CLIENT_ID: optional(z.string().min(1)),
    KEYCLOAK_CLIENT_SECRET: optional(z.string().min(1)),
    DIRECTORY_SYNC_MINUTES: withDefault(z.coerce.number().int().min(1).max(1440), 15),
    /** The worker touches this file every few seconds, for container health checks. */
    WORKER_HEARTBEAT_FILE: optional(z.string()),
    /** Slack's Web API base URL; only for tests against a stand-in. */
    SLACK_API_URL: withDefault(z.url(), "https://slack.com/api/"),
    /** MailerSend's API base URL; only for tests against a stand-in. */
    MAILERSEND_API_URL: withDefault(z.url(), "https://api.mailersend.com/v1/"),
    /** Version of a release image, set by the release workflow; unset in images built from source. */
    APP_VERSION: optional(z.string().max(100)),
    /**
     * The Meldgrove Updater's API (the `updater` service of compose.yaml),
     * for the superadmins' update button. Unset: the default; empty: off.
     */
    UPDATER_URL: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().replace(/\/+$/, "") : DEFAULT_UPDATER_URL),
      z.union([z.literal(""), z.url({ protocol: /^https?$/ })]),
    ),
    /**
     * The updater's API_TOKEN, sent with every request to UPDATER_URL. Unset
     * or empty: none (the updater then takes requests without a token).
     */
    UPDATER_TOKEN: optional(z.string().trim()),
    /** Error reports and performance data to Sentry or a compatible service; off when unset. */
    SENTRY_DSN: optional(z.url()),
    SENTRY_ENVIRONMENT: optional(z.string().max(64)),
    SENTRY_RELEASE: optional(z.string().max(200)),
    /** Share of requests and page loads traced for performance data, 0 to 1. */
    SENTRY_TRACES_SAMPLE_RATE: withDefault(z.coerce.number().min(0).max(1), 0),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production" && value.AUTH_SECRET === EXAMPLE_SECRET) {
      ctx.addIssue({ code: "custom", path: ["AUTH_SECRET"], message: "Replace the example value" });
    }
    try {
      parseKeys(value.ENCRYPTION_KEY);
    } catch {
      ctx.addIssue({ code: "custom", path: ["ENCRYPTION_KEY"], message: "Must be 32 bytes, base64-encoded" });
    }
    if (value.IAM_BUNDLED) {
      const fields = ["APP_URL", "OIDC_ISSUER", "IAM_ORIGIN"] as const;
      if (
        !value.IAM_NATIVE ||
        !value.IAM_ZITADEL_TOKEN ||
        value.IAM_ZITADEL_TOKEN === value.OIDC_CLIENT_SECRET ||
        !value.OIDC_CLIENT_ID.trim() ||
        !value.OIDC_CLIENT_SECRET.trim() ||
        fields.some((key) => value[key] !== process.env[key] || !bundledOrigin(value[key])) ||
        new Set(fields.map((key) => value[key])).size !== fields.length
      )
        ctx.addIssue({
          code: "custom",
          path: ["IAM_BUNDLED"],
          message:
            "Set IAM_NATIVE=1, a dedicated IAM_ZITADEL_TOKEN and three distinct HTTPS origins for APP_URL, OIDC_ISSUER and IAM_ORIGIN",
        });
    } else if (value.IAM_ORIGIN || value.IAM_ZITADEL_TOKEN) {
      const port = URL.parse(value.OIDC_ISSUER)?.port;
      const suffix = port ? ":" + port : "";
      if (
        !value.IAM_NATIVE ||
        !value.IAM_ZITADEL_TOKEN ||
        value.IAM_ZITADEL_TOKEN === value.OIDC_CLIENT_SECRET ||
        value.OIDC_ISSUER !== "https://login.localhost" + suffix ||
        value.APP_URL !== "https://helpdesk.localhost" + suffix ||
        value.IAM_ORIGIN !== "https://iam.localhost" + suffix
      )
        ctx.addIssue({
          code: "custom",
          path: ["IAM_ORIGIN"],
          message:
            "The isolated ZITADEL pilot requires IAM_NATIVE=1, a dedicated IAM_ZITADEL_TOKEN and matching local HTTPS origins",
        });
    }
    if (value.IAM_NATIVE) {
      for (const field of ["APP_URL", "OIDC_ISSUER"] as const) {
        const url = URL.parse(value[field]);
        const local =
          url?.protocol === "http:" &&
          value.NODE_ENV !== "production" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
        if (!url || url.origin !== value[field] || (!local && url.protocol !== "https:"))
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: "Native IAM requires an exact HTTPS origin without a trailing slash",
          });
      }
      if (
        value.DIRECTORY !== "oidc" ||
        value.OIDC_GROUPS_CLAIM !== "groups" ||
        value.KEYCLOAK_CLIENT_ID ||
        value.KEYCLOAK_CLIENT_SECRET
      )
        ctx.addIssue({
          code: "custom",
          path: ["DIRECTORY"],
          message: "Native IAM requires DIRECTORY=oidc, the groups claim and no Keycloak credentials",
        });
    }
    if (value.DIRECTORY === "keycloak" && !/\/realms\/[^/]+\/?$/.test(value.OIDC_ISSUER)) {
      ctx.addIssue({
        code: "custom",
        path: ["OIDC_ISSUER"],
        message: "DIRECTORY=keycloak needs a Keycloak realm URL (…/realms/<realm>)",
      });
    }
    if (
      value.DIRECTORY !== "local" &&
      !value.GROUP_REQUESTERS &&
      !value.GROUP_OPERATORS &&
      !value.IAM_NATIVE &&
      !value.GROUP_ADMINS &&
      !value.GROUP_SUPERADMINS
    ) {
      ctx.addIssue({ code: "custom", path: ["GROUP_REQUESTERS"], message: "Set at least one group" });
    }
  });

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;

/** A missing or invalid variable. Its message names variables and rules, never values. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

export function config(): Config {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`Invalid configuration:\n${problems}`);
  }
  const value = parsed.data;
  cached = {
    ...value,
    GROUP_ADMINS: value.IAM_NATIVE ? null : value.GROUP_ADMINS,
    GROUP_SUPERADMINS: value.IAM_NATIVE ? null : value.GROUP_SUPERADMINS,
    OIDC_SCOPES: value.IAM_ZITADEL_TOKEN
      ? "openid profile email"
      : value.IAM_NATIVE
        ? "openid profile email groups"
        : value.OIDC_SCOPES,
    APP_URL: value.APP_URL.replace(/\/+$/, ""),
  };
  return cached;
}

/** Tests only: forget the cached configuration after changing process.env. */
export function resetConfigForTests() {
  cached = undefined;
}
