import crypto from "crypto";
import config from "../config/env.js";

/**
 * Tiny stateless tokens: base64url(payload).hmac-sha256(payload).
 * No external dependency; good enough for a single-owner + guests gate.
 * Payload = { role: "owner" | "guest", sid?, iat }.
 */

function sign(body) {
  return crypto.createHmac("sha256", config.AUTH_SECRET).update(body).digest("base64url");
}

export function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now() })).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyToken(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = sign(body);
  // constant-time compare
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}
