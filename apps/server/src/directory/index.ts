import type { DirectoryStatus } from "@helpdesk/shared/api/integrations";
import type { Role } from "@helpdesk/shared/roles";
import { config, type Config } from "../config";
import { getDb } from "../db/client";
import { createClaimGroups } from "./claims";
import { roleGroups } from "./groups";
import { createKeycloakClient, type KeycloakClient } from "./keycloak";
import { admit, type SignInGroups, type SignInTokens } from "./sign-in";
import { directoryStatus, syncDirectory } from "./sync";

export type { KeycloakClient, KeycloakUser } from "./keycloak";
export type { SignInTokens } from "./sign-in";

/** Local assignments and directory-backed roles use the same reviewed OIDC bindings. */
export type Directory = {
  readonly mode: DirectoryStatus["mode"];
  admit(userId: string, tokens: SignInTokens, revision: string): Promise<Role | null>;
  readonly sync: DirectorySync | null;
  status(): Promise<DirectoryStatus>;
};

export type DirectorySync = {
  readonly everyMinutes: number;
  /**
   * Updates everyone's role from the role groups and records the outcome for
   * `status`. Fails when Keycloak cannot be read; does nothing (0 people)
   * while another process syncs.
   */
  run(): Promise<{ people: number }>;
  /** Fails with a plain message unless the service account can read every role group. */
  check(): Promise<void>;
};

export function createDirectory(options: { keycloak?: KeycloakClient } = {}): Directory {
  const settings = config();
  const status = (syncMinutes: number | null) => directoryStatus(getDb(), settings.DIRECTORY, syncMinutes);

  if (settings.DIRECTORY === "local") {
    return {
      mode: "local",
      admit: (userId, tokens, revision) => admit(null, userId, tokens, revision),
      sync: null,
      status: () => status(null),
    };
  }
  if (settings.DIRECTORY === "keycloak") {
    // Sync and check get a new client (and token), so fixed permissions count at once.
    const newClient = () => options.keycloak ?? createKeycloakClient();
    let signInClient: KeycloakClient | undefined;
    const groups: SignInGroups = {
      source: "directory",
      read: (_claims, subject) => (signInClient ??= newClient()).userGroups(subject),
    };
    const everyMinutes = settings.DIRECTORY_SYNC_MINUTES;
    return {
      mode: "keycloak",
      admit: (userId, tokens, revision) => admit(groups, userId, tokens, revision),
      sync: {
        everyMinutes,
        run: async () => syncDirectory(newClient()),
        check: async () => {
          const paths = Object.values(roleGroups()).filter((group): group is string => Boolean(group));
          await newClient().check(paths);
        },
      },
      status: () => status(everyMinutes),
    };
  }

  const claimGroups = createClaimGroups();
  const groups: SignInGroups = {
    source: "sign_in",
    read: (claims, subject, tokens, policy) =>
      policy.source ? claimGroups(claims, subject, tokens.accessToken, policy.source) : Promise.resolve([]),
  };
  return {
    mode: "oidc",
    admit: (userId, tokens, revision) => admit(groups, userId, tokens, revision),
    sync: null,
    status: () => status(null),
  };
}

let current: { settings: Config; directory: Directory } | undefined;

/** The directory of the current configuration (a new one when the configuration changes, as in tests). */
export function directory(): Directory {
  const settings = config();
  if (current?.settings !== settings) current = { settings, directory: createDirectory() };
  return current.directory;
}
