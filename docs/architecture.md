# Architecture

How the helpdesk works inside, for contributors. `AGENTS.md` has the code
rules.

## Processes

One Docker image, one Node.js entry point (`apps/server/src/main.ts`);
`APP_ROLE` picks what runs:

- **web**: the Hono server: the JSON API under `/api/v1`, sign-in under
  `/api/auth` (Better Auth), health checks under `/-/`, and the built web
  app. It also removes unused uploads every hour.
- **worker**: sends queued emails and Slack messages (woken by PostgreSQL
  `NOTIFY`, at least every 5 seconds), syncs roles from Keycloak
  (`DIRECTORY=keycloak`), asks Meldgrove IAM about identity requests every
  5 minutes and removes old notifications.
- **migrate**: applies the Drizzle migrations under an advisory lock and
  creates the default form and category.
- **all**: web and worker in one process.

`node --import dist/instrument.mjs` starts Sentry before the app loads, so
HTTP, Hono, database and outgoing calls can be traced.

The image's command `cli` runs the operator command (`src/cli.ts`, bundled
as `dist/cli.mjs`; `/usr/local/bin/cli` in the image): `cli settings`
lists, shows, applies and tests the settings of the Integrations page. The
routes and the command call the same functions (`src/integrations/`,
`src/identity/settings.ts`); the command acts as the `operator`
(`OperatorPrincipal`), which only it creates, with a superadmin's rights.
It reads bodies from stdin, prints only its output on stdout and logs to
stderr, starts no server or worker, and loads without Sentry.

## Data

PostgreSQL holds everything except uploaded files, which live in
`ATTACHMENTS_DIR` under generated names.

