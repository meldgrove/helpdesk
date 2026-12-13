import { Hono, type Context } from "hono";
import { messages as updateMessages } from "@meldgrove/ui/updates/core";
import { confirmedUpdateChannel, createUpdatesHandler } from "@meldgrove/ui/updates/server";
import { config } from "../config";
import { getDb } from "../db/client";
import { audit } from "../core/audit";
import type { AppEnv } from "../http/env";
import { requireSuperadmin } from "../http/middleware";
import { logger } from "../logger";

/**
 * In-app updates for superadmins: the Meldgrove Updater's status, a check,
 * an installation and the channel
 * (https://github.com/meldgrove/updater#the-apps-update-button). The routes
 * check the role (the API's same-origin check covers the POSTs) and record
 * changes in the audit log; `@meldgrove/ui/updates/server` checks the body,
 * asks the updater with UPDATER_TOKEN, and answers with `UpdatesResponse`.
 */
/**
 * The shared handler's answer through Hono's context, so the headers that
 * middleware set before the route (x-request-id) stay on it.
 */
async function answer(c: Context<AppEnv>, response: Response | Promise<Response>) {
  const result = await response;
  return c.newResponse(result.body, result);
}

const router = new Hono<AppEnv>();

const updates = createUpdatesHandler(() => ({
  url: config().UPDATER_URL,
  token: config().UPDATER_TOKEN,
  appVersion: config().APP_VERSION ?? null,
  logger,
}));

router.get("/updates", (c) => {
  requireSuperadmin(c);
  return answer(c, updates.respond("status"));
});

router.post("/updates/check", (c) => {
  requireSuperadmin(c);
  return answer(c, updates.respond("check"));
});

router.post("/updates/install", async (c) => {
  const actor = requireSuperadmin(c);
  const request = c.req.raw.clone();
  const response = await updates.respond("install", c.req.raw);
  if (response.status === 202) {
    const { version } = (await request.json()) as { version: string };
    await audit(getDb(), actor, {
      action: "update.install",
      entityType: "update",
      entityId: version,
      summary: `Started the update to ${version}`,
    });
  }
  return answer(c, response);
});

router.post("/updates/channel", async (c) => {
  const actor = requireSuperadmin(c);
  const response = await updates.respond("channel", c.req.raw);
  const channel = await confirmedUpdateChannel(response);
  if (channel) {
    await audit(getDb(), actor, {
      action: "update.channel",
      entityType: "update",
      entityId: channel,
      summary: `Switched updates to ${updateMessages.en[channel]}`,
    });
  }
  return answer(c, response);
});

export default router;
