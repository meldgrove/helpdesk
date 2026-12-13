# Identity and access

Everyone signs in through one OpenID Connect provider. The operator maps
each account. Roles come from verified provider groups or explicit local
assignments.

## Roles

| Role       | May                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Requester  | Send requests, see their own requests (not internal notes), reply.                                |
| Operator   | Also: the board and every ticket, assignment, replies and internal notes, record requests.        |
| Admin      | Also: edit the form and the categories, see people and the directory status.                      |
| Superadmin | Also manage integrations, Hub connections and updates, sync the directory and read the audit log. |

In group modes each role has a group (`GROUP_REQUESTERS`, `GROUP_OPERATORS`, `GROUP_ADMINS`,
`GROUP_SUPERADMINS`). Members of a group and of its subgroups get its role;
a person in several groups gets the highest. Someone in none of the groups
cannot sign in. Operators, admins and superadmins can be assigned to
tickets; every one of them sees every ticket.

## Sign-in

Register a confidential OpenID Connect client with redirect URL
`<APP_URL>/api/auth/callback/oidc`. Use HTTPS in production. Set
`OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. Require PKCE,
discovery with signing keys and signed ID tokens. Keep the `openid` scope.
Remove obsolete `OIDC_PKCE` and `SUPERADMIN_EMAILS` settings.

Sign-in stays locked until a server operator applies a reviewed mapping.
This also applies after upgrading. Include requesters and staff. Only
the issuer and subject identify a person. Email remains a contact address
and can never grant a role, create a link or change an existing account.

## Review and assign accounts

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

## Session limits and offboarding

Set `maxAgeSeconds` from 60 to 3600. A session ends no later than that many
seconds after the ID token was issued, or at token expiry if earlier.
Sign-in is required again. Refresh cannot extend access. A role change
ends existing sessions. A failed group check at sign-in denies access and
clears the previous role. A failed background sync cannot extend a role's
validity. During an outage existing sessions last at most the configured
interval. For immediate removal apply an updated mapping. The worker
skips personal notifications when the recipient no longer has confirmed access.

## Provider replacement and rollback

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

## Local roles (`DIRECTORY=local`)

For a provider without usable groups, select `"mode":"local"`, omit
`source` and add a `role` to each assignment. Choose `requester`,
`operator`, `admin` or `superadmin`. Include a superadmin on initial
setup. Only the server operator can assign roles. Local mode always
requires OIDC. A failed group lookup never activates this mode.

## Keycloak (`DIRECTORY=keycloak`)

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

## Other providers (`DIRECTORY=oidc`)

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
