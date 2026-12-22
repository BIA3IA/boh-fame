import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * How a personal AI key is kept (docs/algoritmi/chiavi-ai.md §2): AES-256-GCM with a key derived
 * from AI_KEYS_SECRET, which is not in the database. Account and provider are authenticated with
 * it, so a row copied to someone else's account does not open.
 */
export const KEY_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface SealedKey {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

const encryptionKey = (secret: string, version: number) =>
  Buffer.from(hkdfSync("sha256", secret, "boh-fame/ai-provider-keys", `v${version}`, 32));
const aad = (principalId: string, provider: string, version: number) => Buffer.from(JSON.stringify([principalId, provider, version]));

export function sealKey(secret: string, principalId: string, provider: string, key: string): SealedKey {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret, KEY_VERSION), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(principalId, provider, KEY_VERSION));
  const ciphertext = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), keyVersion: KEY_VERSION };
}

/** null when it cannot be read (another secret, another account, a damaged row): the key has to be typed again. */
export function openKey(secret: string, row: SealedKey & { principalId: string; provider: string }): string | null {
  if (row.keyVersion !== KEY_VERSION) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret, row.keyVersion), Buffer.from(row.iv, "base64"), { authTagLength: TAG_BYTES });
    decipher.setAAD(aad(row.principalId, row.provider, row.keyVersion));
    decipher.setAuthTag(Buffer.from(row.authTag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
