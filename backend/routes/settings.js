import { Router } from "express";
import { getSettings, updateSettings } from "../db/settings.js";
import { verifyTransporter } from "../mailer.js";
import { testGroq } from "../groq.js";
import { CRED_FIELDS, setGuestCreds, getGuestCreds } from "../auth/creds.js";

const router = Router();

function maskOwner(s) {
  return {
    ...s,
    gmail_app_password: s.gmail_app_password ? "********" : "",
    has_password: !!s.gmail_app_password,
    groq_api_key: s.groq_api_key ? "********" : "",
    has_groq_key: !!s.groq_api_key,
  };
}

// Public (non-secret) settings everyone may read.
function publicSettings() {
  const s = getSettings();
  const out = {};
  for (const [k, v] of Object.entries(s)) if (!CRED_FIELDS.includes(k)) out[k] = v;
  return out;
}

router.get("/", (req, res) => {
  if (req.auth?.role === "owner") return res.json(maskOwner(getSettings()));

  // Guest: owner secrets are never sent. Show public settings + whether THIS
  // guest has supplied their own credentials this session.
  const g = getGuestCreds(req.auth.sid);
  res.json({
    ...publicSettings(),
    role: "guest",
    gmail_user: g.gmail_user || "",
    smtp_host: g.smtp_host || "",
    smtp_port: g.smtp_port || "",
    gmail_app_password: g.gmail_app_password ? "********" : "",
    has_password: !!g.gmail_app_password,
    groq_api_key: g.groq_api_key ? "********" : "",
    has_groq_key: !!g.groq_api_key,
  });
});

router.put("/", async (req, res) => {
  const updates = { ...req.body };
  if (updates.gmail_app_password === "********") delete updates.gmail_app_password;
  if (updates.groq_api_key === "********") delete updates.groq_api_key;

  // Guests: store ONLY their credentials, in-session, never in the database.
  if (req.auth?.role !== "owner") {
    const saved = setGuestCreds(req.auth.sid, updates);
    return res.json({
      role: "guest",
      ...publicSettings(),
      gmail_user: saved.gmail_user || "",
      smtp_host: saved.smtp_host || "",
      smtp_port: saved.smtp_port || "",
      gmail_app_password: saved.gmail_app_password ? "********" : "",
      has_password: !!saved.gmail_app_password,
      groq_api_key: saved.groq_api_key ? "********" : "",
      has_groq_key: !!saved.groq_api_key,
    });
  }

  const s = await updateSettings(updates);
  res.json(maskOwner(s));
});

// Test SMTP connection (uses the acting user's creds)
router.post("/test", async (req, res) => {
  try {
    await verifyTransporter();
    res.json({ ok: true, message: "Gmail connection successful." });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

router.post("/test-groq", async (req, res) => {
  try {
    const result = await testGroq();
    res.json({ ok: true, message: `Groq OK — ${result.keyCount} key(s), using ${result.model}`, model: result.model });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

export default router;
