// Small shared helpers for the Website Auditor. No secrets or I/O state live here.

export const UA = "MarylandWebsiteAuditor/1.0 (+private research tool; respects robots.txt)";
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const now = () => Date.now();
export const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(v)));

export function uid(prefix = "") {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export const str = (v, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/* ---------- normalising for matching ---------- */

const NAME_STOP = new Set(["the", "llc", "inc", "co", "corp", "corporation", "ltd", "company", "and", "of", "md", "maryland", "pllc", "pc", "lp", "llp"]);
export function nameTokens(n) {
  return String(n || "").toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ")
    .split(" ").filter(t => t && !NAME_STOP.has(t));
}
export const nameKey = n => nameTokens(n).join("");
export function jaccard(a, b) {
  const A = new Set(a), B = new Set(b); if (!A.size || !B.size) return 0;
  let i = 0; for (const t of A) if (B.has(t)) i++;
  return i / (A.size + B.size - i);
}
export function phone10(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "1") return d.slice(1);
  return d.length === 10 ? d : "";
}
export function fmtPhone(p) {
  const d = phone10(p); return d ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(p || "");
}

// Sites that list a business but are not the business's own website.
const NOT_OWN_SITE = [
  "facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "linkedin.com", "youtube.com",
  "yelp.com", "yellowpages.com", "google.com", "goo.gl", "g.page", "business.site", "bbb.org", "nextdoor.com",
  "mapquest.com", "manta.com", "angi.com", "angieslist.com", "homeadvisor.com", "thumbtack.com", "houzz.com",
  "tripadvisor.com", "opentable.com", "grubhub.com", "doordash.com", "ubereats.com", "seamless.com", "toasttab.com",
  "booksy.com", "vagaro.com", "styleseat.com", "squareup.com", "square.site", "linktr.ee", "businesssusa.org",
  "chamberofcommerce.com", "superpages.com", "bizapedia.com", "zola.com", "theknot.com", "buildzoom.com",
  "allmenus.com", "menupages.com", "zmenu.com", "porch.com", "birdeye.com", "salontarget.com",
];
export function hostOf(url) {
  try { return new URL(/^https?:\/\//i.test(url) ? url : "http://" + url).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}
// Registrable-ish domain: last two labels (good enough for .com/.net/.org/.us/.biz small-business sites).
export function domainOf(url) {
  const h = hostOf(url); if (!h) return "";
  const p = h.split("."); return p.length > 2 ? p.slice(-2).join(".") : h;
}
export function isDirectoryHost(url) {
  const h = hostOf(url); if (!h) return false;
  return NOT_OWN_SITE.some(d => h === d || h.endsWith("." + d));
}
export function normUrl(url) {
  const s = String(url || "").trim(); if (!s) return "";
  const u = /^https?:\/\//i.test(s) ? s : "http://" + s;
  try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) return ""; return x.href; } catch { return ""; }
}

/* ---------- network ---------- */

export async function fetchWithTimeout(url, opts = {}, ms = 15000) {
  return fetch(url, { redirect: "follow", ...opts, headers: { "User-Agent": UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(ms) });
}

export function errText(e) {
  const m = String(e?.cause?.code || e?.code || e?.name || "") + " " + String(e?.message || e || "");
  return m.trim().slice(0, 300);
}

export function safeJSON(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }
