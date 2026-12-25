import db from "./database.js";

/**
 * Settings are read on almost every send and classify call, and some of those
 * code paths (mailer.js, groq.js) are synchronous. To avoid turning the whole
 * app async for a tiny, rarely-changing table, settings are kept in an
 * in-memory cache: getSettings() stays synchronous, and updateSettings()
 * writes to Postgres and refreshes the cache.
 */

let cache = {};

export async function loadSettingsCache() {
  const rows = await db.prepare("SELECT key, value FROM settings").all();
  const obj = {};
  for (const r of rows) obj[r.key] = r.value;
  cache = obj;
  return cache;
}

/** Synchronous read from cache (never hits the DB). */
export function getSettings() {
  return { ...cache };
}

export async function updateSettings(updates) {
  const entries = Object.entries(updates);
  const upsert = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
  );
  const tx = db.transaction(async () => {
    for (const [k, v] of entries) await upsert.run(k, String(v ?? ""));
  });
  await tx();
  // Update cache in place so synchronous readers see the change immediately.
  for (const [k, v] of entries) cache[k] = String(v ?? "");
  return getSettings();
}

// Load once at startup (top-level await; db schema is already initialised).
await loadSettingsCache();
