// Real browser visits with Playwright. The browser is either a hosted Chromium (Browserless,
// for Vercel), any CDP endpoint, or a local Chrome/Edge (for running audits on your own PC).
// Forms are inspected, never filled or submitted. Each site gets one desktop visit, one mobile
// visit, at most one extra page (contact) and a small number of polite link checks.
import { fetchWithTimeout, sleep, errText, hostOf } from "./util.js";
import { robotsAllows } from "./verify.js";

const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 MarylandWebsiteAuditor/1.0";
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1 MarylandWebsiteAuditor/1.0";

export function browserMode() {
  if (process.env.BROWSERLESS_TOKEN) return "browserless";
  if (process.env.BROWSER_WS_ENDPOINT) return "cdp";
  if (process.env.AUDIT_LOCAL_BROWSER === "1") return "local";
  return "";
}
export const browserReady = () => !!browserMode();

async function openBrowser() {
  const { chromium } = await import("playwright-core");
  const mode = browserMode();
  if (mode === "browserless") {
    const host = process.env.BROWSERLESS_HOST || "production-sfo.browserless.io";
    const ms = Math.min(120000, +process.env.BROWSERLESS_TIMEOUT_MS || 110000); // free plan: 2-minute sessions
    try {
      return await chromium.connectOverCDP(`wss://${host}?token=${encodeURIComponent(process.env.BROWSERLESS_TOKEN)}&timeout=${ms}`, { timeout: 30000 });
    } catch (e) {
      const m = String(e?.message || e);
      // A 4xx from Browserless means a setup problem (bad token, plan limit) — retrying won't help.
      if (/(400|401|403)|Bad Request|Unauthorized|Forbidden|invalid token/i.test(m)) {
        throw Object.assign(new Error("Browserless refused the connection: " + m.replace(/s+/g, " ").slice(0, 220) + " — check BROWSERLESS_TOKEN in Vercel."), { code: "nobrowser" });
      }
      throw e;
    }
  }
  if (mode === "cdp") return chromium.connectOverCDP(process.env.BROWSER_WS_ENDPOINT, { timeout: 30000 });
  if (mode === "local") return chromium.launch({ channel: process.env.AUDIT_BROWSER_CHANNEL || "chrome", headless: true });
  throw Object.assign(new Error("No browser connected. Add BROWSERLESS_TOKEN in Vercel (or set AUDIT_LOCAL_BROWSER=1 on your PC)."), { code: "nobrowser" });
}

/* ---------- in-page fact collection (runs inside the website's page) ---------- */

