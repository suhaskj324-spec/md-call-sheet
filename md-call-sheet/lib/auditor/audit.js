// One complete audit of one business, from verification to stored report.
import crypto from "node:crypto";
import { redis } from "../../api/_lib.js";
import { AK, hgetJSON, hsetJSON, getJSON, pushList, getSettings } from "./store.js";
import { verifyWebsite } from "./verify.js";
import { browseSite, browserReady } from "./browser.js";
import { runPageSpeed } from "./pagespeed.js";
import { visionReview, aiReady, aiOutreach } from "./vision.js";
import { scoreAudit, opportunityScore, classify, qualityLabel, CAT_LABEL } from "./scoring.js";
import { buildIndex, findMatch } from "./matching.js";
import { now, hostOf, errText, phone10, isDirectoryHost } from "./util.js";

export const bizIdFor = key => "b" + crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 11);

// Save a discovered business, reusing an existing record for the same place (same source key,
// phone or website domain) so two sources never create two audits of one business.
export async function upsertBusiness(b, existingById) {
  const all = existingById || {};
  let id = bizIdFor(b.key);
  if (!all[id]) {
    const ph = phone10(b.phone), dom = b.website ? hostOf(b.website) : "";
    for (const [eid, e] of Object.entries(all)) {
      if ((ph && phone10(e.phone) === ph) || (dom && e.website && hostOf(e.website) === dom)) { id = eid; break; }
    }
  }
  const prev = all[id];
  const rec = prev
    ? { ...prev, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== "" && v != null && !(Array.isArray(v) && !v.length))), id, discoveredAt: prev.discoveredAt, sources: [...new Set([...(prev.sources || [prev.source]), b.source])] }
    : { ...b, id, discoveredAt: now(), sources: [b.source] };
  all[id] = rec;
  await hsetJSON(AK.biz, id, rec);
  return { id, isNew: !prev, rec };
}

function baseSummary(biz) {
  return {
    id: biz.id, name: biz.name, category: biz.category, county: biz.county || "", city: biz.city || "", address: biz.address || "",
    phone: biz.phone || "", email: biz.email || "", website: biz.website || biz.listedUrl || "", source: biz.source, discoveredAt: biz.discoveredAt,
    rating: biz.rating ?? null, reviews: biz.reviews ?? null, chain: !!biz.chain,
  };
}

