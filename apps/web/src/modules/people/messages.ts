import { defineMessages } from "@/i18n";

export const messages = defineMessages({
  en: {
    title: "People",
    description: "Helpdesk accounts and their roles.",
    accessLabel: "Show",
    accessWith: "With access",
    accessWithout: "Without access",
    accessAll: "All",
    search: "Search by name or email",
    colName: "Name",
    colEmail: "Email",
    colRole: "Role",
    colSource: "Role from",
    colLastSignIn: "Last sign-in",
    colChecked: "Role checked",
    sourceDirectory: "Directory sync",
    sourceSignIn: "Sign-in",
    sourceLocal: "Local assignment",
    modeLocal: "The organization assigns Helpdesk roles locally. Sign-in still requires OpenID Connect.",
    changeLocal: "Ask a server administrator to review assignments with the staff command.",
    emptyWith: "No one with access yet",
    emptyWithout: "No one without access",
    emptyAll: "No people yet",
    emptySearch: "No one matches “{q}”",
    emptyOidc: "Assigned accounts get a role after their first sign-in.",
    emptyKeycloak: "Assigned accounts get a role after the next sync or sign-in.",
    directory: "Directory",
    modeKeycloak:
      "Roles come from Keycloak groups, synced every {minutes} minutes and at each sign-in. Mapped staff can be assigned before their first sign-in.",
    modeKeycloakNoInterval:
      "Roles come from Keycloak groups, synced regularly and at each sign-in. Mapped staff can be assigned before their first sign-in.",
    modeNative: "Approved IAM groups grant requester or operator access on first sign-in.",
    changeNative:
      "Admin and superadmin roles require a reviewed assignment and privileged recovery protection in IAM.",
    modeOidc:
      "Roles come from the groups claim at each sign-in. Mapped accounts get a role after their first sign-in.",
    changeRoles:
      "Ask a server administrator to map the account, then assign a group in the identity provider.",
    groups: "Group for each role",
    noGroup: "Not set",
    lastSync: "Last sync",
    neverSynced: "Not synced yet",
    syncOk: "Done",
    syncFailed: "Failed",
    syncPeople: "{count} people",
    syncPeople_one: "1 person",
    check: "Check connection",
    sync: "Sync now",
    checkResult: "Connection check",
    syncResult: "Sync",
  },
});
