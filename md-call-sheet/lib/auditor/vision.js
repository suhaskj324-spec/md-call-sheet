// AI vision review and outreach drafting with Claude. Only runs when ANTHROPIC_API_KEY is set;
// otherwise the audit says so and the Visual Design category is left unscored (never guessed).
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = process.env.AUDITOR_MODEL || "claude-opus-5-5";
export const aiReady = () => !!process.env.ANTHROPIC_API_KEY;

let client;
const getClient = () => (client ||= new Anthropic({ timeout: 120000, maxRetries: 2 }));

const S = (type, extra = {}) => ({ type, ...extra });
const obj = (props) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });
const rating = obj({ rating: S("integer", { description: "1 (very poor) to 5 (excellent)" }), note: S("string") });

const VISION_SCHEMA = obj({
  visualScore: S("integer", { description: "0-100 visual design quality" }),
  visualBreakdown: obj({ typography: rating, color: rating, layout: rating, hierarchy: rating, branding: rating, imagery: rating, professionalism: rating }),
  perceivedEra: S("string", { description: "e.g. 'looks like a 2012-era template' or 'modern'" }),
  summary: S("string"),
  issues: { type: "array", items: obj({
    category: S("string", { enum: ["visual", "ux", "mobile", "performance", "business", "seo"] }),
    severity: S("string", { enum: ["high", "medium", "low"] }),
    title: S("string"), detail: S("string"), evidence: S("string"),
  }) },
  strengths: { type: "array", items: S("string") },
  recommendations: { type: "array", items: obj({ title: S("string"), detail: S("string"), impact: S("string", { enum: ["high", "medium", "low"] }) }) },
  relevance: obj({ booking: S("boolean"), menu: S("boolean"), quoteForm: S("boolean"), hours: S("boolean"), note: S("string") }),
});

const VISION_SYSTEM = `You are a senior web designer auditing a small local business's website in Maryland for a web-design consultant.
You get two real screenshots (desktop 1366px wide, mobile 390px wide) and facts measured by a browser.
Rules:
- Only report problems you can see in the screenshots or that the measured facts show. Never invent features, text or numbers.
- Every issue needs concrete evidence: where on the screenshot, or which measured fact.
- Judge against what this kind of business needs. Do not fault a plumber for lacking online booking or a law firm for lacking a menu.
- Be fair: name real strengths too. A clean, modern site should score high.
- visualScore guide: 90+ polished and modern; 75-89 good; 60-74 dated or inconsistent; 40-59 clearly outdated or messy; under 40 broken-looking or amateur.
- Keep each detail to 1-3 sentences, plain English a business owner understands.`;

function stopCheck(msg) {
  if (msg.stop_reason === "refusal") throw new Error("The AI declined this request");
  if (msg.stop_reason === "max_tokens") throw new Error("The AI answer was cut off");
  const text = msg.content.filter(b => b.type === "text").map(b => b.text).join("");
  return JSON.parse(text);
}

export async function visionReview({ biz, shots, facts }) {
  if (!aiReady()) return { ok: false, error: "ANTHROPIC_API_KEY is not set" };
  const content = [];
  if (shots.d) content.push({ type: "text", text: "Desktop screenshot:" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: shots.d } });
  if (shots.m) content.push({ type: "text", text: "Mobile screenshot:" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: shots.m } });
  content.push({ type: "text", text: `Business: ${biz.name} — ${biz.category}${biz.city ? ", " + biz.city : ""}, Maryland.\nWebsite: ${biz.website}\n\nMeasured facts (JSON):\n${JSON.stringify(facts).slice(0, 14000)}\n\nReturn the audit JSON.` });
  try {
    const msg = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: { type: "json_schema", schema: VISION_SCHEMA } },
      system: VISION_SYSTEM,
      messages: [{ role: "user", content }],
    });
    const data = stopCheck(msg);
    data.visualScore = Math.max(0, Math.min(100, Math.round(data.visualScore)));
    return { ok: true, model: msg.model, usage: { input: msg.usage?.input_tokens, output: msg.usage?.output_tokens }, ...data };
  } catch (e) {
    return { ok: false, error: aiError(e) };
  }
}

function aiError(e) {
  if (e instanceof Anthropic.AuthenticationError) return "The Anthropic API key was rejected";
  if (e instanceof Anthropic.RateLimitError) return "Anthropic rate limit reached; try again later";
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status ?? ""}: ${String(e.message).slice(0, 200)}`;
  return String(e?.message || e).slice(0, 200);
}

const OUTREACH_SCHEMA = obj({
  problems: { type: "array", items: S("string") },
  improvements: { type: "array", items: S("string") },
  opening: S("string"),
  emailSubject: S("string"),
  emailBody: S("string"),
});

export async function aiOutreach({ report, sender }) {
  if (!aiReady()) return { ok: false, error: "ANTHROPIC_API_KEY is not set" };
  const b = report.biz;
  const brief = {
    business: { name: b.name, category: b.category, city: b.city, county: b.county, website: b.website, rating: b.rating, reviews: b.reviews },
    websiteScore: report.scores.quality, label: report.scores.label,
    issues: report.issues.slice(0, 10).map(i => ({ category: i.category, severity: i.severity, title: i.title, detail: i.detail, evidence: i.evidence })),
    strengths: report.vision?.strengths || [],
  };
  try {
    const msg = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "low", format: { type: "json_schema", schema: OUTREACH_SCHEMA } },
      system: `You write outreach drafts for ${sender}, an independent web developer in Maryland. The drafts are reviewed by a human before anything is sent.
Rules: be truthful and specific — use only the audit findings given; never exaggerate, never claim to be from the business's area unless stated, never promise results.
Friendly, professional, brief. No pressure tactics. Exactly 3 problems and 3 improvements, each one sentence.
The cold-call opening is 2-4 spoken sentences. The email is under 150 words, signed "${sender}", and offers to send the full audit for free.`,
      messages: [{ role: "user", content: `Audit findings (JSON):\n${JSON.stringify(brief)}` }],
    });
    return { ok: true, model: msg.model, ...stopCheck(msg) };
  } catch (e) {
    return { ok: false, error: aiError(e) };
  }
}
