import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

console.log("Starting evaluation...");   // you should see this immediately

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_PREF = ["openai/gpt-oss-120b","openai/gpt-oss-20b","qwen/qwen3.6-27b",
                    "llama-3.3-70b-versatile","llama-3.1-8b-instant"];
const BASE = "https://api.groq.com/openai/v1";
const CATS = ["interested","declined","needs_info","auto_reply","other"];

const SYSTEM = `You classify a company HR's reply to a university placement-drive
invitation into exactly one category:
- interested : positive, wants to proceed, schedule, or share details
- declined   : not hiring, not interested, or a clear no
- needs_info : asking questions or requesting more information
- auto_reply : out-of-office / automated / no human intent
- other      : none of the above
Respond with JSON only: {"category":"<one>"}`;

const TESTSET = [
  // ---- interested (10) ----
  ["yes please go ahead, we're keen to participate this year","interested"],
  ["Sounds good. Count us in for the drive — just let us know the dates that work.","interested"],
  ["We would be glad to visit the campus. Kindly share the schedule.","interested"],
  ["Sure, we're interested. Our TA team will reach out to set it up.","interested"],
  ["Great, let's do it. Please add us to the list of recruiters.","interested"],
  ["Happy to proceed. Can you book a slot for us in the first week of next month?","interested"],
  ["This works for us. We'll confirm the panel from our side shortly.","interested"],
  ["definitely interested, pls share next steps","interested"],
  ["We discussed internally and we'd like to move forward with a virtual drive.","interested"],
  ["Yes we are on board. Looking forward to meeting your students.","interested"],
  // ---- declined (10) ----
  ["Thanks but we've paused campus hiring for this financial year.","declined"],
  ["not looking to hire freshers right now, maybe later","declined"],
  ["We appreciate the invite however our headcount is frozen at the moment.","declined"],
  ["Sorry, this isn't something we can take up currently.","declined"],
  ["We'll skip this cycle. Do reach out next year.","declined"],
  ["Unfortunately your students' profiles don't match what we're hiring for.","declined"],
  ["No requirement as of now. Regards, HR","declined"],
  ["We have already closed our fresher intake for this season.","declined"],
  ["regret to inform we won't be participating this time","declined"],
  ["Thank you, but we are not conducting campus placements.","declined"],
  // ---- needs_info (10) ----
  ["Before we commit, could you share the placement brochure and CGPA cut-offs?","needs_info"],
  ["what roles are you targeting and whats the expected CTC range?","needs_info"],
  ["Can you tell us how many students are eligible and their core skills?","needs_info"],
  ["We might be interested — do you have candidates with Python and ML experience?","needs_info"],
  ["Is this an on-campus or virtual drive, and what are the dates?","needs_info"],
  ["Could you send more details about the batch size and specializations?","needs_info"],
  ["Please share the student list with their projects before we decide.","needs_info"],
  ["what is the process and timeline you are proposing for the recruitment?","needs_info"],
  ["Do the students have any prior internship experience? Need this to evaluate.","needs_info"],
  ["Kindly provide eligibility criteria and whether there's a stipend or bond.","needs_info"],
  // ---- auto_reply (10) ----
  ["Out of office until 30th Nov. I'll respond on my return. For urgent issues contact my manager.","auto_reply"],
  ["Thank you for contacting us. This is an automated reply confirming receipt of your email.","auto_reply"],
  ["I am travelling with limited email access and will revert next week.","auto_reply"],
  ["AutoReply: The recruitment team is currently offline during the holiday period.","auto_reply"],
  ["Your message has been received. A member of our team will get back to you.","auto_reply"],
  ["Please note this inbox is no longer monitored. Write to careers@company.com instead.","auto_reply"],
  ["I'm currently on leave. For hiring queries, please contact Ms. Rao.","auto_reply"],
  ["Delivery status: your email has been queued. This is a system-generated message.","auto_reply"],
  ["On leave till Monday, kindly expect a delay in response.","auto_reply"],
  ["This is an automatic acknowledgement. Do not reply to this email.","auto_reply"],
  // ---- other (10) ----
  ["thanks","other"],
  ["Ok received, will revert.","other"],
  ["Looping in my colleague who handles campus hiring.","other"],
  ["Noted with thanks.","other"],
  ["Please remove us from this mailing list.","other"],
  ["Got it.","other"],
  ["Forwarding to the relevant team for review.","other"],
  ["Thank you for the information.","other"],
  ["Who is this regarding?","other"],
  ["Received.","other"],
];

