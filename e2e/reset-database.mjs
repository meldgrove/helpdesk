// Creates an empty helpdesk_e2e database on the PostgreSQL of compose.dev.yaml.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";

if (process.env.DATABASE_URL !== "postgres://helpdesk:helpdesk@localhost:55448/helpdesk_e2e")
  throw new Error("Use the disposable Helpdesk E2E database.");
const client = new pg.Client({ connectionString: "postgres://helpdesk:helpdesk@localhost:55448/postgres" });
await client.connect();
await client.query("drop database if exists helpdesk_e2e with (force)");
await client.query("create database helpdesk_e2e");
await client.end();

// Exercise the real operator command on the disposable database only.
execFileSync(process.execPath, ["apps/server/dist/main.mjs"], {
  env: { ...process.env, APP_ROLE: "migrate" },
});
const input = readFileSync("dev/staff.json", "utf8");
const command = (...args) =>
  execFileSync(process.execPath, ["apps/server/dist/cli.mjs", "staff", ...args], { input, encoding: "utf8" });
const { review } = JSON.parse(command("plan"));
command("apply", "--review", review);
