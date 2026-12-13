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
