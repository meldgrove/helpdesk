# Meldgrove Helpdesk

A self-hosted helpdesk for internal requests. People send a request through
one form that asks the right questions for each case; operators work on
every request on one shared board, reply to the requester and keep internal
notes; requesters follow their requests and get emails at each step.

- **One dynamic form**, edited in the app: pages and questions shown only
  when earlier answers match ("show if"), shown one page at a time. Every
  request has a title, a category and an urgency.
- **One board** with a column per status (New, In progress, Waiting for
  requester, Waiting for others, Done, Canceled), drag and drop, filters by
  category, assignee and urgency, four ticket views and a searchable
  list. Search form answers, replies and internal notes too.
- **Tickets**: assignment, due dates, replies and internal notes, files,
  activity history, reply templates, staff mentions, checklists and links
  between tickets. A requester's reply to a done request reopens it for 14
  days.
- **Sign-in** uses [Meldgrove IAM passkeys](docs/identity-and-access.md#iam-passkeys)
  or a direct OpenID Connect provider. With IAM, approved groups give
  requester or operator access. Admin and superadmin assignments require
  separate review.
- **Email and Slack**: requesters get emails when a request is received,
  answered and done; new tickets are posted to a Slack channel; assignees
  hear about their tickets by email or Slack direct message. Email over
  SMTP or MailerSend, set up in the app or with `cli settings` on the
  server.
- **Identity requests to Meldgrove IAM**: staff ask IAM for a new person
  from a ticket, with a form filled in from its answers; the ticket shows
  IAM's decision and when the accounts are ready.
- English (US); request forms in English or German. Light and dark, works on
  phones.

Hono server, React web app and PostgreSQL in one Docker image, with error
reports and performance data for Sentry.

## Install on Linux

From a trusted release checkout on a new Docker server with systemd,
follow the [guided installation](docs/deployment.md#guided-installation).
It configures the app and verifies automatic Stable updates.

```sh
sudo ./meldgrove install helpdesk
```

## Try it

You need Docker and Node.js 26.

```sh
docker compose -f compose.dev.yaml up -d   # PostgreSQL, Keycloak with test users, Mailpit
cp .env.example .env.local
npm ci
npm run db:migrate
npm run cli -- staff plan < dev/staff.json
# On a fresh database replace HASH with the reviewed plan's review value.
npm run cli -- staff apply --review HASH < dev/staff.json
npm run dev
```

Open http://localhost:5173 and sign in as `erin@example.org` (requester),
`oscar@example.org` (operator), `alma@example.org` (admin) or
`ada@example.org` (superadmin), password `helpdesk-dev`. Emails land in
Mailpit at http://localhost:8028 once a superadmin sets up SMTP
(`localhost`, port `1028`, no security) under Integrations.

## Documentation

- [Deployment](docs/deployment.md): a Linux server (Debian, Ubuntu),
  settings from the command line, sign-in, upgrades, automatic updates,
  backups, Sentry.
- [Coolify](docs/coolify.md): running it on Coolify instead.
- [Configuration](docs/configuration.md): every environment variable.
- [Identity and access](docs/identity-and-access.md): roles, Keycloak and
  other providers.
- [Admin guide](docs/admin-guide.md): the form, categories, email, Slack and
  updates.
- [Architecture](docs/architecture.md): how it works inside.
- [Contributing](CONTRIBUTING.md): development setup, checks, releases.

## License

Copyright 2026 Meldgrove

Licensed under the [GNU Affero General Public License, version 3 only](LICENSE)
(`AGPL-3.0-only`).