export async function runAudit(bizId, { jobId = "" } = {}) {
  const biz = await hgetJSON(AK.biz, bizId);
  if (!biz) throw new Error("Business not found");
  const settings = await getSettings();
  const prevSum = await hgetJSON(AK.sum, bizId);
  const t0 = now();
  let status, verify = null, browse = null, psi = null, vision = null, scored = null, note = "";

  if (!biz.website) {
    status = "no-website";
    note = biz.listedUrl && isDirectoryHost(biz.listedUrl) ? `Only a listing page was found (${hostOf(biz.listedUrl)}), no website of its own` : "No website listed by the source";
  } else {
    verify = await verifyWebsite(biz);
    if (!verify.robotsAllowed) { status = "blocked"; note = verify.error; }
    else if (!verify.reachable) { status = "inaccessible"; note = verify.error; }
    else if (verify.parked) { status = "parked"; note = verify.error; }
    else {
      if (!browserReady()) throw Object.assign(new Error("No browser connected. Add BROWSERLESS_TOKEN in Vercel's environment variables, then redeploy."), { code: "nobrowser" });
      const target = verify.finalUrl || biz.website;
      [browse, psi] = await Promise.all([
        browseSite(target, { robotsRules: verify.robotsRules || [], linkChecks: settings.linkChecks }),
        runPageSpeed(target, "mobile"),
      ]);
      if (browse.blocked) { status = "blocked"; note = browse.error; }
      else if (!browse.desktop) {
        // Could the browser service itself be down? Then retry later instead of blaming the site.
        if (/connect|websocket|browserless|ECONNREFUSED.*(9222|browserless)|Target page, context or browser has been closed|429|Too Many/i.test(browse.error) && !/net::ERR_(NAME|CONNECTION|CERT|SSL|ADDRESS)/.test(browse.error)) {
          throw Object.assign(new Error("Browser service problem: " + browse.error), { code: "retry" });
        }
        status = "inaccessible"; note = "The page didn't render: " + browse.error;
      } else {
        status = "audited";
        if (aiReady() && settings.useAI) {
          const facts = { ...browse.desktop, bodyText: (browse.desktop.bodyText || "").slice(0, 1500), internalLinks: undefined, mobile: browse.mobile, contact: browse.contact, brokenLinks: (browse.links || []).filter(l => !l.ok), lighthouse: psi?.ok ? { scores: psi.scores, metrics: psi.metrics } : null };
          vision = await visionReview({ biz, shots: browse.shots, facts });
        } else vision = { ok: false, error: aiReady() ? "AI review is switched off in Settings" : "ANTHROPIC_API_KEY is not set" };
        scored = scoreAudit({ biz, verify, browse, psi, vision });
      }
    }
  }

  const index = await buildIndex();
  const match = findMatch(index, { ...biz, id: bizId });
  const opp = opportunityScore({ biz, scored, status, verify, browse });
  const classification = classify({ status, quality: scored?.quality ?? null, match, verify });
  const email = biz.email || browse?.desktop?.mailto?.[0] || browse?.contact?.mailto?.[0] || browse?.contact?.emailText || "";
  if (email && !biz.email) { biz.email = email; await hsetJSON(AK.biz, bizId, biz); }

  const report = {
    id: bizId, jobId, version: 1, auditedAt: now(), ms: now() - t0, status, note,
    biz: { ...biz, email },
    verify, psi,
    browse: browse ? { ...browse, shots: undefined, desktop: browse.desktop ? { ...browse.desktop, internalLinks: (browse.desktop.internalLinks || []).length } : null } : null,
    vision: vision?.ok ? vision : vision ? { ok: false, error: vision.error } : null,
    scores: scored ? { quality: scored.quality, label: scored.label, partial: scored.partial, weightsUsed: scored.weightsUsed, categories: scored.categories, profile: scored.profile, need: scored.need } : { quality: null, label: qualityLabel(null) },
    issues: scored?.issues || [], recommendations: scored?.recommendations || [],
    opp, classification, match,
    services: { browser: browserReady() ? "connected" : "missing", ai: vision?.ok ? vision.model : vision?.error || "not used", lighthouse: psi?.ok ? "ok" : psi?.error || "not run" },
  };
  const hasShots = !!(browse?.shots?.d || browse?.shots?.m);
  const sum = {
    ...baseSummary({ ...biz, email }), auditedAt: report.auditedAt, auditStatus: status, note,
    quality: report.scores.quality, qualityLabel: report.scores.label, partial: !!report.scores.partial,
    cat: scored ? Object.fromEntries(Object.entries(scored.categories).map(([k, v]) => [k, v.measured ? v.score : null])) : null,
    opp: opp.score, classification, match: match || null,
    topIssues: (report.issues.length ? report.issues.slice(0, 3).map(i => i.title) : note ? [note] : []),
    hasShots, aiReviewed: !!vision?.ok, lighthouse: !!psi?.ok,
    sync: prevSum?.sync && prevSum.sync.status === "synced" ? { ...prevSum.sync, status: "outdated" } : (prevSum?.sync || { status: "not-synced" }),
    audits: (prevSum?.audits || 0) + 1, jobId,
  };
  const cmds = [["SET", AK.rep(bizId), JSON.stringify(report)], ["HSET", AK.sum, bizId, JSON.stringify(sum)], ["INCR", AK.ver]];
  if (browse?.shots?.d) cmds.push(["SET", AK.shot(bizId, "d"), browse.shots.d]);
  if (browse?.shots?.m) cmds.push(["SET", AK.shot(bizId, "m"), browse.shots.m]);
  // Screenshots are big; send them one per request to stay under Upstash's request limits.
  for (const c of cmds) await redis(c);
  await pushList(AK.hist, { at: report.auditedAt, id: bizId, name: biz.name, category: biz.category, county: biz.county, quality: sum.quality, opp: sum.opp, status, classification, jobId, ms: report.ms }, 3000);
  return sum;
}

/* ---------- outreach (drafts only — nothing is ever sent) ---------- */

const lc = s => s ? s[0].toLowerCase() + s.slice(1) : s;

