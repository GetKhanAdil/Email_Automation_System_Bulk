import { Router } from "express";
import db from "../db/database.js";
import { asyncHandler } from "../middleware/errorHandler.js";

const router = Router();

router.get("/", asyncHandler(async (req, res) => {
  const row = await db.prepare("SELECT data FROM drafts WHERE id = 1").get();
  res.json(row ? JSON.parse(row.data) : {});
}));

router.put("/", asyncHandler(async (req, res) => {
  const data = JSON.stringify(req.body || {});
  await db.prepare(
    "INSERT INTO drafts (id, data, updated_at) VALUES (1, ?, datetime('now')) ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = datetime('now')"
  ).run(data);
  res.json({ ok: true });
}));

export default router;
