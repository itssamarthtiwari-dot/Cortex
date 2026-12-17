import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { getEncryptionKeyValue } from "@/lib/config";
import { AppError } from "@/lib/api/errors";

const CIPHER_VERSION = "v1";
const AAD = Buffer.from("cortex:secret:v1", "utf8");
const IV_BYTES = 12;

/**
 * Derives a 32-byte AES key from ENCRYPTION_KEY.
 * Accepted formats: 64-char hex, base64 encoding of exactly 32 bytes, or any
 * passphrase (stretched with scrypt using a fixed domain-separation salt).
 */
export function deriveEncryptionKey(secret: string): Buffer {
  const value = secret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, "hex");
  }
  if (value.length === 44) {
    const decoded = Buffer.from(value, "base64");
    if (decoded.length === 32) {
      return decoded;
    }
  }
  return scryptSync(value, "cortex:encryption-key:v1", 32, { N: 16384, r: 8, p: 1 });
}

function getKey(): Buffer {
  const raw = getEncryptionKeyValue();
  if (!raw) {
    throw new AppError(503, "ENCRYPTION_NOT_CONFIGURED", "ENCRYPTION_KEY is not configured on the server.");
  }
  return deriveEncryptionKey(raw);
}

/** AES-256-GCM encryption. Output: `v1.<iv>.<tag>.<ciphertext>` (base64url). */
export function encryptSecret(plaintext: string): string {
  const key = getKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [CIPHER_VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
}

/** Decrypts a value produced by `encryptSecret`. Throws on tampering. */
export function decryptSecret(payload: string): string {
  const key = getKey();
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
    throw new Error("Unsupported secret format.");
  }
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    if (iv.length !== IV_BYTES || tag.length !== 16) {
      throw new Error("Invalid secret payload.");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Unable to decrypt stored secret.");
  }
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Constant-time string comparison (hashes first so lengths never leak). */
export function timingSafeEqualString(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

export function generateToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}
