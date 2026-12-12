import { expect, it, vi } from "vitest";
import { createApp } from "../http/app";
import { auth } from "./auth";

it("returns to the sign-in page when an OIDC callback has no state", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
  try {
    const response = await createApp().request("http://localhost:3000/api/auth/callback/oidc");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in?error=state_not_found");
  } finally {
    fetchMock.mockRestore();
  }
});

it("rejects direct ID-token sign-in at the public auth endpoint", async () => {
  const response = await createApp().request("http://localhost:3000/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ provider: "oidc", idToken: { token: "unused" } }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ message: "Sign in through the OpenID Connect provider" });
});

it("disables all automatic account linking and implicit creation", async () => {
  expect(auth().options.account.accountLinking).toMatchObject({
    enabled: false,
    disableImplicitLinking: true,
  });
  expect(auth().options.account.updateAccountOnSignIn).toBe(false);
});
