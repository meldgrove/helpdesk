import { expect, it, vi } from "vitest";
import { auth } from "./auth";
import { logger } from "../logger";

it("rejects an OIDC provider whose discovery response lacks signing keys", async () => {
  const issuer = process.env.OIDC_ISSUER;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        id_token_signing_alg_values_supported: ["RS256"],
      }),
    ),
  );
  try {
    expect((await auth().$context).socialProviders.map((provider) => provider.id)).not.toContain("oidc");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("does not copy raw authentication errors to the app log", async () => {
  const log = vi.spyOn(logger, "error");
  try {
    (await auth().$context).logger.error("provider response", new Error("private data"));
    expect(log).toHaveBeenLastCalledWith("authentication library reported a problem");
  } finally {
    log.mockRestore();
  }
});

it("recovers from a discovery outage on a new sign-in without restarting the app", async () => {
  const issuer = process.env.OIDC_ISSUER;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys",
        id_token_signing_alg_values_supported: ["RS256"],
      }),
    );
  vi.stubGlobal("fetch", fetch);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.advanceTimersByTime(11000);
    const offline = auth(true);
    expect((await offline.$context).socialProviders).toHaveLength(0);
    expect(auth(true)).toBe(offline);
    vi.advanceTimersByTime(11000);
    expect(auth()).toBe(offline);
    expect((await auth(true).$context).socialProviders.map((p) => p.id)).toContain("oidc");
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