const DESKTOP_FACTS = async () => {
  const q = s => Array.from(document.querySelectorAll(s));
  const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity > 0.05; };
  const body = document.body;
  const text = body ? body.innerText || "" : "";
  const html = document.documentElement.outerHTML.slice(0, 400000);
  const meta = n => document.querySelector(`meta[name="${n}"]`)?.getAttribute("content") || "";
  const headings = q("h1,h2,h3,h4,h5,h6").filter(vis).map(h => ({ l: +h.tagName[1], t: (h.innerText || "").trim().slice(0, 120) }));
  const imgs = q("img");
  const imgStats = { total: imgs.length, missingAlt: 0, broken: 0, oversized: 0, lowRes: 0, lazy: 0, samples: [] };
  for (const im of imgs) {
    if (!im.hasAttribute("alt")) imgStats.missingAlt++;
    if (im.loading === "lazy") imgStats.lazy++;
    if (im.complete && im.naturalWidth === 0 && im.currentSrc) imgStats.broken++;
    const cw = im.clientWidth;
    if (cw > 0 && im.naturalWidth > 1600 && im.naturalWidth > cw * 2.5) { imgStats.oversized++; if (imgStats.samples.length < 4) imgStats.samples.push(`${im.currentSrc.slice(0, 120)} is ${im.naturalWidth}px wide but shown at ${cw}px`); }
    if (cw > 220 && im.naturalWidth > 0 && im.naturalWidth < cw * 0.75) imgStats.lowRes++;
  }
  const ldTypes = [];
  const walk = o => { if (!o || typeof o !== "object") return; if (Array.isArray(o)) return o.forEach(walk); const t = o["@type"]; if (t) ldTypes.push(...[].concat(t).map(String)); if (o["@graph"]) walk(o["@graph"]); };
  for (const s of q('script[type="application/ld+json"]')) { try { walk(JSON.parse(s.textContent)); } catch {} }
  const links = q("a[href]").map(a => ({ href: a.href, text: ((a.innerText || a.getAttribute("aria-label") || a.title || "").trim()).slice(0, 60), nav: !!a.closest("nav,header,[role=navigation]"), vis: vis(a) }));
  const navLinks = links.filter(l => l.nav && l.vis && /^https?:/.test(l.href));
  const ctaRe = /\b(call( us| now| today)?|contact( us)?|book|schedule|appointment|get (a |your )?(free )?(quote|estimate)|request|order( online| now)?|reserve|reservation|get started|free consultation|shop now|buy|donate|sign up|join|enroll|apply|menu)\b/i;
  const ctas = q("a,button,input[type=submit],[role=button]").filter(vis).map(el => {
    const t = ((el.innerText || el.value || el.getAttribute("aria-label") || "").trim()).slice(0, 50);
    const r = el.getBoundingClientRect();
    return { t, above: r.top < innerHeight && r.bottom > 0, cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "") };
  }).filter(x => x.t && ctaRe.test(x.t));
  const forms = q("form").map(f => {
    const fields = Array.from(f.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,select"));
    const unlabeled = fields.filter(i => !(i.labels && i.labels.length) && !i.getAttribute("aria-label") && !i.getAttribute("placeholder")).length;
    const kind = /search/i.test(f.getAttribute("role") || "") || fields.some(i => i.type === "search") ? "search" : fields.length >= 2 ? "contact" : "other";
    return { fields: fields.length, unlabeled, submit: !!f.querySelector("button,input[type=submit]"), kind, captcha: /recaptcha|hcaptcha|turnstile/i.test(f.innerHTML) };
  });
  const iframes = q("iframe").map(f => f.src || "").filter(Boolean).slice(0, 20);
  const scripts = q("script[src]").map(s => s.src).slice(0, 80);
  const allSrc = (scripts.join(" ") + " " + iframes.join(" ") + " " + links.map(l => l.href).join(" ")).toLowerCase();
  const platform = /wix\.com|wixstatic/.test(html) ? "Wix" : /squarespace/.test(html) ? "Squarespace" : /wp-content|wp-includes/.test(html) ? "WordPress" : /shopify/.test(html) ? "Shopify" : /weebly/.test(html) ? "Weebly" : /godaddy|img1\.wsimg/.test(html) ? "GoDaddy Website Builder" : /webflow/.test(html) ? "Webflow" : /duda|dudaone|multiscreensite/.test(html) ? "Duda" : "";
  const years = Array.from(text.matchAll(/(?:©|\(c\)|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})/gi)).map(m => +m[1]);
  const fontFamilies = new Set(), sizes = [];
  let n = 0;
  for (const el of q("p,li,a,span,h1,h2,h3,h4,td,button,label")) {
    if (n++ > 500) break;
    if (!vis(el) || !(el.innerText || "").trim()) continue;
    const cs = getComputedStyle(el); fontFamilies.add(cs.fontFamily.split(",")[0].replace(/["']/g, "").trim().toLowerCase()); sizes.push(parseFloat(cs.fontSize));
  }
  // ---- visual design measurements (rendered styles, not guesses) ----
  const rgb = s => { const m = String(s).match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/); return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] } : null; };
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) return c; if (getComputedStyle(e).backgroundImage !== "none") return null; } return { r: 255, g: 255, b: 255, a: 1 }; };
  const textColors = new Set(), bgColors = new Set();
  let lowContrast = 0, contrastChecked = 0, left = Infinity, right = 0, longLines = 0, paras = 0;
  const bodySizes = [];
  let m2 = 0;
  for (const el of q("p,li,a,span,h1,h2,h3,h4,td,label,button")) {
    if (m2++ > 600) break;
    if (!vis(el)) continue;
    const own = Array.from(el.childNodes).some(c => c.nodeType === 3 && c.textContent.trim().length > 2);
    if (!own) continue;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    const fg = rgb(cs.color); if (fg) textColors.add(`${Math.round(fg.r / 24)},${Math.round(fg.g / 24)},${Math.round(fg.b / 24)}`);
    const bg = bgOf(el);
    if (bg) bgColors.add(`${Math.round(bg.r / 24)},${Math.round(bg.g / 24)},${Math.round(bg.b / 24)}`);
    if (fg && bg) {
      const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const big = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.6 && +cs.fontWeight >= 700);
      contrastChecked++; if (ratio < (big ? 3 : 4.5)) lowContrast++;
    }
    if (r.top < innerHeight * 2.5 && r.width > 40) { left = Math.min(left, r.left); right = Math.max(right, r.right); }
    if (el.tagName === "P" && (el.innerText || "").length > 120) { paras++; const cpl = r.width / (parseFloat(cs.fontSize) * 0.5); if (cpl > 110) longLines++; bodySizes.push(parseFloat(cs.fontSize)); }
  }
  const h1el = q("h1").find(vis);
  const bodyFont = bodySizes.length ? bodySizes.sort((a, b) => a - b)[Math.floor(bodySizes.length / 2)] : parseFloat(getComputedStyle(document.body || document.documentElement).fontSize);
  const foldImages = q("img,video,picture,svg").filter(vis).filter(e => { const r = e.getBoundingClientRect(); return r.top < innerHeight && r.width * r.height > 40000; }).length
    + q("section,div,header").filter(e => { const r = e.getBoundingClientRect(); return r.top < innerHeight && r.width > innerWidth * 0.5 && r.height > 250 && getComputedStyle(e).backgroundImage.includes("url("); }).length;
  const datedFonts = [...new Set(q("body,p,h1,h2,a").slice(0, 80).map(e => getComputedStyle(e).fontFamily.toLowerCase()))].filter(f => /comic sans|papyrus|curlz|jokerman|brush script|^"?times new roman"?(,|$)|^serif$|^"?arial black/.test(f));
  const visual = {
    textColors: textColors.size, bgColors: bgColors.size, contrastChecked, lowContrastShare: contrastChecked ? lowContrast / contrastChecked : 0,
    contentWidth: right > left ? Math.round(right - left) : null, longLineShare: paras ? longLines / paras : 0,
    h1Size: h1el ? parseFloat(getComputedStyle(h1el).fontSize) : null, bodyFont, foldImages, datedFonts,
  };

  const lcp = await new Promise(res => { let v = 0; try { new PerformanceObserver(l => { for (const e of l.getEntries()) v = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); } catch {} setTimeout(() => res(v), 150); });
  const cls = await new Promise(res => { let v = 0; try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) v += e.value; }).observe({ type: "layout-shift", buffered: true }); } catch {} setTimeout(() => res(v), 150); });
  const nav = performance.getEntriesByType("navigation")[0];
  const res = performance.getEntriesByType("resource");
  const lower = text.toLowerCase();
  return {
    title: document.title || "", metaDescription: meta("description"), viewport: meta("viewport"), robotsMeta: meta("robots"),
    canonical: document.querySelector('link[rel="canonical"]')?.href || "", lang: document.documentElement.lang || "",
    favicon: !!document.querySelector('link[rel~="icon"]'), ogImage: !!document.querySelector('meta[property="og:image"]'),
    headings: headings.slice(0, 60), h1: headings.filter(h => h.l === 1).map(h => h.t), imgStats,
    ldTypes: [...new Set(ldTypes)].slice(0, 20),
    linkCount: links.length, navLinks: navLinks.slice(0, 40).map(l => ({ href: l.href, text: l.text })),
    internalLinks: links.filter(l => { try { return new URL(l.href).host === location.host; } catch { return false; } }).map(l => ({ href: l.href.split("#")[0], text: l.text })).slice(0, 300),
    telLinks: links.filter(l => l.href.startsWith("tel:")).length, mailto: links.filter(l => l.href.startsWith("mailto:")).map(l => l.href.slice(7).split("?")[0]).slice(0, 5),
    social: [...new Set(links.map(l => l.href).filter(h => /facebook\.com|instagram\.com|twitter\.com|x\.com\/|linkedin\.com|youtube\.com|tiktok\.com|yelp\.com/i.test(h)))].slice(0, 8),
    ctas: ctas.slice(0, 20), ctaAbove: ctas.filter(c => c.above).length, forms, iframes,
    mapEmbed: iframes.some(s => /google\.com\/maps|maps\.google|mapbox|bing\.com\/maps/i.test(s)),
    bookingWidget: (allSrc.match(/calendly|acuityscheduling|squareup\.com\/appointments|square\.site|vagaro|booksy|styleseat|mindbody|schedulicity|opentable|resy\.com|toasttab|chownow|doordash|grubhub|ubereats|setmore|housecallpro|jobber|zocdoc|getsquire|fresha|glossgenius|clover|slicelife|menufy/) || [])[0] || "",
    phoneText: /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/.test(text),
    addressText: /\b\d{2,6}\s+[a-z0-9.'\s]{2,40}\b(st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pike|hwy|highway|pl|place|pkwy|parkway|cir|circle|ter|terrace)\b/i.test(text) || /\bMD\.?\s*2\d{4}\b|\bmaryland\s+2\d{4}\b/i.test(text),
    hoursText: /\b(hours|open (daily|7 days|mon|monday)|mon(day)?\s*(-|–|to|thru|through)\s*(fri|sat|sun)|\d{1,2}(:\d\d)?\s*(am|a\.m\.)\s*(-|–|to)\s*\d{1,2}(:\d\d)?\s*(pm|p\.m\.))/i.test(text),
    testimonialText: /testimonial|what (our )?(clients|customers|patients) (are )?say|customer reviews|google reviews|★★★★|5[- ]star|read (our )?reviews/i.test(text),
    servicesText: /\b(services|our work|what we do|menu|treatments|pricing|prices|price list|specials|packages|portfolio|gallery)\b/i.test(text),
    bookingText: /book (now|online|an? appointment|your)|schedule (now|online|an? (appointment|service|consultation|estimate|visit))|reserv(e a table|ation)|order (online|now|pickup|delivery)|request an? appointment|make an appointment/i.test(text),
    quoteText: /free (estimate|quote|consultation)|request an? (quote|estimate)|get an? (free )?(quote|estimate)/i.test(text),
    menuText: /\b(menu|appetizers|entrees|entrées|lunch specials|dinner)\b/i.test(lower),
    mdMention: /maryland|\bmd\b/i.test(document.title + " " + meta("description") + " " + headings.slice(0, 3).map(h => h.t).join(" ")),
    copyrightYear: years.length ? Math.max(...years) : null,
    oldTags: q("font,center,marquee,blink,frameset,frame").length, flash: q('embed[type*="flash"],object[data$=".swf"],embed[src$=".swf"]').length,
    layoutTables: q("table").filter(t => t.querySelectorAll("img,table,p,div").length > 8 && t.getBoundingClientRect().width > innerWidth * 0.6).length,
    jquery: (window.jQuery && window.jQuery.fn && window.jQuery.fn.jquery) || "",
    platform, visual, fontFamilies: [...fontFamilies].slice(0, 12), smallTextShare: sizes.length ? sizes.filter(s => s < 12).length / sizes.length : 0,
    wordCount: text.split(/\s+/).filter(Boolean).length, pageHeight: document.documentElement.scrollHeight,
    cookieOrPopup: q('[class*="modal"],[class*="popup"],[id*="popup"],[class*="overlay"]').filter(vis).filter(e => e.getBoundingClientRect().width > innerWidth * 0.5).length,
    perf: {
      ttfb: nav ? Math.round(nav.responseStart) : null, dcl: nav ? Math.round(nav.domContentLoadedEventEnd) : null, load: nav ? Math.round(nav.loadEventEnd) : null,
      requests: res.length + 1, transfer: Math.round(((nav?.transferSize || 0) + res.reduce((a, r) => a + (r.transferSize || 0), 0)) / 1024),
      lcp: Math.round(lcp), cls: +cls.toFixed(3),
      jsKB: Math.round(res.filter(r => r.initiatorType === "script").reduce((a, r) => a + (r.transferSize || 0), 0) / 1024),
      imgKB: Math.round(res.filter(r => r.initiatorType === "img").reduce((a, r) => a + (r.transferSize || 0), 0) / 1024),
    },
    bodyText: text.slice(0, 3000),
  };
};

