import dotenv from "dotenv";
import fs from "fs";
import { fileURLToPath } from "url";
import { dirname, join, isAbsolute, resolve } from "path";

// Load .env as early as possible, before anything reads process.env.
dotenv.config();

const __dirname = dirname(fileURLToPath(import.meta.url));
// backend/config -> backend
const BACKEND_ROOT = join(__dirname, "..");

/** Read a boolean env var. Defaults to `def` when unset/empty. */
function bool(value, def = false) {
  if (value === undefined || value === null || value === "") return def;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

/** Comma-separated list -> trimmed non-empty array. */
function list(value) {
  return String(value || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

// ---- Data directory (where the SQLite file lives) ----
// Local dev: defaults to backend/db (unchanged behaviour, reuses existing file).
// Production with a persistent disk: set DATA_DIR=/data (or wherever the disk
// is mounted) so data survives restarts, sleeps and redeploys.
const dataDirRaw = process.env.DATA_DIR || join(BACKEND_ROOT, "db");
const DATA_DIR = isAbsolute(dataDirRaw) ? dataDirRaw : resolve(BACKEND_ROOT, dataDirRaw);

// Make sure it exists so a fresh host (or a freshly mounted disk) just works.
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch (err) {
  console.error(`[config] could not create DATA_DIR (${DATA_DIR}):`, err.message);
}

const config = {
  NODE_ENV: process.env.NODE_ENV || "development",
  isProd: (process.env.NODE_ENV || "development") === "production",

  PORT: Number(process.env.PORT) || 5000,

  // ---- Database (PostgreSQL / Neon) ----
  // Full connection string, e.g. postgres://user:pass@host/db?sslmode=require
  DATABASE_URL: process.env.DATABASE_URL || "",
  // Session timezone for the DB connection. The scheduler compares wall-clock
  // times, so keep this as the timezone your users schedule in.
  DB_TIMEZONE: process.env.DB_TIMEZONE || "Asia/Kolkata",

  // Legacy SQLite location (no longer used by the app; kept for reference).
  DATA_DIR,

  // CORS: comma-separated allowed origins. Empty = allow all (fine for the
  // single-service deploy where the frontend is served from this same origin).
  CORS_ORIGINS: list(process.env.CORS_ORIGINS),

  // Owner login password. Only someone with this gets to use the owner's
  // stored Gmail/Groq credentials. APP_PASSCODE kept as a backwards-compat alias.
  OWNER_PASSWORD: process.env.OWNER_PASSWORD || process.env.APP_PASSCODE || "admin",
  APP_PASSCODE: process.env.APP_PASSCODE || "admin",

  // Secret used to sign auth tokens. MUST be set in production (otherwise
  // tokens are only as strong as the default). Stable value => tokens survive
  // restarts; change it to log everyone out.
  AUTH_SECRET:
    process.env.AUTH_SECRET ||
    `mailflow-${process.env.OWNER_PASSWORD || process.env.APP_PASSCODE || "admin"}-secret`,

  // Background jobs. Both run in-process by default (single-service deploy).
  // When you later split a dedicated worker, run the web service with these
  // OFF and the worker with them ON — no code change needed.
  ENABLE_SCHEDULER: bool(process.env.ENABLE_SCHEDULER, true),
  ENABLE_REPLY_POLLER: bool(process.env.ENABLE_REPLY_POLLER, true),

  // Body size limit for JSON requests (base64 attachments can be large).
  JSON_LIMIT: process.env.JSON_LIMIT || "25mb",

  BACKEND_ROOT,
};

export default config;