// How each finding sounds when said out loud to a business owner (short, concrete, no jargon).
const SPOKEN = {
  "no-viewport": "on a phone the site shows up as a tiny desktop page you have to pinch and zoom",
  "overflow": "on a phone the page slides sideways, so it feels a bit broken",
  "small-text-mobile": "the text is really small on a phone",
  "tap-targets": "the buttons are hard to tap on a phone",
  "mobile-nav": "the menu doesn't really fit on a phone screen",
  "no-cta": "there's no obvious 'call' or 'book' button when the page opens",
  "no-tel": "on a phone you can't just tap the number to call",
  "no-nav": "it's hard to find your way around the pages",
  "broken-links": "a few of the links lead to error pages",
  "no-contact": "it's not easy to get in touch through the site",
  "no-booking": "customers can't book or order online",
  "no-quote": "there's no way to ask for a quote online",
  "no-hours": "I couldn't find your hours on the site",
  "no-address": "the address and map aren't easy to find",
  "no-services": "it's hard to see the full list of what you offer",
  "no-testimonials": "none of your reviews show up on the site",
  "no-https": "browsers flag the site as 'Not secure'",
  "slow": "it takes a while to load, especially on a phone",
  "heavy-images": "it's slow to load because of some very large images",
  "outdated": "the design looks like it hasn't been updated in a while",
  "contrast": "some of the text is hard to read against the background",
  "lowres": "some of the photos look blurry or are missing",
  "hierarchy": "the important information doesn't really stand out",
  "no-title": "it doesn't show up well in Google search results",
  "no-meta": "the Google listing for the site isn't very descriptive",
  "no-local": "it's not set up to show up when people nearby search for you",
  "no-schema": "Google can't easily pick up your hours and address from it",
  "noindex": "the site is actually hidden from Google",
};
const spoken = i => SPOKEN[i.id] || lc(i.title);

export function templateOutreach(report, sender) {
  const b0 = report.biz, dom0 = b0.website ? hostOf(b0.website) : "";
  const iss = report.issues.filter((x, k, arr) => arr.findIndex(y => (SPOKEN[y.id] || y.title) === (SPOKEN[x.id] || x.title)) === k);
  if (report.status === "audited" && iss.length) {
    const [a, b, c] = iss.map(spoken);
    const town = b0.city ? ` in ${b0.city}` : "";
    const openers = [
      `Hi, is this ${b0.name}? My name is ${sender}, I'm a web developer here in Maryland. I was looking at your website, ${dom0}, and noticed ${a}${b ? ", and " + b : ""}. I wrote up a short free report on it. Would it be okay if I sent it over?`,
      `Hi, this is ${sender}, I build websites for local businesses${town}. Quick reason for the call: I was on ${dom0} and ${a}. That's usually costing a few customers a month. Do you have two minutes for me to explain what I found?`,
      `Hi, could I speak with the owner? My name is ${sender}. I'm not selling anything today. I just ran a check on ${dom0} and found ${iss.length} things worth fixing, mainly that ${a}${c ? " and " + c : ""}. Can I email you the results, free?`,
    ];
    return {
      problems: iss.slice(0, 3).map(i => `${i.title}: ${i.evidence}`),
      improvements: report.recommendations.slice(0, 3).map(r => `${r.title}: ${r.detail}`),
      opening: openers[0], openers,
      voicemail: `Hi, this message is for ${b0.name}. My name is ${sender}, I'm a web developer in Maryland. I looked at your website and noticed ${a}. I've written up a short free report and I'm happy to send it. No obligation. You can reach me back at this number. Thanks!`,
      emailSubject: `A few notes on ${dom0 || b0.name + "'s website"}`,
      emailBody: `Hi ${b0.name} team,\n\nI'm ${sender}, a web developer in Maryland. I took a look at ${dom0 || "your website"} and noted a few things that may be costing you customers:\n\n${iss.slice(0, 3).map(i => "- " + i.title + " (" + i.evidence + ")").join("\n")}\n\nThe quickest wins would be:\n${report.recommendations.slice(0, 3).map(r => "- " + r.title).join("\n")}\n\nI'm happy to send the full report for free, no strings attached. Just reply and I'll send it over.\n\nBest,\n${sender}`,
      source: "built-in template (from this site's audit findings)",
    };
  }
  return legacyTemplate(report, sender);
}

