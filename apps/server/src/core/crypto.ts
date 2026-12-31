import { createHash } from "node:crypto";
import { config } from "../config";
import { envelope, EnvelopeError, FORMATS, parseKeys } from "./envelope";

/**
 * Stored credentials (API keys, tokens, passwords). The app reads every format
 * and writes the one named here. A new format is read by one release before a
 * later one writes it: until then a rollback would leave credentials that
 * the older release cannot read.
 */
const secrets = envelope(FORMATS, "v2");
const keys = () => parseKeys(config().ENCRYPTION_KEY);

/** Encrypts a stored credential with the first key of ENCRYPTION_KEY. */
export function encryptSecret(plain: string): string {
  return secrets.encrypt(keys(), plain);
}

/** A stored credential that no key in ENCRYPTION_KEY can decrypt. It stays so until the keys or the credential change. */
export class SecretDecryptionError extends Error {
  override name = "SecretDecryptionError";
}

export function decryptSecret(stored: string): string {
  try {
    return secrets.decrypt(keys(), stored);
  } catch (error) {
    throw new SecretDecryptionError(
      error instanceof EnvelopeError && error.reason === "unknown format"
        ? "A stored credential has an unknown format"
        : "A stored credential cannot be decrypted: ENCRYPTION_KEY does not contain the key it was saved with, or the value is damaged",
      { cause: error },
    );
  }
}

/** For `rotateSecrets`: recognises stored credentials and encrypts them again where needed. */
export const storedSecrets = {
  isSealed: secrets.isSealed,
  renew: (stored: string) => secrets.renew(keys(), stored),
};

/** What the admin interface shows of a stored secret: its last four characters. */
export function secretHint(plain: string): string {
  return plain.length > 8 ? `…${plain.slice(-4)}` : "…";
}

export function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
