import { chat } from "./groq.js";
import db from "./db/database.js";

/** Reply intelligence: classify a reply + draft a suggested response. Cached per reply text. */

const CATEGORIES = ["interested", "declined", "needs_info", "auto_reply", "other"];

const CLASSIFY_SYSTEM = `You classify a company HR's reply to a university
placement-drive invitation into exactly one category:
- interested : positive, wants to proceed, schedule, or share details
- declined   : not hiring, not interested, or a clear no
- needs_info : asking questions or requesting more information
- auto_reply : out-of-office / automated / no human intent
- other      : none of the above
Respond with JSON only: {"category":"<one>","confidence":0-1,"reason":"<short>"}`;

// Remove the quoted original that email clients append below a reply.
// Classifier and drafter should only see what the person actually wrote —
// not the whole invitation they quoted back.
function stripQuoted(raw) {
  const text = String(raw || "");
  // First, cut a "On <date> ... wrote:" attribution even if it wraps across
  // lines (Gmail often breaks it before "wrote:").
  let body = text.replace(/\n\s*On\s[\s\S]*?wrote:[\s\S]*$/i, "");

  const lines = body.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (/^\s*On\s.+wrote:\s*$/i.test(line)) break;
    if (/^\s*On\s.+\d.*(,|\bat\b)/i.test(line) && /@/.test(line)) break; // "On <date> Name <addr>"
    if (/^\s*>/.test(line)) continue;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*_{5,}\s*$/.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && out.length) break;
    out.push(line);
  }
  const cleaned = out.join("\n").trim();
  // If stripping nuked everything, fall back to the original.
  return cleaned.length >= 2 ? cleaned : text.trim();
}

function hashText(str) {
  let h = 0;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return `c${h >>> 0}`;
}

export async function classifyReply(historyId) {
  const row = await db.prepare("SELECT * FROM history WHERE id = ?").get(historyId);
  if (!row) throw new Error("Row not found");
  const text = stripQuoted(row.reply_body || row.reply_snippet);
  if (!text) throw new Error("No reply text to classify");

  const key = hashText(text);
  if (row.reply_category && row.reply_cache_key === key) {
    return { category: row.reply_category, cached: true };
  }

  const raw = await chat(
    [{ role: "system", content: CLASSIFY_SYSTEM }, { role: "user", content: `Reply:\n"""${text.slice(0, 4000)}"""` }],
    { temperature: 0, maxTokens: 120, json: true }
  );
  let parsed;
  try { parsed = JSON.parse(raw); } catch { parsed = { category: "other", confidence: 0 }; }
  const category = CATEGORIES.includes(parsed.category) ? parsed.category : "other";

  await db.prepare("UPDATE history SET reply_category = ?, reply_cache_key = ? WHERE id = ?").run(category, key, historyId);
  return { category, confidence: parsed.confidence, reason: parsed.reason, cached: false };
}

/**
 * Classify one row in the `replies` table (Option B: per-reply).
 * Also mirrors the category onto the parent history row as the "latest status".
 */
export async function classifyReplyRow(replyId) {
  const r = await db.prepare("SELECT * FROM replies WHERE id = ?").get(replyId);
  if (!r) throw new Error("Reply not found");
  const text = stripQuoted(r.body || r.subject);
  if (!text) throw new Error("No reply text");

  const key = hashText(text);
  if (r.category && r.cache_key === key) return { category: r.category, cached: true };

  const raw = await chat(
    [{ role: "system", content: CLASSIFY_SYSTEM }, { role: "user", content: `Reply:\n"""${text.slice(0, 4000)}"""` }],
    { temperature: 0, maxTokens: 120, json: true }
  );
  let parsed;
  try { parsed = JSON.parse(raw); } catch { parsed = { category: "other", confidence: 0 }; }
  const category = CATEGORIES.includes(parsed.category) ? parsed.category : "other";

  await db.prepare("UPDATE replies SET category = ?, cache_key = ? WHERE id = ?").run(category, key, replyId);
  // Mirror the latest reply's category onto the history row for the list view.
  await db.prepare("UPDATE history SET reply_category = ? WHERE id = ?").run(category, r.history_id);
  return { category, confidence: parsed.confidence, cached: false };
}

const DRAFT_SYSTEM = `You draft a placement coordinator's reply to a company HR,
continuing an email thread about a campus recruitment drive.
Rules:
- Match the HR's intent. Interested -> propose a short call or share dates. Asked something -> answer briefly, offer the brochure. Declined -> polite, leave the door open.
- 3-5 sentences. Professional, warm, concise. Plain text. No subject, no placeholders, no markdown.
- Sign off as "Placement Cell, Jamia Millia Islamia".`;

export async function suggestReply(historyId) {
  const row = await db.prepare("SELECT * FROM history WHERE id = ?").get(historyId);
  if (!row) throw new Error("Row not found");
  // Prefer the most recent reply in the thread, fall back to the snapshot.
  const latest = await db.prepare(
    "SELECT body FROM replies WHERE history_id = ? ORDER BY received_at DESC, id DESC LIMIT 1"
  ).get(historyId);
  const text = stripQuoted(latest?.body || row.reply_body || row.reply_snippet || "");
  return chat(
    [{ role: "system", content: DRAFT_SYSTEM },
     { role: "user", content: `Company: ${row.company || ""}\nOur original subject: ${row.subject || ""}\nTheir reply:\n"""${text.slice(0, 4000)}"""\n\nWrite the suggested reply now.` }],
    { temperature: 0.6, maxTokens: 300 }
  );
}