import { verifyToken } from "./tokens.js";
import { runWithContext } from "./creds.js";

/**
 * Require a valid token and attach req.auth = { role, sid? }. Everything
 * downstream runs inside an AsyncLocalStorage context so getCreds() knows who
 * is acting.
 */
export function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload || !payload.role) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
  req.auth = payload;
  runWithContext({ role: payload.role, sid: payload.sid }, () => next());
}

/** Block guests from owner-only features (scheduling, reply detection, etc.). */
export function ownerOnly(req, res, next) {
  if (req.auth?.role !== "owner") {
    return res.status(403).json({
      ok: false,
      error: "This feature uses the owner's mailbox and is not available to guests.",
    });
  }
  next();
}
