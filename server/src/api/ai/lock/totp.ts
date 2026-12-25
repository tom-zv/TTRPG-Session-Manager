import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Time-based one-time codes, RFC 6238 with the settings every authenticator app assumes:
// HMAC-SHA-1, 30-second steps, six digits.
const STEP_MS = 30_000;
const DIGITS = 6;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const newCodeSecret = (): Buffer => randomBytes(20);

export const codeStep = (time = Date.now()): number => Math.floor(time / STEP_MS);

export function codeAt(secret: Buffer, step: number, digits = DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", secret).update(counter).digest();
  const value = hash.readUInt32BE(hash[hash.length - 1] & 0x0f) & 0x7fffffff;
  return String(value % 10 ** digits).padStart(digits, "0");
}

/**
 * The step `code` belongs to, or null when it is wrong. A clock may be one step off. Only a step
 * after `lastStep` counts, so a code that was seen once cannot be used again.
 */
export function matchCode(secret: Buffer, code: string, lastStep: number): number | null {
  const typed = Buffer.from(code.replace(/\s/g, ""));
  const now = codeStep();
  let match: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    const expected = Buffer.from(codeAt(secret, step));
    if (step > lastStep && typed.length === expected.length && timingSafeEqual(typed, expected)) match = step;
  }
  return match;
}

export function toBase32(bytes: Buffer): string {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, "0")).join("");
  return (bits.match(/.{1,5}/g) ?? []).map(group => BASE32[parseInt(group.padEnd(5, "0"), 2)]).join("");
}

/** What the QR code says to the authenticator app. */
export function codeSecretUri(secret: Buffer, username: string): string {
  const issuer = "TTRPG Session Manager";
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${username} (AI)`)}?secret=${toBase32(secret)}&issuer=${encodeURIComponent(issuer)}`;
}
