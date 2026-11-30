import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Verifies Meta's X-Hub-Signature-256 ("sha256=<hex>") over the exact raw request body. */
export function verifySignature(rawBody: string | Buffer, header: string | null | undefined, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const provided = Buffer.from(match[1], "hex");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export function signBody(rawBody: string | Buffer, appSecret: string) { return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`; }

/** Dedupe key for a webhook delivery: Meta retries send the identical body. */
export function bodyDigest(rawBody: string | Buffer) { return createHash("sha256").update(rawBody).digest("hex"); }

/** GET handshake: returns the challenge to echo, or null to answer 403. */
export function verifyChallenge(params: URLSearchParams, verifyToken: string): string | null {
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token") ?? "";
  const challenge = params.get("hub.challenge");
  if (mode !== "subscribe" || !challenge || !verifyToken) return null;
  const a = Buffer.from(token);
  const b = Buffer.from(verifyToken);
  return a.length === b.length && timingSafeEqual(a, b) ? challenge : null;
}
