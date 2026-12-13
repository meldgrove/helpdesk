# Coolify

For the person who runs the helpdesk on [Coolify](https://coolify.io)
instead of on a Linux server of its own. Coolify uses
`compose.coolify.yaml`: the services of `compose.yaml`, without a host port,
pulling the images at every deploy, and with an `updater` that calls
Coolify's deploy link. Requirements, health checks, the update button,
backups, Sentry, logs and hardening are the same as on a server: see
[Deployment](deployment.md). Every environment variable is described in
[Configuration](configuration.md).

## Setup

1. **Database:** create a PostgreSQL resource (16 or later) and copy its
   internal URL.
2. **Application:** create a Docker Compose resource from the public
   repository `https://github.com/meldgrove/helpdesk`, branch `stable`,
   Docker Compose location `/compose.coolify.yaml`. Under Advanced, set Auto
   deploy to "Manual deployments only", so that only releases deploy, and
   turn on "Connect To Predefined Network", so that the app reaches the
   database.
3. **Domain:** assign the domain, such as `https://helpdesk.example.org`, to
   `web`, port 3000.
4. **Register the app at your provider** with the redirect URL
   `<APP_URL>/api/auth/callback/oidc` ([Identity and access](identity-and-access.md)).
5. **Environment variables** of the resource: `HELPDESK_VERSION` (a series
   such as `0.1`, see [Automatic updates](#automatic-updates)), `APP_URL`
   (the domain), `DATABASE_URL` (the database's internal URL), new secrets
   (`openssl rand -base64 32` for `AUTH_SECRET` and `ENCRYPTION_KEY`;
   `openssl rand -hex 32` for `UPDATER_TOKEN`, which protects the update
   service), the `OIDC_*` values, `DIRECTORY` and the group settings when used
   ([Identity and access](identity-and-access.md)).
6. **Deploy**, then [review the mapping](identity-and-access.md#review-and-assign-accounts)
   in the `web` terminal. Run `cli staff status`, then `cli staff plan`
   and `cli staff apply --review HASH`. Paste the mapping and press Ctrl-D
   for each of the last two commands. Open `APP_URL` and sign in.
7. **Continue in the app** ([Admin guide](admin-guide.md)): set up email and
   Slack, then the categories and the form. Email, Slack and Meldgrove IAM
   can also be set in a terminal instead:
   [Settings from the command line](#settings-from-the-command-line).
8. **Automatic updates:** set them up as [below](#automatic-updates).

## Settings from the command line

In the resource, open **Terminal**, choose the `web` container and run
`cli settings list`. `cli settings apply <name>` saves a JSON body from
stdin, as the Integrations page does: paste the body (the terminal does not
show it), then press Ctrl-D. Do not type the body into the shell itself,
for example as a heredoc: the shell's history would keep the secret. The
commands, the setting names and an example body for each are in
[Deployment](deployment.md#settings-from-the-command-line).

## Upgrades

1. Read the release notes. Releases with **Upgrade steps needed** start a
   new series and list what to do.
2. Take the steps, then change `HELPDESK_VERSION` in the resource's
   environment variables to the new series and redeploy. Coolify reads
   `compose.coolify.yaml` from `stable`, which is at the newest release.

## Backups

For [Meldgrove Backups](deployment.md#backups), set `BACKUP_URL` and
`BACKUP_TOKEN` (from the app's source in Backups) in the resource's
environment variables and redeploy. Each deploy pulls the backup agent's
image.

## Automatic updates

With a deploy hook, superadmins can choose **Stable** or **Manual only**
in **Updates**. The hook redeploys the configured tag. It cannot pin a
specific Unstable or main image. Manual only stops automatic calls to the
hook and keeps the in-app install button available. Disable other automatic
redeployments. A separate deployment can still pull a newer image.

Set `HELPDESK_VERSION` to a release series such as `0.1` for automatic
updates within that series. The old `preview` tag stays frozen. Check
upgrade steps and database compatibility before changing the tag.
`UPDATE_COOLDOWN`, `UPDATE_WINDOW` and `TZ` work as
on a server ([Automatic updates](deployment.md#automatic-updates)). Set up
backups first: migrations run without anyone watching.

1. Under Settings > Advanced, turn on API Access if it is off.
2. Under Keys & Tokens > API Tokens, create a token with only the `deploy`
   permission; clear `read`. Coolify shows it only once.
3. In the Helpdesk resource, select Webhooks and copy Deploy Webhook.
4. In the resource's environment variables, set `UPDATE_DEPLOY_HOOK_URL` to
   the webhook and `UPDATE_DEPLOY_HOOK_TOKEN` to the token, then redeploy.

The `updater` log then names the tag it watches.

### Protect the update service

Recommended for resources set up before `UPDATER_TOKEN` existed; without
it, everything works as before. In the resource's environment variables,
add `UPDATER_TOKEN` with a new value (`openssl rand -hex 32`), then
redeploy: Coolify reads the newest `compose.coolify.yaml` from `stable`,
which passes the token to the app and the updater. With an exact version in
`HELPDESK_VERSION`, set it to the release that brings `UPDATER_TOKEN` or a
newer one first: an older helpdesk cannot send the token. **Administration →
Updates** warns until the updater takes only requests with the token
(updater 0.2.4 and later).

## Moving an existing resource

Resources set up before `compose.coolify.yaml` existed read
`/compose.yaml`. That file is made for a server now: it has no deploy link
and does not pull the images again, so automatic updates stop with it. Once
the release that brings `compose.coolify.yaml` is out (its release notes
name this step):

1. In the resource's configuration, set Docker Compose Location to
   `/compose.coolify.yaml` and save.
2. Keep the environment variables. Change `HELPDESK_VERSION` when the
   release starts a new series.
3. Redeploy. The services and volumes keep their names, so the data stays.
