// Google PageSpeed Insights (runs Lighthouse on Google's servers). Mobile strategy, since that is
// what most local customers use. Works without a key at a low quota; GOOGLE_PAGESPEED_API_KEY
// raises the quota. The key stays on the server.
import { fetchWithTimeout, errText } from "./util.js";

export const pagespeedKeySet = () => !!process.env.GOOGLE_PAGESPEED_API_KEY;

const OPPS = ["render-blocking-resources", "uses-optimized-images", "modern-image-formats", "uses-responsive-images", "offscreen-images",
  "unused-javascript", "unused-css-rules", "unminified-javascript", "unminified-css", "uses-text-compression", "server-response-time",
  "redirects", "efficient-animated-content", "total-byte-weight", "dom-size", "uses-long-cache-ttl", "font-display"];
const SEO_AUDITS = ["document-title", "meta-description", "link-text", "crawlable-anchors", "is-crawlable", "image-alt", "hreflang", "canonical", "robots-txt", "http-status-code"];

export async function runPageSpeed(url, strategy = "mobile") {
  const p = new URLSearchParams({ url, strategy });
  for (const c of ["performance", "seo", "accessibility", "best-practices"]) p.append("category", c);
  if (process.env.GOOGLE_PAGESPEED_API_KEY) p.set("key", process.env.GOOGLE_PAGESPEED_API_KEY);
  try {
    const r = await fetchWithTimeout("https://www.googleapis.com/pagespeedonline/v5/runPagespeed?" + p, {}, 90000);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, strategy, error: `PageSpeed ${r.status}: ${j.error?.message || "request failed"}`.slice(0, 300) };
    const lh = j.lighthouseResult || {}, a = lh.audits || {}, c = lh.categories || {};
    const sc = k => (c[k] && typeof c[k].score === "number" ? Math.round(c[k].score * 100) : null);
    const num = k => (a[k] && typeof a[k].numericValue === "number" ? a[k].numericValue : null);
    const field = j.loadingExperience?.metrics || null;
    return {
      ok: true, strategy, fetchedAt: Date.now(), lighthouseVersion: lh.lighthouseVersion || "",
      scores: { performance: sc("performance"), seo: sc("seo"), accessibility: sc("accessibility"), bestPractices: sc("best-practices") },
      metrics: {
        fcp: num("first-contentful-paint"), lcp: num("largest-contentful-paint"), tbt: num("total-blocking-time"),
        cls: num("cumulative-layout-shift"), si: num("speed-index"), tti: num("interactive"), weightKB: num("total-byte-weight") ? Math.round(num("total-byte-weight") / 1024) : null,
      },
      field: field ? {
        category: j.loadingExperience.overall_category || "",
        lcp: field.LARGEST_CONTENTFUL_PAINT_MS?.percentile ?? null, inp: field.INTERACTION_TO_NEXT_PAINT?.percentile ?? null,
        cls: field.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile != null ? field.CUMULATIVE_LAYOUT_SHIFT_SCORE.percentile / 100 : null,
      } : null,
      opportunities: OPPS.filter(k => a[k] && typeof a[k].score === "number" && a[k].score < 0.9)
        .map(k => ({ id: k, title: a[k].title, display: a[k].displayValue || "", savingsMs: a[k].details?.overallSavingsMs ?? null }))
        .sort((x, y) => (y.savingsMs || 0) - (x.savingsMs || 0)).slice(0, 8),
      seoFails: SEO_AUDITS.filter(k => a[k] && a[k].score === 0).map(k => ({ id: k, title: a[k].title })),
      a11yFails: Object.values(a).filter(x => x && x.score === 0 && (lh.categories?.accessibility?.auditRefs || []).some(r => r.id === x.id)).map(x => ({ id: x.id, title: x.title })).slice(0, 10),
    };
  } catch (e) {
    return { ok: false, strategy, error: "PageSpeed did not answer: " + errText(e) };
  }
}
