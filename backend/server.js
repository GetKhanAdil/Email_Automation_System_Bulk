import express from "express";
import cors from "cors";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

import crypto from "crypto";
import config from "./config/env.js";
import db from "./db/database.js";
import { notFound, errorHandler } from "./middleware/errorHandler.js";
import { signToken } from "./auth/tokens.js";
import { authMiddleware, ownerOnly } from "./auth/middleware.js";

import templatesRouter from "./routes/templates.js";
import settingsRouter from "./routes/settings.js";
import importRouter from "./routes/import.js";
import sendRouter from "./routes/send.js";
import historyRouter from "./routes/history.js";
import analyticsRouter from "./routes/analytics.js";
import draftsRouter from "./routes/drafts.js";
import companiesRouter from "./routes/companies.js";
import repliesRouter from "./routes/replies.js";
import aiRouter from "./routes/ai.js";
import { startScheduler, stopScheduler } from "./scheduler.js";
import { startReplyPoller, stopReplyPoller } from "./replyPoller.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

// Behind Render/Vercel/any proxy: trust X-Forwarded-* so protocol and client
// IP are correct (needed for correct redirects and future rate limiting).
app.set("trust proxy", 1);

// ---- CORS ----
// Empty CORS_ORIGINS = allow all (default; correct for the single-service
// deploy where the frontend is served from this same origin). Set a comma-
// separated CORS_ORIGINS when the frontend is hosted on a different domain.
const corsOptions = config.CORS_ORIGINS.length
  ? {
      origin(origin, cb) {
        // allow same-origin / server-to-server (no Origin header) and listed origins
        if (!origin || config.CORS_ORIGINS.includes(origin)) return cb(null, true);
        cb(new Error(`Origin not allowed by CORS: ${origin}`));
      },
    }
  : {};
app.use(cors(corsOptions));

app.use(express.json({ limit: config.JSON_LIMIT }));

// ---- Health check (used by hosting platforms + uptime pings) ----
app.get("/api/health", (req, res) =>
  res.json({
    ok: true,
    service: "mailflow",
    env: config.NODE_ENV,
    uptime: Math.round(process.uptime()),
    time: new Date().toISOString(),
  })
);

// ---- Login (public) ----
// mode: "owner" needs the owner password; "guest" lets anyone in with a
// session that can only use credentials they type in themselves.
app.post("/api/login", (req, res) => {
  const { mode, password, passcode } = req.body || {};
  if (mode === "guest") {
    return res.json({ ok: true, role: "guest", token: signToken({ role: "guest", sid: crypto.randomUUID() }) });
  }
  const pass = password ?? passcode ?? "";
  if (pass === config.OWNER_PASSWORD) {
    return res.json({ ok: true, role: "owner", token: signToken({ role: "owner" }) });
  }
  res.status(401).json({ ok: false, message: "Incorrect password" });
});

// ---- Everything below requires a token ----
app.use("/api", authMiddleware);

// ---- API routes ----
app.use("/api/templates", templatesRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/import", importRouter);
app.use("/api/send", sendRouter);
app.use("/api/history", historyRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/drafts", draftsRouter);
app.use("/api/companies", companiesRouter);
app.use("/api/replies", ownerOnly, repliesRouter);
app.use("/api/ai", aiRouter);

// Any unmatched /api/* path is a real 404 (not the SPA fallback).
app.use("/api", notFound);

// ---- Serve frontend build if present (single-service production mode) ----
const clientDist = join(__dirname, "..", "frontend", "dist");
app.use(express.static(clientDist));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api")) return next();
  res.sendFile(join(clientDist, "index.html"), (err) => {
    if (err) next();
  });
});

// ---- Centralised error handler (must be last) ----
app.use(errorHandler);

// ---- Start ----
const server = app.listen(config.PORT, () => {
  console.log(`\n  MailFlow backend running on http://localhost:${config.PORT}`);
  console.log(`  API base: http://localhost:${config.PORT}/api`);
  console.log(`  Env: ${config.NODE_ENV}\n`);
  if (config.ENABLE_SCHEDULER) startScheduler();
  else console.log("  Scheduler disabled (ENABLE_SCHEDULER=false)");
  if (config.ENABLE_REPLY_POLLER) startReplyPoller();
  else console.log("  Reply poller disabled (ENABLE_REPLY_POLLER=false)");
});

// ---- Graceful shutdown ----
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n  ${signal} received — shutting down gracefully...`);
  stopScheduler();
  stopReplyPoller();
  server.close(() => {
    try { db.close(); } catch { /* already closed */ }
    console.log("  Closed. Bye.");
    process.exit(0);
  });
  // Force-exit if something hangs.
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Don't let an unhandled rejection silently kill the process without a log.
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});

export default app;
