import { sql } from "drizzle-orm";
import type { Role } from "@helpdesk/shared/roles";
import {
  bigint,
  boolean,
  index,
  jsonb,
  uniqueIndex,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * People who sign in, and people the directory sync knows. The
 * authentication library reads and writes this table and the ones below;
 * property names follow its field names.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Always lowercase. */
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    /** requester, operator, admin or superadmin (`@helpdesk/shared/roles`); null: no access. */
    role: text("role"),
    /** Directory sync, sign-in claim or reviewed local assignment. */
    roleSource: text("role_source"),
    nativeRevision: text("native_revision"),
    nativeGroups: jsonb("native_groups").$type<string[]>(),
    roleCheckedAt: timestamp("role_checked_at", { withTimezone: true }),
    /** The person's ID at the identity provider (Keycloak user ID, OIDC subject). */
    directoryId: text("directory_id").unique(),
    /** email or slack: how assignments and requester replies reach this person. */
    notifyVia: text("notify_via").notNull().default("email"),
    /** The person's Slack user ID, found by email when a direct message is first sent. */
    slackUserId: text("slack_user_id"),
    lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_users_role").on(table.role)],
);

export type StaffPolicy = {
  issuer: string;
  clientId: string;
  mode: "local" | "keycloak" | "oidc";
  native?: true;
  pilotOrigin?: string;
  bundled?: { iamOrigin: string; appOrigin: string };
  source?: "id_token" | "userinfo";
  maxAgeSeconds: number;
  directory: string | null;
};
export type StaffBinding = { userId: string; subject: string; role?: Role };

export const staffRevisions = pgTable(
  "staff_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    previousId: uuid("previous_id"),
    active: boolean("active").notNull().default(true),
    policy: jsonb("policy").$type<StaffPolicy>().notNull(),
    links: jsonb("links").$type<StaffBinding[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("staff_active")
      .on(t.active)
      .where(sql`${t.active} = true`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    staffRevision: uuid("staff_revision"),
    nativeSid: text("native_sid"),
    nativeValidUntil: timestamp("native_valid_until", { withTimezone: true }),
    nativeLogoutUrl: text("native_logout_url"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_sessions_user").on(table.userId)],
);

// Only digests are retained. The expiry bounds replay protection across
// replicas and across changes to the operator's reviewed mapping.
export const iamLogoutReceipts = pgTable("iam_logout_receipts", {
  digest: text("digest").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_accounts_user").on(table.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_verifications_identifier").on(table.identifier)],
);

export const authRateLimits = pgTable("auth_rate_limits", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
