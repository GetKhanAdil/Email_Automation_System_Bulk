import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import db from "./db/database.js";
import { getSettings, updateSettings } from "./db/settings.js";

/**
 * Reply detection.
 *
 * Polls the sending mailbox over IMAP and marks history rows as replied.
 *
 * Matching strategy, strongest first:
 *   1. In-Reply-To / References header  -> exact match on history.message_id
 *   2. Sender address                   -> oldest un-replied sent mail to that address
 *
 * (1) is exact: the reply literally carries back the Message-ID we generated
 * when sending, so attribution is unambiguous even on a shared mailbox where
 * several coordinators mailed the same HR contact.
 *
 * (2) is a fallback for clients that strip threading headers. It is a guess,
 * so rows matched this way are flagged with match_type = 'sender'.
 */

const POLL_INTERVAL_MS = 3 * 60 * 1000; // 3 minutes
let polling = false;
let timer = null;

// ---------- helpers ----------

/** "<abc@mail.gmail.com>" -> "abc@mail.gmail.com" */
function normalizeId(id) {
  return String(id || "").trim().replace(/^</, "").replace(/>$/, "").toLowerCase();
}

/** Pull all Message-IDs out of raw In-Reply-To / References header text. */
function extractReferencedIds(headerText) {
  const ids = String(headerText || "").match(/<[^<>\s]+>/g) || [];
  return ids.map(normalizeId).filter(Boolean);
}

/** Parse the small raw header block IMAP returns into a lowercase key map. */
function parseHeaders(buffer) {
  const text = buffer ? buffer.toString("utf8") : "";
  const out = {};
  // unfold continuation lines (RFC 5322 folding)
  const unfolded = text.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    out[key] = out[key] ? out[key] + " " + value : value;
  }
  return out;
}

function senderAddress(envelope) {
  const from = envelope?.from?.[0];
  if (!from) return "";
  return `${from.address || ""}`.trim().toLowerCase();
}

// ---------- matching ----------

const findByMessageId = db.prepare(`
  SELECT id, email FROM history
  WHERE message_id IS NOT NULL
    AND lower(replace(replace(message_id, '<', ''), '>', '')) = ?
  LIMIT 1
`);


// Latest-reply snapshot on the history row (for list view + quick status).
const markReplied = db.prepare(`
  UPDATE history
  SET replied_at = ?, reply_from = ?, reply_snippet = ?, reply_body = ?
  WHERE id = ?
`);

// One row per incoming reply. Ignored silently if this (history_id, imap_uid)
// pair already exists, so re-polling never duplicates a reply.
const insertReply = db.prepare(`
  INSERT INTO replies
    (history_id, imap_uid, from_addr, subject, body, received_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (history_id, imap_uid) DO NOTHING
  RETURNING id
`);

const touchCompanyReply = db.prepare(`
  UPDATE companies
  SET last_reply_date = date('now'),
      status = CASE WHEN status IN ('New', 'Contacted') THEN 'Replied' ELSE status END,
      updated_at = datetime('now')
  WHERE hr_email = ?
`);

// For sender fallback: any sent mail to this address (most recent first).
// No "un-replied" filter now — a thread can hold many replies.
const findAnyBySender = db.prepare(`
  SELECT id, email FROM history
  WHERE lower(email) = ? AND status = 'sent'
  ORDER BY sent_at DESC
  LIMIT 1
`);

/**
 * Store one inbound message as a reply on the history row it answers.
 * Each reply is inserted into the `replies` table (deduped by imap_uid), and
 * the history row keeps a snapshot of the LATEST reply for the list view.
 * Returns { how, id, replyStored } or null.
 */
async function attributeReply({ envelope, headers, body, uid }) {
  const referenced = [
    ...extractReferencedIds(headers["in-reply-to"]),
    ...extractReferencedIds(headers["references"]),
  ];

  const receivedAt = envelope?.date
    ? new Date(envelope.date).toISOString().replace("T", " ").slice(0, 19)
    : new Date().toISOString().replace("T", " ").slice(0, 19);
  const from = senderAddress(envelope);
  const subject = String(envelope?.subject || "").slice(0, 200);
  const text = body || subject;

  const store = async (row, how) => {
    const ins = await insertReply.run(row.id, uid ?? null, from, subject, text, receivedAt);
    // Only update snapshot / company / return "new" when this reply is actually
    // new (INSERT OR IGNORE made a row). Re-polls change nothing.
    if (ins.changes) {
      await markReplied.run(receivedAt, from, subject, text, row.id);
      await touchCompanyReply.run(row.email);
      return { how, id: row.id, replyId: ins.lastInsertRowid };
    }
    return null;
  };

  // 1. exact header match
  for (const refId of referenced) {
    const row = await findByMessageId.get(refId);
    if (row) return await store(row, "header");
  }

  // 2. sender fallback
  if (from) {
    const row = await findAnyBySender.get(from);
    if (row) return await store(row, "sender");
  }

  return null;
}

// ---------- IMAP ----------

