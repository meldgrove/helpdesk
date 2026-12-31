import { describe, expect, it } from "vitest";
import { SecretDecryptionError, decryptSecret, encryptSecret } from "./crypto";

describe("stored credentials", () => {
  it("decrypt to what was saved", () => {
    expect(decryptSecret(encryptSecret("xoxb-123"))).toBe("xoxb-123");
  });

  it("fail with SecretDecryptionError when damaged or in an unknown format", () => {
    const damaged = `${encryptSecret("xoxb-123").slice(0, -8)}AAAAAAAA`;
    expect(() => decryptSecret(damaged)).toThrow(SecretDecryptionError);
    expect(() => decryptSecret("plain-text")).toThrow(SecretDecryptionError);
  });
});
