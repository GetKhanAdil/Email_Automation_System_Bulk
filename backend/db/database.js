import pg from "pg";
import { AsyncLocalStorage } from "async_hooks";
import config from "../config/env.js";

/**
 * PostgreSQL data layer with a better-sqlite3-compatible shim.
 *
 * The rest of the app was written against better-sqlite3's synchronous API:
 *     db.prepare(sql).get(...args) / .all(...args) / .run(...args)
 *
 * Here each of those returns a Promise instead (Postgres is async), and the SQL
 * is translated from SQLite dialect to Postgres on the way through, so almost
 * every existing SQL string works unchanged. Call sites simply `await` the
 * result.
 *
 * Why a shim instead of a rewrite: it keeps the exact query logic the app was
 * tested with, so the only mechanical change across the codebase is adding
 * `await`. Fewer edits = fewer regressions.
 */

const { Pool, types } = pg;

// Return COUNT()/SUM() (bigint=20, numeric=1700) as JS numbers, like SQLite did.
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));

const connectionString = config.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Point it at your Postgres/Neon database (see .env.example)."
  );
}

// SSL for hosted Postgres (Neon etc.); off for a local database.
const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
const pool = new Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: Number(process.env.PG_POOL_MAX) || 10,
  // Keep every connection on one timezone so the scheduler's wall-clock
  // comparisons are stable regardless of the host's system timezone.
  options: `-c timezone=${config.DB_TIMEZONE}`,
});

pool.on("error", (err) => console.error("[pg pool]", err.message));

// ---- transactions via AsyncLocalStorage ----
// All queries inside a transaction(fn) run on the same client, so atomicity is
// preserved even though the queries look like independent calls.
const als = new AsyncLocalStorage();
function activeClient() {
  return als.getStore()?.client || pool;
}

