import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { config } from "../config";
import type { DbOrTx } from "../db/client";
import { staffRevisions, type StaffPolicy } from "../db/schema";
import { roleGroups } from "../directory/groups";

export function directoryFingerprint() {
  const settings = config();
  const claim = settings.DIRECTORY === "oidc" ? settings.OIDC_GROUPS_CLAIM : null;
  return createHash("sha256")
    .update(JSON.stringify([roleGroups(), claim]))
    .digest("hex");
}

export function configured(policy: StaffPolicy) {
  const settings = config();
  if (
    settings.NODE_ENV === "production" &&
    (!settings.OIDC_ISSUER.startsWith("https://") || !settings.APP_URL.startsWith("https://"))
  )
    return false;
  return (
    Boolean(policy.native) === settings.IAM_NATIVE &&
    policy.pilotOrigin === settings.IAM_ORIGIN &&
    (!policy.native ||
      (policy.mode === "oidc" && policy.source === "id_token" && policy.maxAgeSeconds <= 600)) &&
    settings.OIDC_ISSUER === policy.issuer &&
    settings.OIDC_CLIENT_ID === policy.clientId &&
    settings.DIRECTORY === policy.mode &&
    settings.OIDC_SCOPES.split(/\s+/).includes("openid") &&
    (policy.mode === "local" ||
      (policy.directory === directoryFingerprint() &&
        (policy.mode === "keycloak" || (policy.mode === "oidc" && !!policy.source))))
  );
}

export async function currentPolicy(db: DbOrTx) {
  const [active] = await db.select().from(staffRevisions).where(eq(staffRevisions.active, true));
  return active && configured(active.policy) ? active : null;
}
