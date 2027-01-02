import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { Context } from "hono";
import type { AppEnv } from "./env";

const compress = promisify(gzip);
/** Smaller answers fit in one or two packets anyway. */
const MIN_LENGTH = 2000;

const acceptsGzip = (header: string | undefined) =>
  header?.split(",").some((entry) => /^\s*gzip\s*(;\s*q=(?!0(\.0*)?\s*$).*)?$/i.test(entry)) ?? false;

/**
 * Answers with JSON like `c.json`, compressed when it is long: a full board is
 * a fifth of its size. For lists and pages; never for answers with a secret.
 */
export async function longJson(c: Context<AppEnv>, value: unknown): Promise<Response> {
  const text = JSON.stringify(value);
  c.header("content-type", "application/json");
  c.header("vary", "Accept-Encoding");
  if (text.length < MIN_LENGTH || !acceptsGzip(c.req.header("accept-encoding"))) return c.body(text);
  c.header("content-encoding", "gzip");
  return c.body(new Uint8Array(await compress(text, { level: 4 })));
}
