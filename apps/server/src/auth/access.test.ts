import { describe, expect, it } from "vitest";
import type { StaffPolicy } from "../db/schema";
import type { DbOrTx } from "../db/client";
import { confirmedRole, mappedRole } from "./access";

const now = () => new Date();
const longAgo = new Date(0);
type Person = Parameters<typeof mappedRole>[0];
const person = (values: Partial<Person>) =>
  ({ id: "u1", directoryId: "s1", role: "operator", roleCheckedAt: now(), ...values }) as Person;
const revision = (mode: StaffPolicy["mode"], role?: "operator" | "admin") => ({
  id: "r1",
  policy: { mode, issuer: "https://login.example.org", clientId: "c", maxAgeSeconds: 600, directory: null },
  links: [{ userId: "u1", subject: "s1", role }],
});
// Only native policies read the database here.
const confirmed = (values: Partial<Person>, active: ReturnType<typeof revision>) =>
  confirmedRole({} as DbOrTx, person(values), active);

describe("confirmedRole", () => {
  it("accepts a directory role from the mode's source, until it expires", async () => {
    for (const [mode, roleSource, other] of [
      ["keycloak", "directory", "sign_in"],
      ["oidc", "sign_in", "directory"],
    ] as const) {
      const active = revision(mode);
      expect(await confirmed({ roleSource }, active)).toBe("operator");
      expect(await confirmed({ roleSource: other }, active)).toBeNull();
      expect(await confirmed({ roleSource: "local" }, active)).toBeNull();
      expect(await confirmed({ roleSource, roleCheckedAt: longAgo }, active)).toBeNull();
      expect(await confirmed({ roleSource, roleCheckedAt: null }, active)).toBeNull();
      expect(mappedRole(person({ roleSource, roleCheckedAt: longAgo }), active)?.expired).toBe(true);
      expect(mappedRole(person({ roleSource, roleCheckedAt: null }), active)).toBeNull();
    }
  });

  it("accepts a local role only as it was assigned; it never expires", async () => {
    const values = { roleSource: "local", roleCheckedAt: longAgo };
    expect(await confirmed(values, revision("local", "operator"))).toBe("operator");
    expect(await confirmed(values, revision("local", "admin"))).toBeNull();
    expect(await confirmed(values, revision("local"))).toBeNull();
    expect(await confirmed({ ...values, roleSource: "directory" }, revision("local", "operator"))).toBeNull();
  });

  it("requires a role and the exact mapped subject", async () => {
    const active = revision("oidc");
    for (const values of [{ role: null }, { role: "owner" }, { directoryId: "s2" }, { directoryId: null }])
      expect(await confirmed({ roleSource: "sign_in", ...values }, active)).toBeNull();
    expect(await confirmed({ roleSource: "sign_in", id: "u2" }, active)).toBeNull();
  });
});
