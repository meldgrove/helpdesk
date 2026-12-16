import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, resetConfigForTests } from "./config";

function withUpdaterUrl(value: string | undefined) {
  if (value === undefined) delete process.env.UPDATER_URL;
  else process.env.UPDATER_URL = value;
  resetConfigForTests();
  return config;
}

afterEach(() => withUpdaterUrl(undefined));

describe("UPDATER_URL", () => {
  it("defaults to the updater service of compose.yaml", () => {
    expect(withUpdaterUrl(undefined)().UPDATER_URL).toBe("http://updater:8080");
  });

  it("is off when empty", () => {
    expect(withUpdaterUrl("")().UPDATER_URL).toBe("");
    expect(withUpdaterUrl("  ")().UPDATER_URL).toBe("");
  });

  it("drops a trailing slash", () => {
    expect(withUpdaterUrl("http://127.0.0.1:18087/")().UPDATER_URL).toBe("http://127.0.0.1:18087");
  });

  it("must be an http URL", () => {
    expect(withUpdaterUrl("updater:8080")).toThrow(/UPDATER_URL/);
    expect(withUpdaterUrl("file:///etc/passwd")).toThrow(/UPDATER_URL/);
  });
});

describe("UPDATER_TOKEN", () => {
  afterEach(() => {
    delete process.env.UPDATER_TOKEN;
    resetConfigForTests();
  });

  const withToken = (value: string | undefined) => {
    if (value === undefined) delete process.env.UPDATER_TOKEN;
    else process.env.UPDATER_TOKEN = value;
    resetConfigForTests();
    return config().UPDATER_TOKEN;
  };

  it("is none when unset or empty", () => {
    expect(withToken(undefined)).toBeUndefined();
    expect(withToken("")).toBeUndefined();
    expect(withToken("  ")).toBeUndefined();
  });

  it("drops surrounding spaces", () => {
    expect(withToken(" 0123abcd \n")).toBe("0123abcd");
  });
});

describe("native IAM", () => {
  beforeEach(() => {
    vi.stubEnv("IAM_NATIVE", "1");
    vi.stubEnv("OIDC_ISSUER", "https://login.example.org");
    vi.stubEnv("APP_URL", "https://helpdesk.example.org");
    vi.stubEnv("DIRECTORY", "oidc");
    resetConfigForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigForTests();
  });
  it("pins scopes and never grants admin roles from provider groups", () => {
    vi.stubEnv("OIDC_SCOPES", "openid");
    vi.stubEnv("GROUP_ADMINS", "admins");
    vi.stubEnv("GROUP_SUPERADMINS", "admins");
    expect(config()).toMatchObject({
      OIDC_SCOPES: "openid profile email groups",
      GROUP_ADMINS: null,
      GROUP_SUPERADMINS: null,
    });
  });
  it.each([
    ["DIRECTORY", "local"],
    ["DIRECTORY", "keycloak"],
    ["KEYCLOAK_CLIENT_SECRET", "test-secret"],
    ["KEYCLOAK_CLIENT_ID", "test-client"],
    ["OIDC_GROUPS_CLAIM", "realm.roles"],
    ["OIDC_ISSUER", "https://login.example.org/path"],
    ["OIDC_ISSUER", "http://login.example.org"],
    ["APP_URL", "https://helpdesk.example.org/"],
    ["IAM_NATIVE", "true"],
  ])("rejects incompatible %s", (key, value) => {
    vi.stubEnv(key, value);
    expect(config).toThrow(/Invalid configuration/);
  });
  it("restricts the ZITADEL pilot to a separate token and matching local HTTPS origins", () => {
    const pilot = {
      IAM_NATIVE: "1",
      IAM_ORIGIN: "https://iam.localhost:8443",
      IAM_ZITADEL_TOKEN: "a".repeat(64),
      OIDC_ISSUER: "https://login.localhost:8443",
      APP_URL: "https://helpdesk.localhost:8443",
    };
    for (const [key, value] of Object.entries(pilot)) vi.stubEnv(key, value);
    expect(config().OIDC_SCOPES).toBe("openid profile email");
    for (const [key, value] of [
      ["IAM_NATIVE", "0"],
      ["IAM_ORIGIN", ""],
      ["IAM_ORIGIN", "https://iam.localhost:8443/"],
      ["IAM_ORIGIN", "https://iam.localhost:8444"],
      ["IAM_ZITADEL_TOKEN", ""],
      ["IAM_ZITADEL_TOKEN", "a".repeat(63)],
      ["IAM_ZITADEL_TOKEN", "A".repeat(64)],
      ["OIDC_ISSUER", "https://login.example.invalid:8443"],
      ["APP_URL", "https://helpdesk.localhost:8444"],
    ] as const) {
      vi.stubEnv(key, value);
      resetConfigForTests();
      expect(config).toThrow(/Invalid configuration/);
      vi.stubEnv(key, pilot[key]);
    }
    vi.stubEnv("OIDC_CLIENT_SECRET", pilot.IAM_ZITADEL_TOKEN);
    expect(config).toThrow(/Invalid configuration/);
  });
  it("can close ordinary enrollment without removing the reviewed superadmin", () => {
    vi.stubEnv("GROUP_OPERATORS", "-");
    vi.stubEnv("GROUP_REQUESTERS", "-");
    expect(config()).toMatchObject({ GROUP_OPERATORS: null, GROUP_REQUESTERS: null });
  });
  it("keeps loopback HTTP out of production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OIDC_ISSUER", "http://127.0.0.1:8080");
    expect(config).toThrow(/OIDC_ISSUER/);
  });
});