function legacyTemplate(report, sender) {
  const b = report.biz, dom = b.website ? hostOf(b.website) : "";
  const issues = report.issues.slice(0, 3), recs = report.recommendations.slice(0, 3);
  if (report.status === "no-website") {
    return {
      problems: ["No website of its own, so it only shows up through listings and social pages", "Customers can't see services, prices or hours in one place", "No way to send an enquiry online outside business hours"],
      improvements: ["A simple, fast website with services, hours and location", "Tap-to-call and an enquiry form on every page", "Basic local SEO so it appears for searches in " + (b.city || "the area")],
      opening: `Hi, is this ${b.name}? My name is ${sender}, I'm a web developer here in Maryland. I was looking you up online and couldn't find a website for the business, just ${b.listedUrl ? "a listing page" : "directory listings"}. I help local businesses get a simple, professional site up. Would you be open to a quick chat about it?`,
      openers: [
        `Hi, is this ${b.name}? My name is ${sender}, I'm a web developer here in Maryland. I was looking you up online and couldn't find a website for the business, just ${b.listedUrl ? "a listing page" : "directory listings"}. I help local businesses get a simple, professional site up. Would you be open to a quick chat about it?`,
        `Hi, this is ${sender}. I build websites for local businesses${b.city ? " around " + b.city : ""}. When people search for ${b.name}, there's no website to land on, so they only see listings. Do you have a minute for me to tell you what a simple site could do for you?`,
        `Hi, could I speak with the owner? I'm ${sender}, a Maryland web developer. I noticed ${b.name} doesn't have its own website yet${b.reviews ? `, even with ${b.reviews} reviews online` : ""}. I'd love to show you a quick example of what it could look like. Is now a bad time?`,
      ],
      voicemail: `Hi, this message is for ${b.name}. My name is ${sender}, a web developer in Maryland. I noticed the business doesn't have its own website yet, and I'd be glad to show you a quick example of what one could look like, free. Feel free to call me back at this number. Thanks!`,
      emailSubject: `A website for ${b.name}?`,
      emailBody: `Hi ${b.name} team,\n\nI'm ${sender}, a web developer in Maryland. When I searched for ${b.name}${b.city ? " in " + b.city : ""}, I couldn't find a website for the business, only listings.\n\nA simple site with your services, hours, location and a way to get in touch can bring in customers who search online first. I'd be glad to share a few ideas, free and with no obligation.\n\nBest,\n${sender}`,
      source: "template",
    };
  }
  const p = issues.map(i => `${i.title}: ${i.evidence}`);
  const i1 = issues[0] ? lc(issues[0].title) : "a few things that could be improved", i2 = issues[1] ? lc(issues[1].title) : "";
  return {
    problems: p.length ? p : ["No major problems were found"],
    improvements: recs.map(r => `${r.title}: ${r.detail}`),
    opening: `Hi, is this ${b.name}? My name is ${sender}, I'm a web developer here in Maryland. I was looking at your website${dom ? ", " + dom + "," : ""} and noticed ${i1}${i2 ? ", and " + i2 : ""}. I put together a short free report on what I found. Would it be all right if I sent it over?`,
    emailSubject: `A few notes on ${dom || b.name + "'s website"}`,
    emailBody: `Hi ${b.name} team,\n\nI'm ${sender}, a web developer in Maryland. I took a look at ${dom || "your website"} and wrote down a few things that may be costing you customers:\n\n${issues.map(i => "- " + i.title).join("\n")}\n\nThe quickest wins would be:\n${recs.map(r => "- " + r.title).join("\n")}\n\nI'm happy to send the full report for free, no strings attached. Just reply and I'll send it over.\n\nBest,\n${sender}`,
    source: "template",
  };
}

export async function buildOutreach(bizId, { useAI = true, sender }) {
  const report = await getJSON(AK.rep(bizId));
  if (!report) throw new Error("Audit the business first");
  let pack = null;
  if (useAI && aiReady() && report.issues.length) {
    const r = await aiOutreach({ report, sender });
    if (r.ok) pack = { problems: r.problems.slice(0, 3), improvements: r.improvements.slice(0, 3), opening: r.opening, emailSubject: r.emailSubject, emailBody: r.emailBody, source: "AI (" + r.model + ")" };
    else pack = { ...templateOutreach(report, sender), aiError: r.error };
  } else pack = templateOutreach(report, sender);
  const b = report.biz;
  const prev = await hgetJSON(AK.outreach, bizId);
  const out = {
    ...pack, bizId, createdAt: now(), approved: false, approvedAt: null,
    contact: { name: b.name, phone: b.phone || "", email: b.email || "", website: b.website || "", address: b.address || "", city: b.city || "", county: b.county || "" },
    summary: report.status === "audited" ? `Website ${report.scores.quality}/100 (${report.scores.label}), opportunity ${report.opp.score}/100. ${report.issues.length} issues found${report.scores.partial ? "; visual design not scored" : ""}.` : `${report.status === "no-website" ? "No website" : "Website not reachable"} — opportunity ${report.opp.score}/100.`,
    history: (prev?.history || []).slice(-10),
  };
  await hsetJSON(AK.outreach, bizId, out);
  return out;
}

export { CAT_LABEL, errText };
