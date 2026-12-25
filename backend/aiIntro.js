// import { chat } from "./groq.js";

// /**
//  * Generate the 2-3 personalised sentences for the {{ai_intro}} slot.
//  * The LLM writes ONLY the intro — never the whole email — so placeholders and
//  * structure stay fixed and safe. CSV company_info is the source of truth; when
//  * empty, the model falls back to its own knowledge under a no-fabrication rule.
//  */

// const SYSTEM = `You write short, professional opening lines for campus-placement
// invitation emails sent by a university placement cell to a company's HR.

// Rules:
// - Output ONLY 2-3 sentences. No greeting, no sign-off, no subject. Do not use the recipient's name.
// - Connect the company to the students' strengths (AI, ML, NLP, LLMs, data science, software engineering).
// - If given company context, use it. If NOT given context and you are not certain what the company does,
//   DO NOT invent facts — write a strong generic line focused on the students instead.
// - Plain sentences. No markdown, no bullet points, no line breaks.
// - Warm and professional, not salesy.`;

// export async function generateIntro(company, batchLine) {
//   const { name, info, role, website } = company;
//   const parts = [];
//   if (info) parts.push(`What the company does: ${info}`);
//   if (role) parts.push(`Role they may hire for: ${role}`);
//   if (website) parts.push(`Website (hint only): ${website}`);
//   const context = parts.length ? parts.join("\n") : "No verified context provided — do not invent facts about this company.";

//   const user = `Company: ${name}
// ${context}

// Students on offer: ${batchLine}

// Write the 2-3 sentence opening now.`;

//   const text = await chat(
//     [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
//     { temperature: 0.7, maxTokens: 220 }
//   );
//   return text.replace(/\s*\n+\s*/g, " ").trim();
// }

// export async function generateMany(companies, batchLine, { concurrency = 3 } = {}) {
//   const results = [];
//   let i = 0;
//   async function worker() {
//     while (i < companies.length) {
//       const idx = i++;
//       const c = companies[idx];
//       try {
//         results[idx] = { ...c, ai_intro: await generateIntro(c, batchLine), error: null };
//       } catch (err) {
//         results[idx] = { ...c, ai_intro: "", error: err.message };
//       }
//     }
//   }
//   await Promise.all(Array.from({ length: Math.min(concurrency, companies.length) }, worker));
//   return results;
// }



import { chat } from "./groq.js";

/**
 * Generate 2-3 personalized sentences for the {{ai_intro}} slot.
 * Context: Individual cold job outreach by an ML / GenAI Engineer.
 *
 * The LLM writes ONLY the intro — never the whole email.
 * Company information is the source of truth.
 */

const SYSTEM = `You write personalized opening lines for cold job outreach emails
sent by an individual Machine Learning / GenAI Engineer to company HR professionals.

Candidate profile:
- 2.5+ years of industry experience at Orange Business.
- Experience building Python backend services and ML applications.
- Worked on XGBoost-based infrastructure forecasting solutions.
- Hands-on experience with NLP, LangChain, LangGraph, RAG, Azure OpenAI and LLMs.
- Experience with Docker, OpenShift, CI/CD and production deployments.
- Currently pursuing M.Tech in Computational Mathematics.

Rules:
- Output ONLY 2-3 sentences.
- No greeting, sign-off, subject, or recipient name.
- Write from the candidate's perspective using "I".
- Personalize the opening based on what the company actually does.
- Connect the company's business, products, or technology to the candidate's ML/AI experience.
- If the HR role is provided, subtly adapt the language to their recruitment responsibility.
- If company information is available, use it as the primary source of truth.
- If company information is missing or insufficient, do not invent company facts.
  Instead, write a natural opening focused on the candidate's professional interests.
- Do not claim that the candidate has experience in technologies or domains
  not mentioned in the candidate profile.
- Do not assume the company is hiring.
- Avoid generic flattery such as "leading company", "renowned organization",
  "amazing work", or "innovative organization".
- Avoid asking for a job or referral in the introduction.
  The main email will contain that request.
- Do not repeat the candidate's entire resume.
- Plain sentences only. No markdown, bullets, or line breaks.
- Tone: professional, natural, confident, concise, and human.
- Avoid sounding like an AI-generated mass email.`;

export async function generateIntro(company, batchLine) {
  const { name, info, role, website } = company;

  const parts = [];

  if (info) parts.push(`Company information: ${info}`);
  if (role) parts.push(`HR recipient designation: ${role}`);
  if (website) parts.push(`Company website (reference only): ${website}`);

  const context = parts.length
    ? parts.join("\n")
    : "No verified company information provided. Do not invent company facts.";

  const user = `Company: ${name}

${context}

Candidate background:
${batchLine}

Write 2-3 personalized opening sentences for an individual cold job outreach email.`;

  const text = await chat(
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: user }
    ],
    { temperature: 0.5, maxTokens: 180 }
  );

  return text.replace(/\s*\n+\s*/g, " ").trim();
}

export async function generateMany(
  companies,
  batchLine,
  { concurrency = 3 } = {}
) {
  const results = [];
  let i = 0;

  async function worker() {
    while (i < companies.length) {
      const idx = i++;
      const c = companies[idx];

      try {
        results[idx] = {
          ...c,
          ai_intro: await generateIntro(c, batchLine),
          error: null
        };
      } catch (err) {
        results[idx] = {
          ...c,
          ai_intro: "",
          error: err.message
        };
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, companies.length) },
      worker
    )
  );

  return results;
}
