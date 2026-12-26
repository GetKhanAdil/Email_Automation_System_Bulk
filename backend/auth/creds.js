import { AsyncLocalStorage } from "async_hooks";
import { getSettings } from "../db/settings.js";

/**
 * Per-request credential resolution.
 *
 * - Owner (and all background jobs): credentials come from the stored Settings
 *   in the database — the owner's own Gmail app password, SMTP and Groq key.
 * - Guest: credentials come ONLY from what that guest typed in, held in memory
 *   for their session. They are never written to the database and never fall
 *   back to the owner's — so a guest can never send with the owner's Gmail or
 *   spend the owner's Groq quota.
 */

// The only fields that are treated as per-user secrets.
export const CRED_FIELDS = [
  "smtp_host", "smtp_port", "gmail_user", "gmail_app_password", "groq_api_key",
];

const als = new AsyncLocalStorage();

// Guest credentials live in memory only, keyed by the guest's session id.
const guestStore = new Map(); // sid -> { creds, exp }
const GUEST_TTL_MS = 1000 * 60 * 60 * 8; // 8 hours

function pruneGuests() {
  const now = Date.now();
  for (const [sid, e] of guestStore) if (e.exp < now) guestStore.delete(sid);
}

export function setGuestCreds(sid, updates = {}) {
  pruneGuests();
  const current = guestStore.get(sid)?.creds || {};
  const merged = { ...current };
  for (const f of CRED_FIELDS) {
    if (updates[f] !== undefined && updates[f] !== "********") merged[f] = updates[f];
  }
  guestStore.set(sid, { creds: merged, exp: Date.now() + GUEST_TTL_MS });
  return merged;
}

export function getGuestCreds(sid) {
  const e = guestStore.get(sid);
  if (!e) return {};
  if (e.exp < Date.now()) { guestStore.delete(sid); return {}; }
  return e.creds;
}

/** Run `fn` (and everything it awaits) with an auth context attached. */
export function runWithContext(ctx, fn) {
  return als.run(ctx, fn);
}

/** Current request's auth. Background jobs (no context) act as the owner. */
export function currentAuth() {
  return als.getStore() || { role: "owner" };
}

/**
 * The effective credentials for whatever is running right now.
 * `_owner` tells callers whether env/DB fallbacks are allowed (owner) or not
 * (guest — their typed creds only).
 */
export function getCreds() {
  const store = als.getStore();
  if (store && store.role === "guest") {
    const g = getGuestCreds(store.sid);
    return { ...g, _owner: false };
  }
  const s = getSettings();
  const c = {};
  for (const f of CRED_FIELDS) c[f] = s[f] || "";
  return { ...c, _owner: true };
}