// ---- SQLite -> Postgres SQL translation ----
function translate(sqlRaw) {
  let sql = sqlRaw;

  // 1) positional params ?  ->  $1, $2, ...
  let n = 0;
  sql = sql.replace(/\?/g, () => `$${++n}`);

  // 2) case-insensitive LIKE (SQLite LIKE is case-insensitive; Postgres isn't)
  sql = sql.replace(/\bLIKE\b/gi, "ILIKE");

  // 3) date/time functions on 'now' (do these before the generic ones)
  sql = sql.replace(
    /datetime\('now',\s*'([+-]?\d+)\s+(seconds?|minutes?|hours?|days?|months?|years?)'\)/gi,
    "to_char(now() + interval '$1 $2','YYYY-MM-DD HH24:MI:SS')"
  );
  sql = sql.replace(/datetime\('now',\s*'localtime'\)/gi, "to_char(now(),'YYYY-MM-DD HH24:MI:SS')");
  sql = sql.replace(/datetime\('now'\)/gi, "to_char(now(),'YYYY-MM-DD HH24:MI:SS')");
  sql = sql.replace(/date\('now',\s*'localtime'\)/gi, "to_char(now(),'YYYY-MM-DD')");
  sql = sql.replace(/date\('now'\)/gi, "to_char(now(),'YYYY-MM-DD')");

  // 4) julianday('now') - julianday(X)  ->  day difference as a number
  sql = sql.replace(
    /julianday\('now'\)\s*-\s*julianday\(\s*([a-z0-9_.$]+)\s*\)/gi,
    "(extract(epoch from (now()::timestamp - $1::timestamp))/86400.0)"
  );

  // 5) generic datetime(col) -> col (text ISO compares correctly), date(col) -> substr.
  // NULLIF(..,'') so an empty-string date behaves like SQLite's date('')=NULL
  // (otherwise '' would wrongly satisfy <= / >= comparisons).
  sql = sql.replace(/datetime\(\s*([a-z_][a-z0-9_.]*|\$\d+)\s*\)/gi, "NULLIF($1,'')");
  sql = sql.replace(/\bdate\(\s*([a-z_][a-z0-9_.]*|\$\d+)\s*\)/gi, "substr(NULLIF($1,''),1,10)");

  // 6) SUM(col = 'x')  ->  SUM(CASE WHEN col = 'x' THEN 1 ELSE 0 END)
  sql = sql.replace(
    /SUM\(\s*([a-z0-9_.]+\s*=\s*'[^']*')\s*\)/gi,
    "SUM(CASE WHEN $1 THEN 1 ELSE 0 END)"
  );

  // 7) GROUP_CONCAT(DISTINCT x) -> string_agg(DISTINCT x, ',')
  sql = sql.replace(/GROUP_CONCAT\(DISTINCT\s+([a-z0-9_.]+)\)/gi, "string_agg(DISTINCT $1, ',')");

  // 8) ON CONFLICT( -> ON CONFLICT (
  sql = sql.replace(/ON CONFLICT\(/gi, "ON CONFLICT (");

  return sql;
}

async function exec(sql, params) {
  return activeClient().query(translate(sql), params);
}

// better-sqlite3-compatible prepared-statement object (async methods).
function prepare(sqlRaw) {
  const text = translate(sqlRaw);
  const client = () => activeClient();
  return {
    async get(...params) {
      const r = await client().query(text, params);
      return r.rows[0];
    },
    async all(...params) {
      const r = await client().query(text, params);
      return r.rows;
    },
    async run(...params) {
      const r = await client().query(text, params);
      return { changes: r.rowCount, lastInsertRowid: r.rows?.[0]?.id };
    },
  };
}

function transaction(fn) {
  return async (...args) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await als.run({ client }, () => fn(...args));
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  };
}

async function close() {
  await pool.end();
}

// ---- Schema (Postgres dialect) ----
async function initSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS templates (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS history (
      id SERIAL PRIMARY KEY,
      student_name TEXT,
      email TEXT NOT NULL,
      company TEXT,
      role TEXT,
      subject TEXT,
      body TEXT,
      status TEXT DEFAULT 'pending',
      error TEXT,
      template_id INTEGER,
      batch_id TEXT,
      scheduled_at TEXT,
      sent_at TEXT,
      created_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS companies (
      id SERIAL PRIMARY KEY,
      company_name TEXT NOT NULL,
      hr_name TEXT,
      designation TEXT,
      hr_email TEXT NOT NULL UNIQUE,
      phone TEXT,
      website TEXT,
      linkedin TEXT,
      industry TEXT,
      city TEXT,
      state TEXT,
      country TEXT,
      status TEXT DEFAULT 'New',
      last_contact_date TEXT,
      last_reply_date TEXT,
      follow_up_date TEXT,
      meeting_date TEXT,
      meeting_link TEXT,
      student_count TEXT,
      job_role TEXT,
      brochure_link TEXT,
      notes TEXT,
      created_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS drafts (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data TEXT,
      updated_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS replies (
      id SERIAL PRIMARY KEY,
      history_id INTEGER NOT NULL,
      imap_uid INTEGER,
      from_addr TEXT,
      subject TEXT,
      body TEXT,
      received_at TEXT,
      category TEXT,
      cache_key TEXT,
      created_at TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS'),
      UNIQUE(history_id, imap_uid)
    );
  `);

  // Columns added over time (idempotent).
  const historyCols = [
    ["attachments", "TEXT"], ["message_id", "TEXT"], ["replied_at", "TEXT"],
    ["reply_from", "TEXT"], ["reply_snippet", "TEXT"], ["reply_body", "TEXT"],
    ["in_reply_to", "TEXT"], ["ai_intro", "TEXT"], ["reply_category", "TEXT"],
    ["reply_cache_key", "TEXT"],
  ];
  for (const [col, def] of historyCols) {
    await pool.query(`ALTER TABLE history ADD COLUMN IF NOT EXISTS ${col} ${def}`);
  }

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_replies_history ON replies(history_id);
    CREATE INDEX IF NOT EXISTS idx_history_message_id ON history(message_id);
    CREATE INDEX IF NOT EXISTS idx_history_email ON history(email);
    CREATE INDEX IF NOT EXISTS idx_history_batch ON history(batch_id, status);
  `);
}

async function seedSettings() {
  const defaults = [
    ["smtp_host", "smtp.gmail.com"], ["smtp_port", "465"], ["gmail_user", ""],
    ["gmail_app_password", ""], ["sender_name", "Placement Cell"],
    ["signature", "Regards,\nPlacement Cell"], ["college_name", ""],
    ["college_location", ""], ["placement_officer", ""], ["contact_number", ""],
    ["website", ""], ["brochure_link", ""], ["bulk_footer", "off"],
    ["daily_limit", "150"], ["groq_api_key", ""],
    ["batch_description", "graduating M.Tech (Applied AI) students skilled in AI, ML, NLP and LLMs"],
  ];
  for (const [key, value] of defaults) {
    await pool.query(
      "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING",
      [key, value]
    );
  }
}

async function seedTemplates() {
  const templates = [
    ["Interview Shortlist", "Interview Opportunity at {{company_name}}",
`Dear {{student_name}},

Congratulations! You have been shortlisted for the {{job_role}} position at {{company_name}}.

Interview Date: {{deadline}}
Meeting Link: {{meeting_link}}

Please be available 10 minutes before the scheduled time.

{{signature}}`],
    ["Application Reminder", "Reminder: Apply for {{job_role}} at {{company_name}}",
`Dear {{student_name}},

This is a gentle reminder to complete your application for the {{job_role}} role at {{company_name}}.

Deadline: {{deadline}}
Apply here: {{meeting_link}}

Do not miss this opportunity!

{{signature}}`],
    ["Offer Congratulations", "Congratulations! Offer from {{company_name}}",
`Dear {{student_name}},

We are delighted to inform you that {{company_name}} has extended an offer for the {{job_role}} position.

Please review the details and respond by {{deadline}}.

{{signature}}`],
    ["Placement Invitation", "Campus Placement Invitation from {{college_name}}",
`Dear {{hr_name}},

Greetings from {{college_name}}, {{college_location}}.

We would be delighted to invite {{company_name}} to explore campus placement opportunities for our students. We currently have {{student_count}} eligible students across relevant programs and would be happy to share profiles aligned with your hiring needs.

Please let us know a convenient time to discuss your requirements for {{job_role}} roles.

College website: {{website}}
Brochure: {{brochure_link}}

{{signature}}`],
    ["Internship Invitation", "Internship Collaboration Opportunity with {{college_name}}",
`Dear {{hr_name}},

I am reaching out from {{college_name}} to request internship opportunities for our students at {{company_name}}.

Our students are available for internships in roles such as {{job_role}}, and we would be glad to coordinate profiles, interviews, and onboarding support from our placement cell.

Please let us know if your team is open to discussing internship requirements.

{{signature}}`],
    ["Campus Drive Invitation", "Invitation to Conduct a Campus Recruitment Drive",
`Dear {{hr_name}},

We invite {{company_name}} to conduct a campus recruitment drive at {{college_name}}, {{college_location}}.

Our placement team can support pre-placement talks, student shortlisting, assessments, interviews, and joining coordination. We would be happy to schedule the drive on {{meeting_date}} or another date convenient for your team.

Meeting link: {{meeting_link}}

{{signature}}`],
    ["Recruitment Request", "Request for Recruitment Partnership with {{company_name}}",
`Dear {{hr_name}},

I hope you are doing well. I am writing to explore recruitment opportunities between {{company_name}} and {{college_name}}.

We would appreciate the opportunity to share student profiles for {{job_role}} openings and understand your hiring plans for fresh graduates and interns.

Please let us know a suitable time for a brief discussion.

{{signature}}`],
    ["Follow-up Email", "Follow-up: Placement Collaboration with {{company_name}}",
`Dear {{hr_name}},

This is a follow-up regarding our previous communication about placement and internship opportunities with {{company_name}}.

We would be grateful if you could let us know whether your team is open to receiving student profiles or scheduling a campus hiring discussion.

{{signature}}`],
    ["Reminder Email", "Reminder: Campus Hiring Discussion",
`Dear {{hr_name}},

This is a gentle reminder for our scheduled discussion with {{company_name}} on {{meeting_date}}.

Meeting link: {{meeting_link}}

Please let us know if any change is required.

{{signature}}`],
    ["Thank You Email", "Thank You from {{college_name}} Placement Cell",
`Dear {{hr_name}},

Thank you for taking the time to connect with us regarding placement opportunities with {{company_name}}.

We appreciate your interest and look forward to working together for student internships, placements, and future recruitment drives.

{{signature}}`],
    ["Meeting Confirmation", "Meeting Confirmation with {{college_name}} Placement Cell",
`Dear {{hr_name}},

This is to confirm our meeting with {{company_name}} on {{meeting_date}}.

Meeting link: {{meeting_link}}

Agenda: placement opportunities, internship roles, student profiles, and possible recruitment partnership.

{{signature}}`],
    ["Partnership Proposal", "Placement Partnership Proposal from {{college_name}}",
`Dear {{hr_name}},

We would like to propose a placement partnership between {{company_name}} and {{college_name}}.

The partnership can include campus recruitment drives, internships, industrial visits, guest sessions, and priority sharing of suitable student profiles for {{job_role}} roles.

We would be happy to discuss how our placement cell can support your hiring plans.

{{signature}}`],
  ];
  for (const [name, subject, body] of templates) {
    await pool.query(
      `INSERT INTO templates (name, subject, body)
       SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM templates WHERE name = $1)`,
      [name, subject, body]
    );
  }
}

// Top-level await: schema + seeds are ready before anything imports `db`.
console.log(`  [db] connecting to Postgres (${isLocal ? "local" : "remote"}, tz=${config.DB_TIMEZONE})`);
await initSchema();
await seedSettings();
await seedTemplates();
console.log("  [db] schema ready");

const db = { prepare, transaction, close, query: exec, pool };
export default db;