- `users` (+ Better Auth's `sessions`, `accounts`, `verifications`):
  everyone the sign-in or the directory sync knows, with their `role`
  (null: no access), where it came from, and how they want to be notified.
- `form_versions`: every published version of the form (JSON, with its
  language). The highest version is the form; tickets point to the version
  they were sent with.
- `categories`: the category question's answers, with a default assignee.
- `tickets`: number (identity), title, status, urgency, category,
  requester, assignee, due date, board rank, revision, and the answers as
  asked (`StoredAnswer[]`, labels included).
- `ticket_messages` (public replies and internal notes), `ticket_events`
  (activity, ordered by `seq`), `attachments`.
- `templates` holds shared checklist and reply definitions and each staff
  member's private replies. The service copies matching checklist items onto
  the ticket at creation. It checks rules against the form's visible questions
  and validated values. Checklist edits use the ticket revision.
- `ticket_links` stores each pair once, from the lower number's perspective.
  The service locks tickets in number order and records both events together.
- `mentions` records each mentioned staff member and when they acknowledged
  the note. Staff views and counts use the same predicates in `tickets/queries.ts`.
  Requester responses exclude notes, mentions, checklists and links.
- `notifications`: the outbox of emails and Slack messages.
- `settings`: email, Slack and IAM settings (secrets encrypted with
  `ENCRYPTION_KEY`), the last directory sync.
- `identity_requests`: requests to Meldgrove IAM sent from a ticket, with
  what IAM last said.
- `audit_log`: changes by admins, superadmins and the operator command.

## The form

`packages/shared/src/form.ts` holds the model and its rules, used by the web
app (page by page) and the server (the whole submission):

- `visibleForm(definition, answers)`: the shown pages and questions, in one
  pass; conditions may only look back, and a hidden question counts as
  unanswered.
- `validateAnswers`: checks the shown questions only and drops everything
  else, so hidden questions are never required or stored.
- `definitionProblems`: what keeps a definition from being published (system
  questions on page 1, rules referring to earlier questions, choices).

## Tickets

`apps/server/src/tickets/service.ts` makes every change in one transaction:
it locks the ticket, checks the revision the person saw (`409
ticket_changed`), writes the change and its `ticket_events`, and queues the
notifications (`notifications/enqueue.ts`, `Outbox`). Creating a ticket uses
a submission key, so a repeated send creates one ticket. A board move gives
the moved ticket a rank between its new neighbors (`tickets/board-order.ts`)
without touching the revision (a layout change). It rarely writes other
tickets: each new rank rewrites the ticket's row and its index entries.

`tickets/queries.ts` reads tickets. The board is one query; cards and rows
leave out the answers, which are most of a ticket's size. Text search
(`tickets/search.ts`) finds parts of words through trigram indexes
(PostgreSQL's `pg_trgm`). It asks each place a text can be in separately,
because one condition over several tables reads every ticket.

## Identity requests

`identity/iam.ts` calls IAM's API for other apps
(`<url>/api/integration/v1/identity-requests`, IAM's `docs/api.md`) with
the stored API key. `identity/service.ts` saves a send before calling IAM
(status `sending`, the exact details in `payload`; the dialog's submission
key is the row's id and IAM's `externalId`, `helpdesk:<id>`) and delivers
it: the send itself, "Send again", and the worker every 5 minutes, always
with the stored details, so IAM keeps one request (IAM also refuses the
reference with other details). Each delivery holds the row's lock while it
asks IAM and writes the answer, so two deliveries of one request never
overlap (the worker skips a locked row). IAM's confirmation sets `iam_id`, drops the
payload and records `identity_requested`; a refusal (422, or 409
`reference_reused` / `request_closed`) marks it `refused` (never deleted;
the send answers `iam_refused` with IAM's field messages, and the dialog
sends the corrected details under a new key); no
clear answer keeps it `sending` with `last_error`, and after a day Sentry
gets one error. `syncIdentityRequests` (worker) also asks IAM about
requests that are open or approved without ready accounts (`active`). Each
answer is saved under the row's lock and only when it is about this row
(`externalId`) and not older than what the row knows (a decided request
never opens again). A cancel first checks that the request at that ID is
still this row's. The stored API key goes only to the address it was
entered for: changing the address needs the key again.

## Notifications

`Outbox.flush` writes the rows (leaving out channels that are not set up)
and calls `pg_notify`. The worker claims due rows with `FOR UPDATE SKIP
LOCKED` and a lease, sends them through `notifications/transports.ts` (SMTP
with nodemailer, MailerSend's API, Slack's Web API), and retries temporary
failures with backoff (5 attempts); permanent ones (a bad token, a rejected
address) fail at once. A Slack direct message finds the person by email and
falls back to an email.

`packages/shared/src/notifications.ts` lists every kind of notification and
whether it is for the requester or for staff: `Outbox` accepts only matching
kinds, the worker sends staff kinds only to current staff, and the
deliveries list names each one.

On shutdown the worker finishes the current delivery and records its
outcome. The next worker takes the remaining notifications. Compose allows
one minute before a forced stop. If a send succeeds but the worker dies
before saving the result, the next worker can send it again after the lease
expires.

## Database restarts

The Meldgrove Updater restarts PostgreSQL during updates. The worker (sending,
directory sync, removing old notifications) and the web process's removal of
unused uploads then log a warning and try again after 5, 10, 20, then every
30 seconds (`db/outage.ts`); a scheduled job tries for up to 5 minutes, then
waits for its next run. A notification claimed when the connection dropped
keeps its lease and is sent again when the lease ends (2 minutes). A database
unreachable for more than 5 minutes is an error in Sentry, once per outage.
Other errors are reported as before.

## Keycloak restarts

When Keycloak cannot be reached or returns HTTP 502, 503 or 504, the
scheduled directory sync logs a warning and tries again at the next
interval. With Sentry enabled, two consecutive failed runs trigger a cron
alert. A rejected service account or missing permission still logs an error.

## Sign-in and roles

For direct OIDC, Better Auth verifies the ID token and uses PKCE. The callback and session
belong to one revision of the [reviewed account mapping](identity-and-access.md).
Sign-in uses the issuer and subject, with automatic sign-up and email linking
disabled. The directory checks one explicit group source, or the operator
assigns local roles. The Keycloak sync updates only mapped subjects.
`auth/resolve.ts` checks the active revision, session age and current role
on every request. A role change revokes sessions. No provider tokens are
kept. `auth/access.ts` decides whether a person's role is still confirmed
without a browser session: for the worker, before it sends a personal
notification, and for the app switcher.

With IAM passkeys, `auth/oidc.ts` uses `openid-client` for signed OIDC code
flow with PKCE and Better Auth for the session cookie. One-use state and
the verifier live in the database. The ID token is retained only inside
an encrypted logout URL. Browser sign-out posts the hint to the issuer.
`auth/logout.ts` verifies signed logout tokens with `jose`, records their
digests and revokes either one browser or the entire subject. The mapping
can gain ordinary subject links at sign-in. Privileged links require
explicit review and IAM recovery protection. `auth/native.ts` tracks the
last verified permissions revision per person and a separate deadline
for each browser. The switcher and worker verify the person independently
of browser sessions.

## Web app

`apps/web/src/modules/<area>` holds each area's routes, pages, queries and
texts (`requests`, `board`, `tickets`, `form-editor`, `people`,
`integrations`, `audit`, `updates`, `profile`). `routes/app.tsx` loads the signed-in
person and gates pages by role (`requireRole`); the server checks access
again on every request. `components/query-view.tsx` shows what a query
loaded and keeps it when a background refresh fails; everything with input
that waits for a query goes into it.

Each page's code is its own file (`lib/lazy-page.ts`), loaded with the page
or when the pointer is on a link to it. The build writes `.br` and `.gz`
versions (`scripts/precompress.mjs`), which the server sends; long API
answers use `longJson` (`http/compress.ts`). The board renders the first
cards of each column and more while it is scrolled
(`board/use-card-window.ts`), since every rendered card takes part in a drag.

## Updates

The `updater` service of `compose.yaml` (the Meldgrove Updater) finds and
installs new versions. `modules/updates.ts` checks the superadmin role,
records installations and channel changes in the audit log, and leaves the
rest to `createUpdatesHandler` of `@meldgrove/ui/updates/server`: it checks
the body, asks the updater's API at `UPDATER_URL` with `UPDATER_TOKEN` (with
timeouts), and answers with its status. The update button and the Updates
page come from the same package: `modules/updates/updates.tsx` gives
superadmins its `UpdatesProvider`, which the header button and
`/admin/updates` share. It derives what to show from that status and follows
an installation through the restart.

## Sentry

Errors, warnings and errors as logs, traces (with
`SENTRY_TRACES_SAMPLE_RATE`) and cron check-ins. `redactErrorReport` and
`redactLog` in `packages/shared/src/error-reports.ts` keep only code
locations, error types, ids and codes: no personal data, request data or
error messages. Release builds upload source maps found by debug IDs
(`scripts/inject-debug-ids.mjs`).