const MOBILE_FACTS = () => {
  const q = s => Array.from(document.querySelectorAll(s));
  const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity > 0.05; };
  const iw = innerWidth;
  const sw = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
  const sizes = []; let n = 0;
  for (const el of q("p,li,a,span,td,label,h1,h2,h3,button")) {
    if (n++ > 500) break;
    if (!vis(el)) continue;
    const own = Array.from(el.childNodes).some(c => c.nodeType === 3 && c.textContent.trim().length > 2);
    if (own) sizes.push(parseFloat(getComputedStyle(el).fontSize));
  }
  const targets = q("a[href],button,input:not([type=hidden]),select,textarea,[role=button]").filter(vis).filter(el => !(el.tagName === "A" && el.closest("p,li") && getComputedStyle(el).display === "inline"));
  const small = targets.filter(el => { const r = el.getBoundingClientRect(); return r.width < 40 || r.height < 32; });
  const wide = q("body *").filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > iw + 8; });
  const wideSamples = wide.slice(0, 4).map(el => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/)[0] : ""} is ${Math.round(el.getBoundingClientRect().width)}px wide`);
  const menuish = q("button,a,div,span,label,i").filter(vis).some(el => /menu|hamburger|burger|nav-?toggle|navbar-toggler|menu-?toggle|mobile-?nav|offcanvas/i.test(`${typeof el.className === "string" ? el.className : el.className?.baseVal || ""} ${el.id} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("aria-controls") || ""}`));
  const visibleNav = q("nav a,header a").filter(vis).length;
  const ctaRe = /\b(call|contact|book|schedule|appointment|quote|estimate|order|reserve|get started|menu)\b/i;
  const ctaAbove = q("a,button").filter(vis).filter(el => el.getBoundingClientRect().top < innerHeight && ctaRe.test(el.innerText || el.getAttribute("aria-label") || "")).length;
  const telAbove = q('a[href^="tel:"]').filter(vis).filter(el => el.getBoundingClientRect().top < innerHeight).length;
  const imgsWide = q("img").filter(vis).filter(im => im.getBoundingClientRect().width > iw + 8).length;
  return {
    viewport: document.querySelector('meta[name="viewport"]')?.getAttribute("content") || "",
    innerWidth: iw, scrollWidth: sw, overflowX: sw > iw + 4,
    smallTextShare: sizes.length ? sizes.filter(s => s < 12).length / sizes.length : 0, medianFont: sizes.length ? sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)] : null,
    targets: targets.length, smallTargets: small.length, wideCount: wide.length, wideSamples, imgsWide,
    hamburger: menuish, visibleNav, ctaAbove, telAbove, pageHeight: document.documentElement.scrollHeight,
  };
};

const CONTACT_FACTS = () => {
  const q = s => Array.from(document.querySelectorAll(s));
  const text = document.body ? document.body.innerText : "";
  const forms = q("form").map(f => {
    const fields = Array.from(f.querySelectorAll("input:not([type=hidden]):not([type=submit]),textarea,select"));
    return { fields: fields.length, types: fields.map(i => i.type || i.tagName.toLowerCase()).slice(0, 12), submit: !!f.querySelector("button,input[type=submit]"), unlabeled: fields.filter(i => !(i.labels && i.labels.length) && !i.getAttribute("aria-label") && !i.getAttribute("placeholder")).length };
  });
  return {
    title: document.title, forms, mailto: q('a[href^="mailto:"]').map(a => a.href.slice(7).split("?")[0]).slice(0, 5),
    tel: q('a[href^="tel:"]').length, mapEmbed: q("iframe").some(f => /google\.com\/maps|maps\.google/i.test(f.src || "")),
    hoursText: /\b(hours|mon(day)?\s*(-|–|to|thru)\s*(fri|sat|sun)|\d{1,2}(:\d\d)?\s*(am)\s*(-|–|to)\s*\d{1,2}(:\d\d)?\s*(pm))/i.test(text),
    addressText: /\b\d{2,6}\s+[a-z0-9.'\s]{2,40}\b(st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|way|ct|court|pike|hwy|pl|pkwy)\b/i.test(text),
    emailText: (text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [])[0] || "",
  };
};

/* ---------- helpers ---------- */

async function gotoSafe(page, url) {
  try { return await page.goto(url, { waitUntil: "load", timeout: 25000 }); }
  catch (e) {
    if (/Timeout/i.test(String(e))) { try { return await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 }); } catch {} }
    throw e;
  }
}
async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
  // Scroll once so lazy images and sticky headers behave like a visitor sees them.
  await page.evaluate(async () => { const h = document.documentElement.scrollHeight; for (let y = 0; y < Math.min(h, 6000); y += 700) { scrollTo(0, y); await new Promise(r => setTimeout(r, 60)); } scrollTo(0, 0); }).catch(() => {});
  await page.waitForTimeout(700);
}
const CHALLENGE = /just a moment|attention required|checking your browser|access denied|verify you are human|ddos protection/i;

function pickContactPage(facts, base) {
  const host = hostOf(base);
  const cands = (facts.internalLinks || []).concat(facts.navLinks || []);
  const score = l => /contact/i.test(l.text + " " + l.href) ? 3 : /(book|appointment|schedule|location|visit|find us|reserv)/i.test(l.text + " " + l.href) ? 2 : 0;
  const best = cands.filter(l => hostOf(l.href) === host && !/\.(pdf|jpe?g|png|zip|docx?)$/i.test(l.href)).map(l => ({ ...l, s: score(l) })).filter(l => l.s > 0).sort((a, b) => b.s - a.s)[0];
  return best ? best.href : "";
}

export async function checkLinks(links, { max = 12, robotsRules = [] } = {}) {
  const seen = new Set(), out = [];
  for (const l of links) {
    if (out.length >= max) break;
    const href = String(l.href || "").split("#")[0];
    if (!/^https?:/.test(href) || seen.has(href) || /\.(pdf|jpe?g|png|gif|zip|docx?|mp4|mp3)$/i.test(href)) continue;
    seen.add(href);
    let path = "/"; try { path = new URL(href).pathname; } catch {}
    if (!robotsAllows(robotsRules, path)) continue;
    let status = 0, error = "";
    try {
      let r = await fetchWithTimeout(href, { method: "HEAD" }, 10000);
      if (r.status === 405 || r.status === 403 || r.status === 501) r = await fetchWithTimeout(href, { method: "GET" }, 12000);
      status = r.status;
    } catch (e) { error = errText(e); }
    out.push({ href, text: l.text || "", status, ok: status > 0 && status < 400, error });
    await sleep(300); // be gentle with small-business hosting
  }
  return out;
}

/* ---------- the visit ---------- */

export async function browseSite(url, { robotsRules = [], linkChecks = 12 } = {}) {
  const t0 = Date.now();
  const browser = await openBrowser();
  const result = { url, startedAt: t0, desktop: null, mobile: null, contact: null, links: [], shots: {}, consoleErrors: 0, failedRequests: 0, mainStatus: 0, finalUrl: "", blocked: false, error: "" };
  try {
    // Desktop
    const dctx = await browser.newContext({ viewport: { width: 1366, height: 850 }, userAgent: DESKTOP_UA, ignoreHTTPSErrors: true, javaScriptEnabled: true });
    const page = await dctx.newPage();
    let badResources = 0;
    page.on("console", m => { if (m.type() === "error") result.consoleErrors++; });
    page.on("requestfailed", () => { result.failedRequests++; });
    page.on("response", r => { if (r.status() >= 400 && r.request().resourceType() !== "document") badResources++; });
    const resp = await gotoSafe(page, url);
    result.mainStatus = resp ? resp.status() : 0;
    result.finalUrl = page.url();
    await settle(page);
    const title = await page.title().catch(() => "");
    if (CHALLENGE.test(title) || result.mainStatus === 403 || result.mainStatus === 429) {
      result.blocked = true; result.error = `The site showed a bot check or refused the visit (${title || "HTTP " + result.mainStatus})`;
      await dctx.close(); return result;
    }
    result.desktop = await page.evaluate(DESKTOP_FACTS);
    result.desktop.badResources = badResources;
    const fullH = Math.min(result.desktop.pageHeight || 850, 2000);
    result.shots.d = (await page.screenshot({ type: "jpeg", quality: 58, fullPage: true, clip: { x: 0, y: 0, width: 1366, height: Math.max(850, fullH) } })).toString("base64");

    // One extra page: contact / booking, if robots.txt allows it.
    const contactUrl = pickContactPage(result.desktop, result.finalUrl);
    if (contactUrl && contactUrl.split("#")[0] !== result.finalUrl.split("#")[0] && Date.now() - t0 < 45000) {
      let path = "/"; try { path = new URL(contactUrl).pathname; } catch {}
      if (robotsAllows(robotsRules, path)) {
        try {
          await sleep(800);
          const r2 = await gotoSafe(page, contactUrl);
          await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
          result.contact = { url: contactUrl, status: r2 ? r2.status() : 0, ...(await page.evaluate(CONTACT_FACTS)) };
        } catch (e) { result.contact = { url: contactUrl, status: 0, error: errText(e) }; }
      }
    }
    await dctx.close();

    // Mobile
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, userAgent: MOBILE_UA, ignoreHTTPSErrors: true });
    const mp = await mctx.newPage();
    await gotoSafe(mp, result.finalUrl || url);
    await settle(mp);
    result.mobile = await mp.evaluate(MOBILE_FACTS);
    const mh = Math.min(result.mobile.pageHeight || 844, 1700);
    result.shots.m = (await mp.screenshot({ type: "jpeg", quality: 62, fullPage: true, clip: { x: 0, y: 0, width: 390, height: Math.max(844, mh) } })).toString("base64");
    await mctx.close();
  } catch (e) {
    result.error = errText(e);
  } finally {
    await browser.close().catch(() => {});
  }
  // Link checks happen outside the browser with plain requests (cheaper for the site).
  if (result.desktop && linkChecks > 0) {
    const nav = result.desktop.navLinks || [], internal = result.desktop.internalLinks || [];
    result.links = await checkLinks(nav.concat(internal), { max: linkChecks, robotsRules });
  }
  result.ms = Date.now() - t0;
  return result;
}