describe("bundled ZITADEL registration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigForTests();
  });

  it("only enables the bundle with dedicated credentials and separate canonical HTTPS origins", () => {
    const registration = {
      APP_URL: "https://helpdesk.example.org",
      IAM_NATIVE: "1",
      IAM_BUNDLED: "1",
      IAM_ORIGIN: "https://iam.example.org",
      IAM_ZITADEL_TOKEN: "b".repeat(64),
      OIDC_ISSUER: "https://login.example.org",
      OIDC_CLIENT_ID: "helpdesk",
      OIDC_CLIENT_SECRET: "different",
    };
    for (const [field, value] of Object.entries(registration)) vi.stubEnv(field, value);
    resetConfigForTests();
    expect(config()).toMatchObject({ IAM_BUNDLED: true, OIDC_SCOPES: "openid profile email" });
    for (const [field, invalid] of [
      ["IAM_BUNDLED", "0"],
      ["IAM_BUNDLED", "yes"],
      ["IAM_NATIVE", "0"],
      ["IAM_ZITADEL_TOKEN", ""],
      ["IAM_ZITADEL_TOKEN", "B".repeat(64)],
      ["OIDC_CLIENT_SECRET", registration.IAM_ZITADEL_TOKEN],
      ["IAM_ORIGIN", registration.OIDC_ISSUER],
      ["OIDC_ISSUER", registration.APP_URL],
      ["APP_URL", registration.IAM_ORIGIN],
      ["IAM_ORIGIN", ""],
    ] as const) {
      vi.stubEnv(field, invalid);
      resetConfigForTests();
      expect(config).toThrow();
      vi.stubEnv(field, registration[field]);
    }
    for (const field of ["APP_URL", "OIDC_ISSUER", "IAM_ORIGIN"] as const) {
      for (const invalid of [
        "http://service.example.org",
        "https://127.0.0.2",
        "https://[::1]",
        "https://localhost",
        "https://login.localhost",
        "https://iam.example.org.",
        "https://SERVICE.example.org",
        "https://service.example.org:443",
        "https://service.example.org:8443",
        "https://service.example.org/",
        "https://user@service.example.org",
        "https://service.example.org/path",
        "https://service.example.org?next",
        "https://service.example.org#next",
        " https://service.example.org",
      ]) {
        vi.stubEnv(field, invalid);
        resetConfigForTests();
        expect(config).toThrow();
      }
      vi.stubEnv(field, registration[field]);
    }
  });
});
