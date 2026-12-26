# Identity and access

Choose one sign-in provider per installation. New setups can use
[IAM passkeys](#iam-passkeys). Existing installations keep their provider,
including [direct OpenID Connect](#direct-openid-connect). All modes identify a person
by the issuer and exact subject. Email never links accounts.

Opening a protected page without a local session checks the shared
login once. With an active login and access to Helpdesk, the requested
page opens directly. Otherwise sign in or check the error shown.
The app switcher, bookmarks and direct links work the same way.

For Keycloak or another external provider, register `<APP_URL>/` as
the exact post-logout redirect URI, including the final slash. **Sign
out** ends the app session and sends this browser to the provider's
end-session endpoint on the issuer origin. If the app cannot start
shared sign-out, including for sessions created before the upgrade,
sign out at the provider too. Other apps can keep their own sessions
until notified or until those sessions expire.

## Roles

| Role       | May                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| Requester  | Send requests, see their own requests (not internal notes), reply.                                      |
| Operator   | Also work on all tickets, use shared templates, manage private replies, mention staff and link tickets. |
| Admin      | Also edit the form, categories and shared templates and see people and the directory status.            |
| Superadmin | Also manage integrations, Hub connections and updates, sync the directory and read the audit log.       |

## IAM passkeys

Use this option on a **fresh installation**. Existing Helpdesk databases
stay on their current provider. This feature is independent of the IAM
integration for identity requests from tickets.

1. An IAM superadmin registers a confidential Helpdesk client. Set the
   redirect URL to `<APP_URL>/api/auth/callback/oidc`, the post-logout
   return URL to `<APP_URL>/sign-in` and the back-channel logout URL to
   `<APP_URL>/api/auth/backchannel-logout`. Allow authorization code flow,
   S256 PKCE, `client_secret_post`, RS256 and the scopes `openid profile email groups`.
   Approve the name, email and ordinary groups for this app. Mark people
   assigned Helpdesk admin or superadmin rights for privileged recovery in
   IAM before their first sign-in.
2. Set the same environment for web and worker. Use exact HTTPS origins
   without trailing slashes. Only local development and tests allow HTTP
   on loopback. Keep the client secret private. Remove Keycloak service
   credentials. Example values for a client registered as `helpdesk` follow.

   ```dotenv
   IAM_NATIVE=1
   APP_URL=https://helpdesk.example.org
   OIDC_ISSUER=https://login.example.org
   OIDC_CLIENT_ID=helpdesk
   OIDC_CLIENT_SECRET=replace-with-the-registered-secret
   OIDC_PROVIDER_NAME=Meldgrove IAM
   DIRECTORY=oidc
   GROUP_REQUESTERS=helpdesk-requesters
   GROUP_OPERATORS=helpdesk-operators
   ```

3. Verify the first superadmin's exact subject for this client with the
   IAM administrator. Keep the reviewed file private. An initial
   `staff.json` could look like this.

   ```json
   {
     "policy": {
       "issuer": "https://login.example.org",
       "clientId": "helpdesk",
       "mode": "oidc",
       "native": true,
       "source": "id_token",
       "maxAgeSeconds": 600
     },
     "assignments": [
       {
         "email": "admin@example.org",
         "name": "Administrator",
         "subject": "verified-iam-subject",
         "role": "superadmin"
       }
     ]
   }
   ```

4. Review the plan before applying it. Replace `HASH` with the returned
   review value.

   ```sh
   docker compose exec -T web cli staff plan < staff.json
   docker compose exec -T web cli staff apply --review HASH < staff.json
   docker compose exec -T web cli staff status
   ```

IAM approval and an exact group match create ordinary accounts on first
sign-in. Operators take precedence over requesters. Set a group to `-`
to disable its role. Set both to `-` to allow only reviewed admins and
superadmins. Subgroups and administrative group names confer no additional
rights. A matching email on another account blocks creation. Only a
reviewed `admin` or `superadmin`
assignment grants privileged access. Both the signed token and the current
IAM status must confirm privileged recovery protection for those accounts.

For later changes run `staff status` and include **all** existing links,
including ordinary accounts created at sign-in. The `assignedRole` field
shows the reviewed assignment even if IAM suspended the account. Use
`{"userId":"APP-USER-UUID","subject":"IAM-SUBJECT"}` for those accounts.
Add `role` only for an admin or superadmin. Keep a superadmin assigned.
Move removed account IDs to `unassigned`. Each apply signs everyone out.
An unassigned subject stays reserved and requires explicit reactivation
with `"enable":true`. Tickets and ownership stay intact.

Sessions end 12 hours after IAM authentication. Sensitive changes require
a verification within five minutes. Follow the prompt, then retry the
change. Helpdesk checks IAM status silently for each browser and for the
person behind app-switcher and worker requests. Set `maxAgeSeconds` from
60 to 600. A missing or failed response cannot extend that deadline.
Changed groups or permissions require a new sign-in.

**Sign out** ends this browser's session across IAM and its connected
Meldgrove apps. Other devices stay signed in. Signed logout messages can
also revoke every session for one person after a reduction in access.
Session revocation leaves the reviewed subject and ticket history in place.

### Bundled ZITADEL

On a fresh installation, select Helpdesk in the
[bundled IAM installer](https://github.com/meldgrove/iam/blob/main/docs/bundled.md).
Transfer only the private `clients/helpdesk.env` file to the Helpdesk
operator. Use its settings with [manual setup](deployment.md#setup).
The installer registers the three addresses above and creates a dedicated
IAM status token. Keep it separate from the OIDC client secret. ZITADEL
verifies passkeys. Helpdesk requests `openid profile email`.

Use the IAM passkey settings above with the ZITADEL issuer, client ID
and secret. Keep `IAM_NATIVE=1`, `DIRECTORY=oidc` and the approved group
names. Add these settings to the web, worker and CLI environments.

```dotenv
IAM_BUNDLED=1
IAM_ORIGIN=https://iam.example.org
IAM_ZITADEL_TOKEN=<64 lowercase hex characters>
```

Use three distinct HTTPS DNS names for Helpdesk, ZITADEL and IAM without
a port, path or trailing slash. Use the native mapping above with the
ZITADEL issuer, client ID and numeric subjects. Include ordinary users
without a role if their ID tokens lack a name or email. The staff command
pins the three origins and client. A mismatch blocks access and policy
changes. Existing installations cannot switch to or from the bundle.

IAM verifies each browser's passkey session at `/api/v1/bundled/status`.
Only that response supplies groups, the access revision and recovery
protection. Privileged roles still require a reviewed local assignment.
The same 12-hour limit and 60–600 second check interval apply. Signed
back-channel logout requires the browser session ID. Permission changes
also affect app switching and queued notifications at the next check.

#### IAM access groups

On a bundled installation, set `GROUP_REQUESTERS=helpdesk-requesters`
before reviewing the staff mapping. Keep `GROUP_OPERATORS` separate.
If the group settings change, review and apply the full mapping again.
In [IAM access groups](https://github.com/meldgrove/iam/blob/main/docs/access.md#switch-sign-in-one-app-at-a-time),
select Helpdesk and `helpdesk-requesters`. Under **Applications**, review
the switch for Helpdesk. It replaces individual approvals for linked
people. Check who needs the operator role before confirming. IAM access
groups currently grant only requester access to Helpdesk.

Independent administrators keep their individual approvals. Changed
approvals require a new sign-in at the next check, even when the group
name stays the same. The same issuer and subject keep the same account
and ticket history.

### Isolated ZITADEL pilot

Use a new disposable database. Leave `IAM_BUNDLED` off. Keep `IAM_NATIVE=1`
and `DIRECTORY=oidc`. Set `APP_URL=https://helpdesk.localhost:PORT`,
`OIDC_ISSUER=https://login.localhost:PORT` and
`IAM_ORIGIN=https://iam.localhost:PORT` with the same HTTPS port. Set
`IAM_ZITADEL_TOKEN` to Helpdesk's read-only IAM credential, 32 random bytes
as 64 lowercase hex characters. Generate it separately from the OIDC client
secret. Use the same configuration for the web process, worker and CLI.

Register the client with ZITADEL and review the exact subjects using the
staff commands above. Keep `"source": "id_token"` for identity. Include
ordinary users in the mapping without a role if the ID token lacks their
name or email. The review pins the IAM origin and client to this pilot.
Changing an existing installation to or from the pilot is refused.

Helpdesk requests `openid profile email`. Only IAM's `/pilot/status` response
supplies groups, authorization revision and privileged recovery protection.
Helpdesk checks the issuer, client and subject on sign-in and at every
renewal. Privileged access still requires a reviewed local assignment.
The same session and recheck deadlines apply.

## Direct OpenID Connect

The following settings and account review process apply with `IAM_NATIVE=0`
or when it is unset.

In group modes each role has a group (`GROUP_REQUESTERS`, `GROUP_OPERATORS`, `GROUP_ADMINS`,
`GROUP_SUPERADMINS`). Members of a group and of its subgroups get its role;
a person in several groups gets the highest. Someone in none of the groups
cannot sign in. Operators, admins and superadmins can be assigned to
tickets; every one of them sees every ticket.

### Sign-in

Register a confidential OpenID Connect client with redirect URL
`<APP_URL>/api/auth/callback/oidc`. Use HTTPS in production. Set
`OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. Require PKCE,
discovery with signing keys and signed ID tokens. Keep the `openid` scope.
Remove obsolete `OIDC_PKCE` and `SUPERADMIN_EMAILS` settings.

Sign-in stays locked until a server operator applies a reviewed mapping.
This also applies after upgrading. Include requesters and staff. Only
the issuer and subject identify a person. Email remains a contact address
and can never grant a role, create a link or change an existing account.

### Review and assign accounts

1. Run `docker compose exec -T web cli staff status` in a private terminal.
   It shows app user IDs and contact addresses. Verify each person's
   issuer and subject (`sub`) for this client with the provider administrator.
   Use email only as a review hint. Keep a private copy of each mapping.
2. Select `DIRECTORY=keycloak`, `oidc` or `local` as described below.
   Set `policy.mode` to that exact value. Enter the configured issuer and
   client ID in `staff.json`. This example creates a **new** account.

   ```json
   {
     "policy": {
       "issuer": "https://sso.example.org/realms/staff",
       "clientId": "helpdesk",
       "mode": "oidc",
       "source": "id_token",
       "maxAgeSeconds": 1800
     },
     "assignments": [
       { "email": "admin@example.org", "name": "Administrator", "subject": "verified-provider-subject" }
     ],
     "unassigned": []
   }
   ```

3. For an **existing** account replace the entry with
   `{"userId":"APP-USER-UUID","subject":"PROVIDER-SUBJECT"}`. Keep the app
   ID to preserve tickets, assignments, attachments and audit history.
   For both group modes include the first superadmin and verify the
   corresponding group membership. The mapping alone confers no role.
   Include existing directory users even if they have never signed in.
   Before upgrading from `SUPERADMIN_EMAILS`, verify the superadmin's
   membership in `GROUP_SUPERADMINS` at the provider.
4. Include every assigned or active account in `assignments` or put its app
   ID in `unassigned` to remove access. An empty `assignments` list can
   revoke all access after setup. Initial migrations and provider changes
   cannot enable a previously unassigned account. Enabling one requires
   a separate review with `"enable":true` on its entry under the same issuer.
   A subject once linked to a different person on this issuer cannot be reused.
5. Dry-run the mapping and check the proposed account IDs, roles and
   removals against the file. Substitute the returned `review` hash for
   `HASH`. An outdated review fails.

   ```sh
   docker compose exec -T web cli staff plan < staff.json
   docker compose exec -T web cli staff apply --review HASH < staff.json
   docker compose exec -T web cli staff status
   ```

6. Apply ends browser sessions and pending sign-ins. Test the assigned
   superadmin, a requester and an unassigned account. In group modes,
   accounts receive roles after a successful sign-in or Keycloak sync.
   Existing ticket ownership and integration credentials stay in place.

### Session limits and offboarding

Set `maxAgeSeconds` from 60 to 3600. A session ends no later than that many
seconds after the ID token was issued, or at token expiry if earlier.
Sign-in is required again. Refresh cannot extend access. A role change
ends existing sessions. A failed group check at sign-in denies access and
clears the previous role. A failed background sync cannot extend a role's
validity. During an outage existing sessions last at most the configured
interval. For immediate removal apply an updated mapping. The worker
skips personal notifications when the recipient no longer has confirmed access.

### Provider replacement and rollback

Keep the previous configuration and mapping. Before a first upgrade,
back up the database. Prefer migrating existing accounts on the original
provider first. When replacing the provider during that upgrade, verify
and enter the former issuer in the top-level `legacyIssuer` field. Without
it, previous subjects are reserved on the configured issuer.

Restart web and worker processes with the new provider, client or group
rules. Sign-in remains locked until the reviewed mapping matches. Use
existing app IDs and verified new subjects. Test sign-in and ticket
ownership and confirm removed accounts stay out. To roll back, restore
the former settings, restart both processes and run
`docker compose exec -T web cli staff rollback --revision UUID` with the
**current** revision from `staff status`. Only accounts assigned in both
revisions return. If none remain or no previous reviewed mapping exists,
review and apply a corrected mapping.

### Local roles (`DIRECTORY=local`)

For a provider without usable groups, select `"mode":"local"`, omit
`source` and add a `role` to each assignment. Choose `requester`,
`operator`, `admin` or `superadmin`. Include a superadmin on initial
setup. Only the server operator can assign roles. Local mode always
requires OIDC. A failed group lookup never activates this mode.

### Keycloak (`DIRECTORY=keycloak`)

The app reads the role groups through the Keycloak Admin API: every
`DIRECTORY_SYNC_MINUTES` (default 15) for everyone, and at each sign-in for
the person signing in. Mapped staff in the groups can be assigned to tickets
before their first sign-in. Someone removed from the groups loses access at
the next sync, sign-in or expiry. Omit `source` from the policy. Keep the
sync interval shorter than the maximum age.

1. Create the groups, e.g. `/helpdesk/employees`, `/helpdesk/operators`,
   `/helpdesk/admins` and `/helpdesk/superadmins`, and set the `GROUP_*`
   variables to their paths. To let all mapped people send requests,
   point `GROUP_REQUESTERS` at a group everyone is in.
2. Create a confidential OpenID Connect client (standard flow) with the
   redirect URL above.
3. In the client, turn on **Service account roles**, and under **Service
   account roles** assign the role `view-users` of the client
   `realm-management`. (Or use another client for this:
   `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET`.)
4. Keycloak 26.8.2 and later: under that client's **Client scopes**, add
   `kc-admin-api` as a **Default** scope. The Admin API refuses tokens
   without the audience it adds (HTTP 401).
5. Set `DIRECTORY=keycloak` and `OIDC_ISSUER=https://<host>/realms/<realm>`.

Superadmins can check the connection and start a sync on the **People**
page. When upgrading Keycloak, check the service account scope in step 4.
A failed API check refuses sign-in, even for an existing administrator.

### Other providers (`DIRECTORY=oidc`)

Choose exactly one source in the policy, `id_token` or `userinfo`.
The app reads `OIDC_GROUPS_CLAIM` (default `groups`) only from that source.
UserInfo must identify the same person as the ID token. A missing or
unreadable claim denies access. A changed group takes effect at the next
sign-in or expiry.

Set the `GROUP_*` variables to the values the claim holds:

| Provider           | Groups claim                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Keycloak           | Client scope or mapper "Group Membership", claim `groups`, full group path on: values like `/helpdesk/operators`.                     |
| Microsoft Entra ID | Token configuration → groups claim: values are group object IDs (set `GROUP_*` to them), or app roles with `OIDC_GROUPS_CLAIM=roles`. |
| Authentik          | Scope `profile` includes `groups` (group names).                                                                                      |
| Authelia, Zitadel  | Request the groups scope (`OIDC_SCOPES=openid email profile groups`); check the claim name in the provider's documentation.           |

A group value counts for a configured group when it is the same, or a
subgroup path below it (`/helpdesk/operators/finance` counts for
`/helpdesk/operators`). Leading and trailing slashes do not matter.
