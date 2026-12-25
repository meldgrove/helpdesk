import type { z } from "zod";

/**
 * Drafts in the tab's session storage: they survive a reload and signing in
 * again after the session ended. Put the person's ID into the key.
 */
export function readDraft<T>(key: string, schema: z.ZodType<T>): T | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (schema.safeParse(JSON.parse(raw)).data ?? null) : null;
  } catch {
    return null;
  }
}

/** `null` removes the draft. */
export function writeDraft(key: string, draft: unknown) {
  try {
    if (draft === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Storage may be full or blocked; the draft still lives in the page.
  }
}