function loadKeys() {
  let raw = process.env.GROQ_KEYS || process.env.GROQ_API_KEY || "";
  if (!raw) {
    for (const p of [path.join(__dirname, ".env"), path.join(process.cwd(), ".env")]) {
      try {
        const line = fs.readFileSync(p, "utf8").split(/\r?\n/)
          .find(l => /^\s*GROQ_(KEYS|API_KEY)\s*=/.test(l));
        if (line) { raw = line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, ""); break; }
      } catch {}
    }
  }
  return raw.split(",").map(s => s.trim()).filter(Boolean);
}

let rr = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function resolveModel(KEYS) {
  try {
    const res = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${KEYS[0]}` } });
    const data = await res.json();
    const have = new Set((data.data || []).map(m => m.id));
    return MODEL_PREF.find(m => have.has(m)) || [...have][0] || "openai/gpt-oss-20b";
  } catch { return "openai/gpt-oss-20b"; }
}

async function classify(KEYS, model, text) {
  const MAP = { interested:"interested", declined:"declined", needsinfo:"needs_info",
                autoreply:"auto_reply", other:"other" };
  for (let a = 0; a < KEYS.length + 1; a++) {
    const key = KEYS[(rr++) % KEYS.length];
    try {
      const res = await fetch(`${BASE}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, temperature: 0, max_tokens: 300,
          messages: [{ role: "system", content: SYSTEM },
                     { role: "user", content: `Reply:\n"""${text}"""` }] }),
      });
      if (res.status === 429) { await sleep(1500); continue; }
      const data = await res.json();
      const content = (data.choices?.[0]?.message?.content || "").toLowerCase();
      const m = content.match(/needs[_\s]?info|auto[_\s]?reply|interested|declined|other/);
      if (m) return MAP[m[0].replace(/[_\s]/g, "")] || "other";
      return "other";
    } catch { await sleep(1000); }
  }
  return "other";
}

async function main() {
  const KEYS = loadKeys();
  if (!KEYS.length) {
    console.error("ERROR: no keys found. Your .env needs a line like:  GROQ_KEYS=key1,key2,key3");
    return;
  }
  console.log(`Keys loaded from .env: ${KEYS.length} (round-robin)`);
  const model = await resolveModel(KEYS);
  console.log(`Model: ${model}   |   Test messages: ${TESTSET.length}\n`);

  const idx = Object.fromEntries(CATS.map((c, i) => [c, i]));
  const M = CATS.map(() => CATS.map(() => 0));
  const wrong = [];
  let correct = 0;

  for (let i = 0; i < TESTSET.length; i++) {
    const [text, truth] = TESTSET[i];
    const pred = await classify(KEYS, model, text);
    M[idx[truth]][idx[pred]]++;
    if (pred === truth) correct++; else wrong.push([truth, pred, text]);
    console.log(`  [${i + 1}/${TESTSET.length}] ${truth} -> ${pred}${pred === truth ? "" : "   X"}`);
    await sleep(500);
  }

  const acc = ((correct / TESTSET.length) * 100).toFixed(1);
  const pad = s => String(s).padEnd(11);
  console.log(`\n========= CONFUSION MATRIX (rows = true, cols = predicted) =========\n`);
  console.log("true\\pred   " + CATS.map(pad).join(""));
  CATS.forEach((c, i) => console.log(pad(c) + " " + M[i].map(pad).join("")));
  console.log(`\nOverall accuracy = ${correct} / ${TESTSET.length} = ${acc}%\n`);

  console.log("Per-category (precision / recall):");
  CATS.forEach((c, i) => {
    const tp = M[i][i];
    const colSum = CATS.reduce((s, _, r) => s + M[r][i], 0);
    const rowSum = M[i].reduce((a, b) => a + b, 0);
    console.log(`  ${pad(c)} precision ${colSum ? (tp/colSum*100).toFixed(0) : 0}%   recall ${rowSum ? (tp/rowSum*100).toFixed(0) : 0}%`);
  });

  console.log(`\n---- Markdown table (paste into report) ----\n`);
  console.log("| True \\\\ Predicted | " + CATS.join(" | ") + " |");
  console.log("|" + "---|".repeat(CATS.length + 1));
  CATS.forEach((c, i) => console.log(`| **${c}** | ` + M[i].join(" | ") + " |"));

  if (wrong.length) {
    console.log(`\n---- Misclassified (${wrong.length}) ----`);
    wrong.forEach(([t, p, txt]) => console.log(`  true=${t}  pred=${p}  "${txt.slice(0, 60)}"`));
  }
}

main().catch(err => { console.error("FATAL ERROR:", err); process.exit(1); });