function imapConfig() {
  const s = getSettings();
  if (!s.gmail_user || !s.gmail_app_password) {
    throw new Error("Gmail credentials are not configured. Add them in Settings.");
  }
  return {
    host: s.imap_host || "imap.gmail.com",
    port: Number(s.imap_port) || 993,
    secure: true,
    auth: { user: s.gmail_user, pass: s.gmail_app_password },
    logger: false,
  };
}

/**
 * Fetch new mail since the last poll and attribute it.
 * Uses UID-based paging so nothing is re-processed and nothing is skipped.
 */
export async function pollReplies({ autoClassify = false } = {}) {
  if (polling) return { skipped: true, reason: "already running" };
  polling = true;

  let client;
  const stats = { scanned: 0, matchedByHeader: 0, matchedBySender: 0, unmatched: 0 };
  const newlyMatched = []; // history ids of replies detected in this poll

  try {
    client = new ImapFlow(imapConfig());
    await client.connect();

    const lock = await client.getMailboxLock("INBOX");
    try {
      const s = getSettings();
      const storedValidity = String(s.imap_uid_validity || "");
      const currentValidity = String(client.mailbox.uidValidity || "");
      let lastUid = Number(s.imap_last_uid) || 0;

      // If the mailbox was recreated, UIDs are no longer comparable — restart.
      if (storedValidity && storedValidity !== currentValidity) {
        lastUid = 0;
      }

      // First ever run: don't crawl the entire inbox, start from now.
      if (!lastUid) {
        await updateSettings({
          imap_last_uid: String(client.mailbox.uidNext - 1),
          imap_uid_validity: currentValidity,
          imap_last_poll: new Date().toISOString(),
        });
        return { ...stats, initialized: true };
      }

      let highestUid = lastUid;

      // PHASE 1 — collect envelopes only.
      // ImapFlow allows one command at a time, so nothing else may talk to the
      // server while this iterator is open. Downloading bodies inside this loop
      // deadlocks the connection; collect first, fetch bodies afterwards.
      const messages = [];
      for await (const msg of client.fetch(
        { uid: `${lastUid + 1}:*` },
        { uid: true, envelope: true, headers: ["in-reply-to", "references"] }
      )) {
        // The `n:*` range always returns at least one message even when nothing
        // is new — skip anything we've already accounted for.
        if (msg.uid <= lastUid) continue;
        highestUid = Math.max(highestUid, msg.uid);
        messages.push({
          uid: msg.uid,
          envelope: msg.envelope,
          headers: parseHeaders(msg.headers),
        });
      }

      // PHASE 2 — the iterator is closed, so bodies can be downloaded now.
      for (const msg of messages) {
        stats.scanned++;

        let body = null;
        try {
          const { content } = await client.download(String(msg.uid), undefined, { uid: true });
          const chunks = [];
          for await (const chunk of content) chunks.push(chunk);
          const parsed = await simpleParser(Buffer.concat(chunks));
          body = (parsed.text || parsed.html || "").slice(0, 20000);
        } catch {
          /* body is a nice-to-have; attribution still works without it */
        }

        const matched = await attributeReply({
          envelope: msg.envelope,
          headers: msg.headers,
          body,
          uid: msg.uid,
        });

        if (matched?.how === "header") { stats.matchedByHeader++; newlyMatched.push(matched.replyId); }
        else if (matched?.how === "sender") { stats.matchedBySender++; newlyMatched.push(matched.replyId); }
        else stats.unmatched++;
      }

      await updateSettings({
        imap_last_uid: String(highestUid),
        imap_uid_validity: currentValidity,
        imap_last_poll: new Date().toISOString(),
      });
    } finally {
      lock.release();
    }

    stats.newlyMatched = newlyMatched.length;

    // Auto-classify the replies we just detected — but don't block the poll on
    // it. Groq calls run in the background; the UI reflects labels on next load.
    if (autoClassify && newlyMatched.length) {
      classifyInBackground(newlyMatched);
    }

    return stats;
  } finally {
    polling = false;
    if (client) {
      try {
        await client.logout();
      } catch {
        /* connection already gone */
      }
    }
  }
}

/**
 * Classify newly-detected replies without blocking the poll.
 * Uses a dynamic import so replyPoller and replyAI don't create a load-time
 * circular dependency, and swallows errors — classification is best-effort.
 */
async function classifyInBackground(ids) {
  try {
    const { classifyReplyRow } = await import("./replyAI.js");
    for (const id of ids) {
      try { await classifyReplyRow(id); } catch { /* skip this one */ }
    }
  } catch {
    /* replyAI unavailable — labels can still be generated manually */
  }
}

/** Verify IMAP credentials without processing anything. */
export async function verifyImap() {
  const client = new ImapFlow(imapConfig());
  await client.connect();
  await client.logout();
  return true;
}

export function startReplyPoller() {
  if (timer) return;
  const run = () =>
    pollReplies({ autoClassify: true }).catch((err) =>
      console.error("  [replyPoller]", err.message)
    );

  timer = setInterval(run, POLL_INTERVAL_MS);
  setTimeout(run, 10_000); // first pass shortly after boot
  console.log("  Reply poller started (IMAP check every 3 min)");
}

export function stopReplyPoller() {
  if (timer) clearInterval(timer);
  timer = null;
}