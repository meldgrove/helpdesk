# Configuration

Every environment variable. Blank values count as unset. Email, Slack,
the IAM connection for ticket requests, the form and the categories are set up in the app, not here
([Admin guide](admin-guide.md)); email, Slack and IAM also with
`cli settings` on the server
([Deployment](deployment.md#settings-from-the-command-line)).

## Required

| Variable             | Description                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`       | PostgreSQL connection, e.g. `postgres://helpdesk:secret@db:5432/helpdesk`.                                                           |
| `APP_URL`            | The public address, e.g. `https://helpdesk.example.org`. Links in emails use it.                                                     |
| `AUTH_SECRET`        | Signs sessions; at least 32 characters (`openssl rand -base64 32`).                                                                  |
| `ENCRYPTION_KEY`     | Encrypts the stored SMTP password and tokens; 32 bytes, base64 (`openssl rand -base64 32`). [Changing it](#changing-encryption_key). |
| `OIDC_ISSUER`        | The sign-in provider's issuer URL, e.g. `https://auth.example.org/realms/acme`.                                                      |
| `OIDC_CLIENT_ID`     | The client registered there.                                                                                                         |
| `OIDC_CLIENT_SECRET` | Its secret.                                                                                                                          |

### Changing ENCRYPTION_KEY

`ENCRYPTION_KEY` takes several keys, separated by commas. The first one
encrypts, all of them decrypt.

1. Create a key: `openssl rand -base64 32`.
2. Set `ENCRYPTION_KEY=<new>,<old>` in `.env` and run `docker compose up -d`.
   `docker compose restart` would keep the old value.
3. Run `docker compose run --rm -T migrate cli rotate-secrets`. It encrypts
   every stored credential again. Repeat it until it reports
   `Encrypted again: 0` and nothing else to do.
4. Set `ENCRYPTION_KEY=<new>` and run `docker compose up -d` again. Keep the old
   key for as long as you keep backups made with it.

The command names what cannot be read: enter that secret again. Until
then, keep the old key.

A value in `sessions` belongs to one sign-in and cannot be entered again: it
goes away when that person signs out or the session ends.

Stored credentials name the format they were encrypted in
(`apps/server/src/core/envelope.ts`). When a release changes the algorithm,
its notes say so; the same command then moves the stored credentials to it.

## Sign-in and roles

Keep the same sign-in mode for web, worker and operator commands.
Existing installations stay with their provider. On a fresh installation,
[IAM passkeys](identity-and-access.md#iam-passkeys) request
`openid profile email groups` with the IAM issuer or `openid profile email`
with ZITADEL. In both cases set `DIRECTORY=oidc`, keep the `groups` claim, leave both
`KEYCLOAK_*` values unset and use exact group names for requesters and
operators. IAM mode ignores both administrative groups and `OIDC_SCOPES`.

| Variable                 | Default                 | Description                                                                                                         |
| ------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `IAM_NATIVE`             | `0`                     | `1` selects IAM passkeys. `0` keeps direct OpenID Connect.                                                          |
| `IAM_BUNDLED`            | `0`                     | Enable [bundled ZITADEL](identity-and-access.md#bundled-zitadel) on a fresh installation.                           |
| `IAM_ORIGIN`             | unset                   | Exact IAM HTTPS origin for bundled ZITADEL or the isolated local pilot.                                             |
| `IAM_ZITADEL_TOKEN`      | unset                   | Dedicated 32-byte hex secret for IAM status checks. Keep private.                                                   |
| `DIRECTORY`              | `oidc`                  | Where roles come from: `keycloak` (Admin API), `oidc` (one verified group claim) or `local` (reviewed assignments). |
| `GROUP_REQUESTERS`       | `/helpdesk/employees`   | Members (and members of subgroups) may send requests. `-` turns the role off.                                       |
| `GROUP_OPERATORS`        | `/helpdesk/operators`   | Operators work on tickets.                                                                                          |
| `GROUP_ADMINS`           | `/helpdesk/admins`      | Admins also edit the form and categories.                                                                           |
| `GROUP_SUPERADMINS`      | `/helpdesk/superadmins` | Superadmins also set up email, Slack and the directory.                                                             |
| `OIDC_GROUPS_CLAIM`      | `groups`                | `DIRECTORY=oidc`: the claim with the groups; a dotted name reads a nested claim (`realm_access.roles`).             |
| `KEYCLOAK_CLIENT_ID`     | `OIDC_CLIENT_ID`        | `DIRECTORY=keycloak`: the client whose service account reads users and groups.                                      |
| `KEYCLOAK_CLIENT_SECRET` | `OIDC_CLIENT_SECRET`    | Its secret.                                                                                                         |
| `DIRECTORY_SYNC_MINUTES` | `15`                    | `DIRECTORY=keycloak`: how often everyone's roles are synced (also at each sign-in).                                 |
| `OIDC_PROVIDER_NAME`     | `single sign-on`        | Shown on the sign-in button ("Sign in with …").                                                                     |
| `OIDC_SCOPES`            | `openid email profile`  | Scopes to request; add `groups` if your provider needs it for the groups claim.                                     |

## The app

| Variable                | Default                              | Description                                                                                       |
| ----------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `APP_NAME`              | `Helpdesk`                           | Shown in the app, emails and Slack messages.                                                      |
| `ATTACHMENTS_DIR`       | `.data/attachments`                  | Where uploaded files are stored; `/data/attachments` in the image. Keep it on a backed-up volume. |
| `APP_ROLE`              | `all`                                | `all`, `web`, `worker` or `migrate`; the image's command sets it.                                 |
| `RUN_MIGRATIONS`        | `false`                              | Apply migrations at start (single-container setups).                                              |
| `TRUST_PROXY`           | `false`                              | Reverse proxies in front that append to `X-Forwarded-For`: `true` (one), a number, or `false`.    |
| `PORT`, `HOST`          | `3000`, `0.0.0.0`                    | Where the web process listens.                                                                    |
| `DATABASE_POOL_SIZE`    | `10`                                 | Database connections per process.                                                                 |
| `LOG_LEVEL`             | `info`                               | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.                                   |
| `WORKER_HEARTBEAT_FILE` | `/tmp/worker-heartbeat` in the image | The worker touches it for health checks.                                                          |
| `UPDATER_URL`           | `http://updater:8080`                | The updater, for the update button ([Deployment](deployment.md#automatic-updates)).               |
| `UPDATER_TOKEN`         |                                      | Recommended: the token the updater's API requires (`openssl rand -hex 32`).                       |

An empty `UPDATER_URL` turns the update button off only where the app reads
its environment directly, as in development: `compose.yaml` uses the default
for an empty value too.

The app sends `UPDATER_TOKEN` to the updater with each request;
`compose.yaml` and `compose.coolify.yaml` also pass it to the `updater`
service, whose API then takes only requests that carry it. Unset or empty:
no token, and the API takes requests from anything on the app's Docker
network ([Protect the update service](deployment.md#protect-the-update-service)).

## Sentry

| Variable                    | Default              | Description                                                              |
| --------------------------- | -------------------- | ------------------------------------------------------------------------ |
| `SENTRY_DSN`                |                      | Error reports, logs and performance data to Sentry; off when unset.      |
| `SENTRY_ENVIRONMENT`        | `NODE_ENV`           | E.g. `production`.                                                       |
| `SENTRY_RELEASE`            | `helpdesk@<version>` | Release images set the version.                                          |
| `SENTRY_TRACES_SAMPLE_RATE` | `0`                  | Share of requests and page loads traced (0 to 1); `0` turns tracing off. |

## Docker Compose

| Variable                                             | Description                                                                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `HELPDESK_VERSION`                                   | The release to run, e.g. `0.1.0`, or a series tag such as `0.1`. With automatic updates, the server writes each version it installs here. |
| `HELPDESK_PORT`                                      | Host port of `web` on `127.0.0.1` (default `3000`), for the reverse proxy.                                                                |
| `POSTGRES_PASSWORD`                                  | With `compose.postgres.yaml`.                                                                                                             |
| `UPDATE_COOLDOWN`, `UPDATE_WINDOW`, `TZ`             | Automatic updates ([Deployment](deployment.md#automatic-updates)).                                                                        |
| `UPDATE_DEPLOY_HOOK_URL`, `UPDATE_DEPLOY_HOOK_TOKEN` | Coolify only: its deploy link and token ([Coolify](coolify.md#automatic-updates)).                                                        |

## Tests only

`SLACK_API_URL` and `MAILERSEND_API_URL` point Slack and MailerSend at
stand-ins.

## Switch between Meldgrove apps

Set `HUB_ORIGIN` to the exact HTTPS origin of Hub, for example
`https://hub.example.invalid`. In Hub set `HELPDESK_ORIGIN` to the
HTTPS origin of Helpdesk. Use different origins without paths or trailing
slashes. Restart both apps. Keep request and response bodies out of
logs. Both servers must reach `POST /api/v1/hooks/switcher` on the other.

The same account must be an explicitly assigned superadmin in both apps.
Both clients must receive the same OpenID Connect issuer and subject.
In **Administration → Integrations**, find **App switcher**, verify the Hub address
and choose **Create connection code**. Within ten minutes, enter the
code in **Hub → Administration → App switcher** for this installation.

The sidebar shows the short app name even in administration. The menu
includes only destinations that confirm current access for that person.
The servers share the issuer and subject for this check. Each destination
still checks sign-in and access. An unavailable app stays hidden.
Switching grants no access to records or AI clients. Personal session
links are no longer used.

Signing out leaves the connection in place. If previously verified
groups expire, Hub can use its existing Keycloak directory to check the
same enabled account against the app's role rules. The app must still
have an active mapping. Helpdesk accepts role groups and their subgroups.
This works with Keycloak directory sync or an external `groups` claim
with full paths.
The result only controls the shortcut. It never renews access.

A superadmin can disconnect from either app. If a server is offline,
disconnect its remaining entry before reconnecting. For more detail see
[Hub's setup guide](https://github.com/meldgrove/hub/blob/main/docs/app-switching.md).
