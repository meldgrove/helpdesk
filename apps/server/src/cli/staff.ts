import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { roleSchema } from "@helpdesk/shared/roles";
import { configured, directoryFingerprint, sameBundle } from "../auth/policy";
import { zitadelId } from "../auth/native";
import { config } from "../config";
import { operator } from "../auth/principal";
import { audit } from "../core/audit";
import { getDb, type Tx } from "../db/client";
import {
  accounts,
  sessions,
  settings,
  staffRevisions,
  users,
  verifications,
  type StaffBinding,
  type StaffPolicy,
} from "../db/schema";
import { AppError } from "../http/errors";
import { UsageError, type CliIo } from "./io";
import { json, isJson } from "./settings";

const commands = z.union([
  z.tuple([z.enum(["status", "plan"])]),
  z.tuple([z.literal("apply"), z.literal("--review"), z.string().regex(/^[a-f0-9]{64}$/)]),
  z.tuple([z.literal("rollback"), z.literal("--revision"), z.uuid()]),
]);
const issuer = z
  .url({ protocol: /^https?$/ })
  .refine(
    (value) =>
      URL.canParse(value) && !/[?#]/.test(value) && !new URL(value).username && !new URL(value).password,
  );
const subject = z.string().regex(/^[\x21-\x7e]{1,255}$/);
const base = { issuer, clientId: z.string().min(1), maxAgeSeconds: z.int().min(60).max(3600) };
const mapping = z.strictObject({
  policy: z.discriminatedUnion("mode", [
    z.strictObject({
      ...base,
      mode: z.literal("oidc"),
      native: z.literal(true).optional(),
      source: z.enum(["id_token", "userinfo"]),
    }),
    z.strictObject({ ...base, mode: z.literal("keycloak") }),
    z.strictObject({ ...base, mode: z.literal("local") }),
  ]),
  legacyIssuer: issuer.optional(),
  assignments: z.array(
    z.union([
      z.strictObject({
        userId: z.uuid(),
        subject,
        role: roleSchema.optional(),
        enable: z.literal(true).optional(),
      }),
      z.strictObject({
        email: z.email().max(254).toLowerCase(),
        name: z.string().trim().min(1).max(200).optional(),
        role: roleSchema.optional(),
        subject,
      }),
    ]),
  ),
  unassigned: z.array(z.uuid()).default([]),
});

const refused = (message: string) => new AppError(409, "staff_mapping", message);

async function roster(tx: Tx) {
  return tx
    .select({ id: users.id, email: users.email, role: users.role, directoryId: users.directoryId })
    .from(users)
    .orderBy(users.id);
}

async function review(
  tx: Tx,
  input: z.infer<typeof mapping>,
  people: Awaited<ReturnType<typeof roster>>,
  current: typeof staffRevisions.$inferSelect | undefined,
) {
  const { IAM_BUNDLED, IAM_ORIGIN, APP_URL } = config();
  const policy: StaffPolicy = {
    ...input.policy,
    ...(IAM_BUNDLED
      ? { bundled: { iamOrigin: IAM_ORIGIN!, appOrigin: APP_URL } }
      : { pilotOrigin: IAM_ORIGIN }),
    directory: input.policy.mode !== "local" ? directoryFingerprint() : null,
  };
  if (!configured(policy)) throw refused("Check the configured provider, client and group rules.");
  if (!current && !input.assignments.length) throw refused("Review at least one initial assignment.");
  if (
    current &&
    (current.policy.pilotOrigin !== policy.pilotOrigin ||
      (policy.pilotOrigin && current.policy.clientId !== policy.clientId))
  )
    throw refused("The isolated ZITADEL pilot requires a fresh installation.");
  if (current && Boolean(current.policy.native) !== config().IAM_NATIVE)
    throw refused("Changing between direct sign-in and native IAM requires a fresh installation.");
  if (config().IAM_NATIVE && (input.legacyIssuer || (people.length && !current)))
    throw refused("Native IAM requires a fresh installation.");
  if (
    ((!current && policy.mode === "local") || config().IAM_NATIVE) &&
    !input.assignments.some((entry) => entry.role === "superadmin")
  )
    throw refused("Assign an initial superadmin.");
  const byId = new Map(people.map((person) => [person.id, person]));
  const knownEmails = new Set(people.map((person) => person.email.toLowerCase()));
  const linked = new Set(current?.links.map((link) => link.userId));
  const assigned = new Set(input.unassigned);
  if (assigned.size !== input.unassigned.length || input.unassigned.some((id) => !byId.has(id)))
    throw refused("Unknown or duplicate unassigned user.");
  const subjects = new Map<string, string | null>();
  for (const entry of input.assignments) {
    if (IAM_BUNDLED && !zitadelId.safeParse(entry.subject).success)
      throw refused("Bundled IAM requires numeric ZITADEL subjects.");
    if (config().IAM_NATIVE && entry.role && entry.role !== "admin" && entry.role !== "superadmin")
      throw refused("Assign ordinary roles through the approved IAM groups.");
    if (!config().IAM_NATIVE && (policy.mode === "local") !== (entry.role !== undefined))
      throw refused("Assign a role for every local entry and only in local mode.");
    if (subjects.has(entry.subject)) throw refused("Duplicate subject.");
    if ("email" in entry) {
      if (knownEmails.has(entry.email)) throw refused("Duplicate email. Use the existing app user ID.");
      knownEmails.add(entry.email);
      subjects.set(entry.subject, null);
    } else {
      const person = byId.get(entry.userId);
      if (!person || assigned.has(entry.userId)) throw refused("Unknown or duplicate app user.");
      if (
        !linked.has(entry.userId) &&
        !person.role &&
        !(entry.enable && current?.policy.issuer === policy.issuer)
      )
        throw refused("A previously unassigned user needs explicit activation outside a provider change.");
      assigned.add(entry.userId);
      subjects.set(entry.subject, entry.userId);
    }
  }
  if (people.some((person) => (person.role || linked.has(person.id)) && !assigned.has(person.id)))
    throw refused("Map or explicitly remove each assigned person.");
  const legacy = current
    ? []
    : await tx
        .select({ userId: accounts.userId, subject: accounts.accountId })
        .from(accounts)
        .where(eq(accounts.providerId, "oidc"))
        .orderBy(accounts.id);
  if (!current)
    for (const person of people) {
      if (person.directoryId) legacy.push({ subject: person.directoryId, userId: person.id });
    }
  if (input.legacyIssuer && !legacy.length)
    throw refused("The former issuer is only valid for a legacy upgrade.");
  const legacyIssuer = input.legacyIssuer ?? policy.issuer;
  const history = await tx
    .select({ links: staffRevisions.links })
    .from(staffRevisions)
    .where(sql`${staffRevisions.policy}->>'issuer' = ${policy.issuer}`);
  const conflict = (link: StaffBinding) =>
    subjects.has(link.subject) && subjects.get(link.subject) !== link.userId;
  if (
    (legacyIssuer === policy.issuer && legacy.some(conflict)) ||
    history.some((row) => row.links.some(conflict))
  )
    throw refused("This provider subject belongs to a different app user.");
  const hash = createHash("sha256")
    .update(JSON.stringify({ current: current?.id ?? null, input, policy, people, legacy }))
    .digest("hex");
  return { policy, legacy, legacyIssuer, hash };
}

// The app user is permanent. Only the provider-specific sign-in rows are
// replaced. Tickets, messages, files, assignments and audit records stay intact.
async function activate(tx: Tx, policy: StaffPolicy, links: StaffBinding[], previousId?: string | null) {
  await tx.delete(sessions);
  await tx.delete(verifications);
  await tx.delete(accounts).where(eq(accounts.providerId, "oidc"));
  await tx.delete(settings).where(eq(settings.key, "directory"));
  await tx.update(users).set({
    role: null,
    roleSource: null,
    directoryId: null,
    roleCheckedAt: null,
    nativeRevision: null,
    nativeGroups: null,
  });
  for (const link of links) {
    await tx.insert(accounts).values({ providerId: "oidc", accountId: link.subject, userId: link.userId });
    await tx
      .update(users)
      .set({
        directoryId: link.subject,
        role: policy.mode === "local" ? link.role : null,
        roleSource: policy.mode === "local" ? "local" : null,
        roleCheckedAt: policy.mode === "local" ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, link.userId));
  }
  const [revision] = await tx
    .insert(staffRevisions)
    .values({ policy, links, previousId })
    .returning({ id: staffRevisions.id });
  return revision!.id;
}

export async function staffCommand(args: string[], io: CliIo) {
  const parsed = commands.safeParse(args);
  if (!parsed.success)
    throw new UsageError("Choose staff status, plan, apply --review HASH or rollback --revision UUID.");
  const [command, , value] = parsed.data;
  const body = command === "apply" || command === "plan" ? await io.readStdin() : null;
  if (body !== null && !isJson(body)) throw new UsageError("The body on stdin is not JSON.");
  const input = body !== null ? mapping.safeParse(JSON.parse(body)) : null;
  if (input && !input.success)
    throw new UsageError("Invalid staff mapping. Check the policy and each assignment.");
  const result = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('helpdesk.staff'))`);
    const [current] = await tx
      .select()
      .from(staffRevisions)
      .where(eq(staffRevisions.active, true))
      .for("update");
    if (command === "apply" || command === "rollback")
      await tx.execute(sql`lock table users, accounts in exclusive mode`);
    const people = await roster(tx);
    if (command === "status")
      return {
        revision: current?.id ?? null,
        mode: current?.policy.mode ?? "locked",
        configured: current ? configured(current.policy) : false,
        people: people.map((person) => ({
          id: person.id,
          email: person.email,
          role: person.role,
          ...(current?.policy.native
            ? {
                subject: person.directoryId,
                assignedRole: current.links.find((link) => link.userId === person.id)?.role ?? null,
              }
            : {}),
          linked: current?.links.some((link) => link.userId === person.id) ?? false,
        })),
      };
    if (current && !sameBundle(current.policy))
      throw refused("Bundled IAM requires a fresh installation. Keep the approved origins and client.");
    let revision: string;
    if (command === "rollback") {
      if (!current?.previousId || current.id !== value) throw refused("No matching policy to restore.");
      const [previous] = await tx
        .select()
        .from(staffRevisions)
        .where(eq(staffRevisions.id, current.previousId));
      if (!previous || !configured(previous.policy))
        throw refused("Restore the former provider and group settings first.");
      // Never reactivate a person removed during a cutover.
      const retained = new Set(current.links.map((link) => link.userId));
      const links = previous.links.filter((link) => retained.has(link.userId));
      if (previous.policy.native && !links.some((link) => link.role === "superadmin"))
        throw refused("Review a mapping with a superadmin before restoring access.");
      if (!links.length) throw refused("No earlier account is still assigned. Review a new mapping.");
      await tx.update(staffRevisions).set({ active: false }).where(eq(staffRevisions.id, current.id));
      revision = await activate(tx, previous.policy, links, previous.previousId);
    } else {
      if (!input?.success) throw new UsageError("Provide the reviewed mapping on stdin.");
      const { policy, legacy, legacyIssuer, hash } = await review(tx, input.data, people, current);
      if (command === "plan")
        return {
          review: hash,
          policy,
          legacyIssuer: input.data.legacyIssuer,
          assignments: input.data.assignments.map((item) => ({
            userId: "userId" in item ? item.userId : "new",
            role: item.role,
          })),
          unassigned: input.data.unassigned,
        };
      if (hash !== value) throw refused("Mapping, configuration or users changed. Review a new plan.");
      if (current)
        await tx.update(staffRevisions).set({ active: false }).where(eq(staffRevisions.id, current.id));
      if (legacy.length)
        await tx
          .insert(staffRevisions)
          .values({ policy: { ...policy, issuer: legacyIssuer }, links: legacy, active: false });
      const links: StaffBinding[] = [];
      for (const entry of input.data.assignments) {
        if ("email" in entry) {
          const [user] = await tx
            .insert(users)
            .values({ email: entry.email, name: entry.name ?? entry.email })
            .returning({ id: users.id });
          links.push({ userId: user!.id, subject: entry.subject, role: entry.role });
        } else links.push({ userId: entry.userId, subject: entry.subject, role: entry.role });
      }
      revision = await activate(tx, policy, links, current?.id);
    }
    await audit(tx, operator("cli staff " + command), {
      action: "staff." + command,
      entityType: "staff_revision",
      entityId: revision,
      summary:
        command === "rollback"
          ? "Restored the preceding staff mapping"
          : "Applied the reviewed staff mapping",
    });
    return { revision };
  });
  io.out(json(result));
  return 0;
}
