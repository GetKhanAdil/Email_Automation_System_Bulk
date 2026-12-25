import config from "../config/env.js";

/**
 * Wrap an async route handler so a rejected promise is forwarded to Express's
 * error handler instead of crashing the process or hanging the request.
 *
 *   router.get("/", asyncHandler(async (req, res) => { ... }));
 */
export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/** 404 for any /api route that no router handled. */
export function notFound(req, res) {
  res.status(404).json({ ok: false, error: "Not found", path: req.originalUrl });
}

/**
 * Centralised error handler. Must be registered last, after all routes.
 * Never leaks stack traces in production.
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  const status = err.status || err.statusCode || 500;

  // Log server-side (message only for client errors, full stack for 5xx).
  if (status >= 500) {
    console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  } else {
    console.warn(`[warn] ${req.method} ${req.originalUrl} -> ${status}: ${err.message}`);
  }

  const body = { ok: false, error: err.message || "Internal Server Error" };
  if (!config.isProd && err.stack) body.stack = err.stack;

  res.status(status).json(body);
}
