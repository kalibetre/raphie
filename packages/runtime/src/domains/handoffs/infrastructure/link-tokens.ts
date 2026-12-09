import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A link token: the grant's ID and a secret, so the grant is found without a scan. */
export function issueToken(grantId: string) {
  const secret = randomBytes(32).toString("base64url");
  return { token: `rhl_${grantId}.${secret}`, hash: hashSecret(secret) };
}

export const hashSecret = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");

/** The grant a token names, or undefined when it isn't one. */
export function parseToken(token: string) {
  const match = /^rhl_([A-Za-z0-9-]{8,64})\.([A-Za-z0-9_-]{20,128})$/.exec(
    token,
  );
  return match ? { grantId: match[1]!, secret: match[2]! } : undefined;
}

export function matchesHash(secret: string, hash: string) {
  const actual = Buffer.from(hashSecret(secret), "hex");
  const expected = Buffer.from(hash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
