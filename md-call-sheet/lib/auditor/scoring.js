// Scoring: every point taken off a category is tied to a measured fact (browser, Lighthouse,
// or the AI's screenshot review), and every issue says where its evidence came from.
// Categories that could not be measured are left out and the weights re-normalised, so a
// missing key never turns into an invented number.
import { clamp } from "./util.js";
import { profileFor } from "./discovery.js";

export const WEIGHTS = { visual: 20, ux: 20, mobile: 20, performance: 15, business: 15, seo: 10 };
export const CAT_LABEL = { visual: "Visual Design", ux: "User Experience", mobile: "Mobile Responsiveness", performance: "Performance", business: "Business Functionality", seo: "SEO" };

export function qualityLabel(s) {
  if (s == null) return "Not scored";
  return s >= 90 ? "Excellent" : s >= 80 ? "Good" : s >= 65 ? "Average" : s >= 45 ? "Poor" : "Very Poor";
}

// What a business of this kind is expected to have on its site.
function needs(profile, ai) {
  const base = {
    restaurant: { booking: true, menu: true, quote: false, hours: true, address: true },
    appointment: { booking: true, menu: false, quote: false, hours: true, address: true },
    trade: { booking: false, menu: false, quote: true, hours: false, address: false },
    professional: { booking: false, menu: false, quote: false, hours: false, address: true },
    retail: { booking: false, menu: false, quote: false, hours: true, address: true },
    general: { booking: false, menu: false, quote: false, hours: false, address: false },
  }[profile] || {};
  // The AI looked at the actual business; let it switch off features that don't apply.
  if (ai?.relevance) {
    if (ai.relevance.booking === false) base.booking = false;
    if (ai.relevance.menu === false) base.menu = false;
    if (ai.relevance.quoteForm === false) base.quote = false;
    if (ai.relevance.hours === false) base.hours = false;
  }
  return base;
}

const REC = {
  "no-viewport": ["Make the site mobile-friendly", "Rebuild the layout responsively (with a proper viewport tag) so it fits phones without pinching and zooming.", "high"],
  "overflow": ["Fix sideways scrolling on phones", "Constrain wide elements so nothing extends past the screen edge on a phone.", "high"],
  "small-text-mobile": ["Use readable text sizes on mobile", "Set body text to at least 16px on phones.", "medium"],
  "tap-targets": ["Enlarge buttons and links for touch", "Give tappable items at least 44×44px and spacing so customers don't mis-tap.", "medium"],
  "no-cta": ["Add clear calls to action", "Put a prominent 'Call now', 'Book' or 'Get a quote' button at the top of every page.", "high"],
  "no-tel": ["Make the phone number tap-to-call", "Wrap the phone number in a tel: link, especially on mobile.", "medium"],
  "no-nav": ["Add a clear navigation menu", "A simple menu (Home, Services, About, Contact) helps visitors find information fast.", "medium"],
  "broken-links": ["Fix broken links", "Repair or remove links that lead to error pages.", "medium"],
  "no-contact": ["Add an easy way to get in touch", "A short contact form plus visible phone and email on every page.", "high"],
  "no-booking": ["Add online booking / ordering", "Let customers book or order online (e.g. Square, Vagaro, Toast, OpenTable) instead of calling.", "high"],
  "no-quote": ["Add a quote request form", "A short 'Request a free estimate' form captures leads after hours.", "high"],
  "no-hours": ["Show business hours", "List opening hours clearly, ideally in the footer and on the contact page.", "medium"],
  "no-address": ["Show the address and a map", "Display the street address with an embedded map for local customers.", "medium"],
  "no-services": ["List services (or the menu) clearly", "A dedicated services/menu page with prices where possible.", "medium"],
  "no-testimonials": ["Show reviews and testimonials", "Feature real customer reviews to build trust.", "low"],
  "no-title": ["Write a descriptive page title", "Include the business name, main service and town, e.g. 'Plumber in Rockville, MD | Name'.", "medium"],
  "no-meta": ["Add a meta description", "A 140–160 character summary that appears in Google results.", "medium"],
  "no-h1": ["Use one clear main heading", "Each page should have one H1 that says what the business does and where.", "low"],
  "alt": ["Describe images with alt text", "Add alt text to images for accessibility and image search.", "low"],
  "no-schema": ["Add LocalBusiness structured data", "Schema.org markup helps Google show hours, address and reviews.", "medium"],
  "no-local": ["Mention your service area", "Name the towns/county served in titles and headings for local search.", "medium"],
  "no-https": ["Switch to HTTPS", "Browsers mark plain-HTTP sites as 'Not secure'; a free certificate fixes it.", "high"],
  "slow": ["Speed up the site", "Compress images, defer scripts and use caching so pages load in under 3 seconds.", "high"],
  "heavy-images": ["Optimise images", "Resize and convert large images to WebP/AVIF.", "medium"],
  "outdated": ["Modernise the design", "A refreshed, consistent design signals an active, trustworthy business.", "high"],
  "lowres": ["Replace low-resolution images", "Use sharp, properly sized photos of real work, staff and premises.", "medium"],
  "noindex": ["Allow search engines to index the site", "Remove the 'noindex' robots tag so the site can appear in Google.", "high"],
};

export function scoreAudit({ biz, verify, browse, psi, vision }) {
  const D = browse?.desktop || {}, M = browse?.mobile || {}, C = browse?.contact || {};
  const profile = profileFor(biz.category);
  const need = needs(profile, vision?.ok ? vision : null);
  const cats = {}, issues = [];
  const cat = k => (cats[k] ||= { score: 100, measured: true, evidence: [], source: "browser" });
  const hit = (k, pts, id, severity, title, detail, evidence, source = "browser") => {
    cat(k).score -= pts;
    cat(k).evidence.push({ delta: -pts, text: `${title} — ${evidence}` });
    issues.push({ id, category: k, severity, title, detail, evidence, source });
  };
  const ok = (k, text) => cat(k).evidence.push({ delta: 0, text });

  /* ---------- User experience ---------- */
  const nav = (D.navLinks || []).length;
  if (nav < 2) hit("ux", 15, "no-nav", "medium", "No clear navigation menu", "Visitors have no obvious way to move between pages, so they leave instead of exploring.", `${nav} visible menu links found in the header/nav`);
  else ok("ux", `${nav} navigation links in the header`);
  const ctas = (D.ctas || []).length;
  if (!ctas) hit("ux", 25, "no-cta", "high", "No calls to action", "There is no button or link asking visitors to call, book, order or request a quote.", "No CTA text (call, book, contact, quote, order…) found on the page");
  else if (!D.ctaAbove) hit("ux", 12, "no-cta", "medium", "Call to action is hidden below the fold", "Visitors must scroll before seeing how to contact or book.", `${ctas} CTA(s) found, none visible in the first screen`);
  else ok("ux", `${D.ctaAbove} call-to-action(s) visible without scrolling`);
  if (D.phoneText && !D.telLinks) hit("ux", 8, "no-tel", "medium", "Phone number isn't tap-to-call", "On a phone, customers have to copy the number by hand.", "Phone number appears in text but no tel: link exists");
  const broken = (browse?.links || []).filter(l => !l.ok);
  if (broken.length) hit("ux", Math.min(20, broken.length * 5), "broken-links", broken.length > 2 ? "high" : "medium", `${broken.length} broken link${broken.length > 1 ? "s" : ""}`, "Links that lead to error pages make the business look neglected.", broken.slice(0, 4).map(l => `${l.text || l.href} → ${l.status || l.error || "no response"}`).join("; "));
  else if ((browse?.links || []).length) ok("ux", `${browse.links.length} internal links checked, all working`);
  const imgs = D.imgStats || {};
  if (imgs.total >= 4 && imgs.missingAlt / imgs.total > 0.5) hit("ux", 6, "alt", "low", "Most images lack text alternatives", "Screen-reader users can't tell what the images show.", `${imgs.missingAlt} of ${imgs.total} images have no alt attribute`);
  if (!D.lang) hit("ux", 3, "lang", "low", "Page language not declared", "Assistive technology may read the page with the wrong pronunciation.", "<html> has no lang attribute");
  if (D.cookieOrPopup) hit("ux", 5, "popup", "low", "Large popup covers the page", "Overlays that block content on arrival frustrate visitors.", `${D.cookieOrPopup} large overlay(s) visible on load`);
  if (browse?.consoleErrors > 5) hit("ux", 4, "js-errors", "low", "Page throws script errors", "Broken scripts can stop menus, sliders or forms from working.", `${browse.consoleErrors} console errors during load`);
  if (psi?.ok && psi.scores.accessibility != null) {
    const before = cat("ux").score; cat("ux").score = Math.round(before * 0.75 + psi.scores.accessibility * 0.25);
    cat("ux").evidence.push({ delta: cat("ux").score - before, text: `Lighthouse accessibility score ${psi.scores.accessibility}/100 (25% weight)` }); cat("ux").source = "browser + Lighthouse";
  }

  /* ---------- Mobile ---------- */
  if (!M || !Object.keys(M).length) { cats.mobile = { score: null, measured: false, evidence: [{ delta: 0, text: "Mobile visit did not complete" }], source: "browser" }; }
  else {
    if (!M.viewport) hit("mobile", 35, "no-viewport", "high", "Not built for phones", "Without a mobile viewport the page renders as a shrunken desktop site that needs pinch-zooming.", "No <meta name=viewport> tag");
    else ok("mobile", "Mobile viewport tag present");
    if (M.overflowX) hit("mobile", 20, "overflow", "high", "Page scrolls sideways on phones", "Content wider than the screen makes the site feel broken on mobile.", `Page is ${M.scrollWidth}px wide on a ${M.innerWidth}px screen${M.wideSamples?.length ? " (" + M.wideSamples.slice(0, 2).join("; ") + ")" : ""}`);
    if (M.smallTextShare > 0.25) hit("mobile", 15, "small-text-mobile", "medium", "Text too small on phones", "Customers have to zoom in to read.", `${Math.round(M.smallTextShare * 100)}% of text is under 12px on a phone (median ${M.medianFont}px)`);
    if (M.targets >= 6 && M.smallTargets / M.targets > 0.35) hit("mobile", 12, "tap-targets", "medium", "Buttons and links are hard to tap", "Small, cramped tap targets cause mis-taps.", `${M.smallTargets} of ${M.targets} tappable items are smaller than 40×32px`);
    if (M.imgsWide) hit("mobile", 6, "overflow", "low", "Images overflow the screen", "Images wider than the phone screen get cut off.", `${M.imgsWide} image(s) wider than 390px`);
    if (!M.hamburger && M.visibleNav > 6) hit("mobile", 8, "mobile-nav", "medium", "Menu isn't adapted for mobile", "The full desktop menu is squeezed onto the phone screen.", `${M.visibleNav} header links shown at phone width with no menu button`);
    if (!M.ctaAbove && !M.telAbove) hit("mobile", 8, "no-cta", "medium", "No call or book button on the first phone screen", "Mobile visitors most often want to call or book right away.", "No CTA or tel: link visible in the first 844px on a 390px-wide phone");
  }

  /* ---------- Performance ---------- */
  if (psi?.ok && psi.scores.performance != null) {
    const p = cats.performance = { score: psi.scores.performance, measured: true, evidence: [{ delta: 0, text: `Lighthouse mobile performance ${psi.scores.performance}/100` }], source: "Lighthouse (PageSpeed Insights)" };
    const m = psi.metrics;
    if (m.lcp) p.evidence.push({ delta: 0, text: `Largest Contentful Paint ${(m.lcp / 1000).toFixed(1)}s (good ≤ 2.5s)` });
    if (m.tbt != null) p.evidence.push({ delta: 0, text: `Total Blocking Time ${Math.round(m.tbt)}ms (good ≤ 200ms)` });
    if (m.cls != null) p.evidence.push({ delta: 0, text: `Cumulative Layout Shift ${m.cls.toFixed(2)} (good ≤ 0.1)` });
    if (psi.scores.performance < 50) issues.push({ id: "slow", category: "performance", severity: "high", title: "Slow to load on phones", detail: "Slow pages lose visitors before they see anything; Google also ranks slow sites lower.", evidence: `Lighthouse mobile performance ${psi.scores.performance}/100, LCP ${m.lcp ? (m.lcp / 1000).toFixed(1) + "s" : "n/a"}`, source: "Lighthouse" });
    else if (psi.scores.performance < 75) issues.push({ id: "slow", category: "performance", severity: "medium", title: "Loads slower than it should", detail: "Speed improvements would make the site feel more responsive.", evidence: `Lighthouse mobile performance ${psi.scores.performance}/100`, source: "Lighthouse" });
    for (const o of psi.opportunities.slice(0, 3)) p.evidence.push({ delta: 0, text: `Opportunity: ${o.title}${o.display ? " (" + o.display + ")" : ""}` });
  } else if (D.perf) {
    const pf = D.perf, p = cat("performance"); p.source = "single browser visit (Lighthouse unavailable)";
    const load = pf.load || pf.dcl;
    if (load > 8000) hit("performance", 40, "slow", "high", "Very slow page load", "Visitors on phones often give up after 3 seconds.", `Page finished loading in ${(load / 1000).toFixed(1)}s`);
    else if (load > 5000) hit("performance", 25, "slow", "medium", "Slow page load", "Pages should load in under 3 seconds.", `Page finished loading in ${(load / 1000).toFixed(1)}s`);
    else if (load > 3000) hit("performance", 10, "slow", "low", "Page load could be faster", "A faster site keeps more visitors.", `Page finished loading in ${(load / 1000).toFixed(1)}s`);
    else if (load) ok("performance", `Loaded in ${(load / 1000).toFixed(1)}s`);
    if (pf.lcp > 4000) hit("performance", 15, "slow", "medium", "Main content appears late", "The biggest element on screen takes too long to show.", `Largest Contentful Paint ${(pf.lcp / 1000).toFixed(1)}s`);
    if (pf.transfer > 5000) hit("performance", 20, "heavy-images", "medium", "Very heavy page", "Large downloads are slow on mobile data.", `${(pf.transfer / 1024).toFixed(1)} MB transferred`);
    else if (pf.transfer > 3000) hit("performance", 10, "heavy-images", "low", "Heavy page", "The page downloads more data than it needs.", `${(pf.transfer / 1024).toFixed(1)} MB transferred`);
    if (pf.requests > 150) hit("performance", 8, "slow", "low", "Too many requests", "Each file adds loading time.", `${pf.requests} network requests`);
    if (pf.cls > 0.25) hit("performance", 8, "cls", "low", "Layout jumps while loading", "Content moving around causes mis-clicks.", `Cumulative Layout Shift ${pf.cls}`);
  }
  if (imgs.oversized >= 2) hit("performance", 6, "heavy-images", "low", "Oversized images", "Images are much larger than displayed, wasting bandwidth.", (imgs.samples || []).slice(0, 2).join("; ") || `${imgs.oversized} oversized images`);

  /* ---------- Business functionality ---------- */
  const anyPhone = D.phoneText || D.telLinks || C.tel;
  const anyEmailOrForm = (D.mailto || []).length || (C.mailto || []).length || C.emailText || (D.forms || []).some(f => f.kind === "contact") || (C.forms || []).some(f => f.fields >= 2);
  if (!anyPhone) hit("business", 20, "no-contact", "high", "No phone number on the site", "Local customers often want to call before they visit or hire.", "No phone number found on the home or contact page");
  else ok("business", "Phone number shown");
  if (!anyEmailOrForm) hit("business", 15, "no-contact", "high", "No email or contact form", "Customers who don't want to call have no way to reach the business.", "No mailto link, email address or multi-field form on the home or contact page");
  else ok("business", "Email address or contact form available");
  if (need.address && !(D.addressText || D.mapEmbed || C.addressText || C.mapEmbed || D.ldTypes?.length)) hit("business", 10, "no-address", "medium", "No address or map", "Customers can't easily find the location.", "No street address, ZIP code or map embed found");
  if (need.hours && !(D.hoursText || C.hoursText)) hit("business", 8, "no-hours", "medium", "Business hours not listed", "'Are they open?' is one of the first questions customers have.", "No opening hours found on the home or contact page");
  if (!D.servicesText) hit("business", 10, "no-services", "medium", profile === "restaurant" ? "No menu found" : "Services aren't listed", "Visitors can't tell what is offered or what it costs.", "No services, menu, pricing or portfolio section detected");
  if (need.booking && !(D.bookingText || D.bookingWidget)) hit("business", 15, "no-booking", "high", profile === "restaurant" ? "No online ordering or reservations" : "No online booking", "Competitors let customers book or order online at any hour.", "No booking/ordering link, button or widget (Square, Vagaro, Toast, OpenTable…) found");
  else if (need.booking) ok("business", `Online booking/ordering available${D.bookingWidget ? " via " + D.bookingWidget : ""}`);
  if (need.quote && !D.quoteText && !(D.forms || []).some(f => f.kind === "contact")) hit("business", 10, "no-quote", "medium", "No way to request a quote online", "Homeowners compare several contractors online; a quote form captures them.", "No quote/estimate request form or button found");
  if (!D.testimonialText) hit("business", 7, "no-testimonials", "low", "No reviews or testimonials", "Social proof is a major reason customers choose one local business over another.", "No testimonials or review section detected");
  if (vision?.ok) cat("business").source = "browser + AI relevance check";

  /* ---------- SEO ---------- */
  const title = (D.title || "").trim();
  if (!title) hit("seo", 20, "no-title", "high", "Missing page title", "Google shows the title as the headline in search results.", "<title> is empty");
  else if (title.length < 15 || /^(home|homepage|welcome|untitled)\b/i.test(title)) hit("seo", 8, "no-title", "medium", "Page title is too generic", "A vague title wastes the most important search signal.", `Title is "${title}"`);
  else if (title.length > 70) hit("seo", 3, "no-title", "low", "Page title is too long", "Google cuts titles off around 60 characters.", `Title is ${title.length} characters`);
  else ok("seo", `Title: "${title.slice(0, 70)}"`);
  if (!D.metaDescription) hit("seo", 15, "no-meta", "medium", "No meta description", "Google writes its own snippet, often poorly.", "No <meta name=description>");
  if (!(D.h1 || []).length) hit("seo", 12, "no-h1", "medium", "No main heading (H1)", "Search engines use the H1 to understand the page topic.", "No visible <h1>");
  else if (D.h1.length > 2) hit("seo", 4, "no-h1", "low", "Several main headings", "Multiple H1s dilute the page's topic.", `${D.h1.length} H1 headings`);
  if (imgs.total >= 3 && imgs.missingAlt / imgs.total > 0.3) hit("seo", 8, "alt", "low", "Images missing alt text", "Alt text helps images rank and helps accessibility.", `${imgs.missingAlt} of ${imgs.total} images`);
  if (!(D.ldTypes || []).some(t => /LocalBusiness|Organization|Restaurant|Store|Dentist|Plumber|Electrician|Salon|Shop|Service|Contractor|Physician|Attorney|Legal/i.test(t))) hit("seo", 10, "no-schema", "medium", "No local-business structured data", "Structured data helps Google show address, hours and ratings.", (D.ldTypes || []).length ? `Only ${D.ldTypes.join(", ")} found` : "No JSON-LD structured data");
  if (!D.mdMention && !(biz.city && (title + " " + (D.metaDescription || "")).toLowerCase().includes(String(biz.city).toLowerCase()))) hit("seo", 10, "no-local", "medium", "No local keywords in title or headings", "Local customers search for '<service> near <town>'.", "Title, description and top headings don't mention a Maryland town or MD");
  if (verify && !verify.https) hit("seo", 10, "no-https", "high", "Site isn't secure (no HTTPS)", "Browsers label it 'Not secure', which scares visitors off.", `Final address ${verify.finalUrl || biz.website} uses http://`);
  if (/noindex/i.test(D.robotsMeta || "")) hit("seo", 20, "noindex", "high", "Site is hidden from Google", "A robots 'noindex' tag tells search engines not to list the page.", `meta robots = "${D.robotsMeta}"`);
  if (psi?.ok && psi.scores.seo != null) {
    const before = cat("seo").score; cat("seo").score = Math.round(Math.max(0, before) * 0.6 + psi.scores.seo * 0.4);
    cat("seo").evidence.push({ delta: cat("seo").score - before, text: `Lighthouse SEO score ${psi.scores.seo}/100 (40% weight)` }); cat("seo").source = "browser + Lighthouse";
  }

  /* ---------- Visual design ---------- */
  const signals = [];
  const yr = new Date().getFullYear();
  if (D.copyrightYear && D.copyrightYear < yr - 3) signals.push(`Copyright year ${D.copyrightYear}`);
  if (D.oldTags) signals.push(`${D.oldTags} obsolete HTML tags (font/center/marquee/frames)`);
  if (D.flash) signals.push("Flash content");
  if (D.layoutTables) signals.push(`${D.layoutTables} table-based layout block(s)`);
  if (D.jquery && /^1\./.test(D.jquery)) signals.push(`jQuery ${D.jquery} (2016 or older)`);
  if ((D.fontFamilies || []).length > 5) signals.push(`${D.fontFamilies.length} different font families`);
  if (imgs.lowRes >= 2) signals.push(`${imgs.lowRes} images stretched beyond their resolution`);
  // Built-in, rule-based visual score from the rendered page's real styles (no API key needed).
  const V = D.visual || {};
  if (D.title !== undefined) {
    const vc = cat("visual"); vc.source = "rule-based, measured from the rendered page";
    if (V.lowContrastShare > 0.15) hit("visual", Math.round(Math.min(18, V.lowContrastShare * 40)), "contrast", V.lowContrastShare > 0.35 ? "high" : "medium", "Hard-to-read text colors", "Text that barely stands out from its background tires readers and looks unpolished.", `${Math.round(V.lowContrastShare * 100)}% of ${V.contrastChecked} text elements fail WCAG contrast (4.5:1)`);
    else if (V.contrastChecked) ok("visual", `Text contrast passes on ${100 - Math.round(V.lowContrastShare * 100)}% of text`);
    if (V.textColors > 9) hit("visual", 8, "outdated", "medium", "Inconsistent color scheme", "Many unrelated colors make the design feel unplanned and weaken the brand.", `${V.textColors} distinct text colors and ${V.bgColors} background colors`);
    const fams = (D.fontFamilies || []).filter(f => !/icon|awesome|glyph|dashicons|material/.test(f));
    if (fams.length > 4) hit("visual", 8, "outdated", "medium", "Too many fonts", "Mixing many typefaces looks cluttered; 1–2 fonts read as professional.", `${fams.length} font families: ${fams.slice(0, 6).join(", ")}`);
    else if (fams.length) ok("visual", `${fams.length} font famil${fams.length > 1 ? "ies" : "y"}: ${fams.slice(0, 3).join(", ")}`);
    if ((V.datedFonts || []).length) hit("visual", 10, "outdated", "medium", "Dated or default typeface", "Default or novelty fonts make a site look unfinished or old.", `Uses ${V.datedFonts.slice(0, 2).join("; ")}`);
    if (V.h1Size && V.bodyFont && V.h1Size / V.bodyFont < 1.4) hit("visual", 7, "hierarchy", "low", "Weak visual hierarchy", "Headings barely stand out from body text, so nothing guides the eye.", `Main heading ${Math.round(V.h1Size)}px vs body ${Math.round(V.bodyFont)}px`);
    if (!(D.h1 || []).length && !V.h1Size) hit("visual", 4, "hierarchy", "low", "No headline in the first screen", "Visitors can't tell at a glance what the business does.", "No visible H1");
    if (V.foldImages === 0) hit("visual", 8, "lowres", "medium", "No imagery in the first screen", "A text-only first screen feels bare; photos of real work build trust.", "No photo, video or large background image visible without scrolling (1366×850)");
    if (V.contentWidth && V.contentWidth < 820) hit("visual", 12, "outdated", "medium", "Narrow fixed-width layout", "A small column with empty margins on a wide screen is a classic early-2000s design.", `Content spans only ${V.contentWidth}px of a 1366px-wide window`);
    if (V.longLineShare > 0.5) hit("visual", 4, "hierarchy", "low", "Lines of text are too long", "Very wide paragraphs are tiring to read.", `${Math.round(V.longLineShare * 100)}% of paragraphs exceed ~110 characters per line`);
    if (imgs.lowRes >= 2) hit("visual", 10, "lowres", "medium", "Blurry, stretched images", "Images shown larger than their resolution look pixelated.", `${imgs.lowRes} images displayed wider than their actual pixels`);
    if (imgs.broken) hit("visual", 8, "lowres", "medium", "Broken images", "Missing images leave empty boxes on the page.", `${imgs.broken} image(s) failed to load`);
    if (D.copyrightYear && D.copyrightYear < yr - 3) hit("visual", 10, "outdated", "medium", "Site looks unmaintained", "An old copyright year tells visitors nobody has updated the site in years.", `Footer copyright ${D.copyrightYear}`);
    if (D.oldTags || D.flash || D.layoutTables) hit("visual", 15, "outdated", "high", "Built with obsolete web technology", "Old building blocks are a strong sign of a site from the 2000s.", [D.oldTags ? `${D.oldTags} obsolete tags (font/center/marquee/frames)` : "", D.flash ? "Flash content" : "", D.layoutTables ? `${D.layoutTables} table-based layout block(s)` : ""].filter(Boolean).join("; "));
    if (D.jquery && /^1\./.test(D.jquery)) hit("visual", 4, "outdated", "low", "Very old site code", "Outdated scripts suggest the site hasn't been rebuilt in years.", `jQuery ${D.jquery} (2016 or older)`);
    if (M && M.viewport === "") hit("visual", 6, "no-viewport", "medium", "Design predates phones", "A layout with no mobile version usually comes from an older template.", "No mobile viewport tag");
  }
  if (vision?.ok) {
    // Optional extra: if an Anthropic key is ever added, blend the AI's screenshot review in.
    const vc = cat("visual"); const before = clamp(vc.score);
    vc.score = Math.round(before * 0.5 + vision.visualScore * 0.5); vc.source += ` + AI screenshot review (${vision.model})`;
    vc.evidence.push({ delta: vc.score - before, text: `AI screenshot review ${vision.visualScore}/100 (50% weight)` });
    for (const i of vision.issues || []) issues.push({ id: "ai-" + i.category, category: i.category, severity: i.severity, title: i.title, detail: i.detail, evidence: i.evidence, source: "AI screenshot review" });
  }
  void signals;

  /* ---------- totals ---------- */
  for (const k of Object.keys(WEIGHTS)) if (!cats[k]) cats[k] = { score: 100, measured: true, evidence: [{ delta: 0, text: "No problems found" }], source: "browser" };
  for (const v of Object.values(cats)) if (v.score != null) v.score = clamp(v.score);
  let wsum = 0, tot = 0;
  for (const [k, w] of Object.entries(WEIGHTS)) if (cats[k].measured && cats[k].score != null) { wsum += w; tot += w * cats[k].score; }
  const quality = wsum ? clamp(tot / wsum) : null;
  const partial = wsum < 100;

  // De-duplicate issues by title, keep the most severe; order high → low.
  const sev = { high: 0, medium: 1, low: 2 };
  const seen = new Map();
  for (const i of issues) { const k = i.title.toLowerCase(); if (!seen.has(k) || sev[i.severity] < sev[seen.get(k).severity]) seen.set(k, i); }
  const finalIssues = [...seen.values()].sort((a, b) => sev[a.severity] - sev[b.severity] || (WEIGHTS[b.category] || 0) - (WEIGHTS[a.category] || 0));

  const recs = [], recSeen = new Set();
  for (const i of finalIssues) {
    const r = REC[i.id]; if (!r || recSeen.has(i.id)) continue; recSeen.add(i.id);
    recs.push({ title: r[0], detail: r[1], impact: r[2], fixes: i.title, source: "rules" });
  }
  if (vision?.ok) for (const r of vision.recommendations || []) if (!recs.some(x => x.title.toLowerCase() === r.title.toLowerCase())) recs.push({ ...r, source: "AI" });
  const iOrder = { high: 0, medium: 1, low: 2 };
  recs.sort((a, b) => iOrder[a.impact] - iOrder[b.impact]);

  return { quality, label: qualityLabel(quality), partial, weightsUsed: wsum, categories: cats, issues: finalIssues, recommendations: recs.slice(0, 12), profile, need };
}

/* ---------- opportunity ---------- */

const HIGH_VALUE = /dent|law|attorney|legal|roof|hvac|plumb|electric|contract|remodel|construct|landscap|medical|clinic|doctor|chiropract|real estate|auto|insur|account|tax|pool|fence|paving|solar|vet/i;
const MID_VALUE = /salon|barber|spa|nail|beauty|fitness|gym|restaurant|cafe|bakery|pet|groom|photo|florist|cater|clean|tutor|wedding|event/i;

export function opportunityScore({ biz, scored, status, verify, browse }) {
  const parts = [];
  const add = (label, points, max, note) => parts.push({ label, points: Math.round(points), max, note });
  const q = scored?.quality;
  if (status === "no-website") add("Website problems", 40, 45, "No website at all — the biggest possible gap");
  else if (status === "inaccessible") add("Website problems", 34, 45, "Listed website doesn't load for visitors");
  else if (status === "parked") add("Website problems", 38, 45, "Listed domain is parked or unfinished");
  else if (q != null) add("Website problems", (100 - q) * 0.45, 45, `Website quality ${q}/100`);
  else add("Website problems", 0, 45, "Not measured");

  const gaps = (scored?.issues || []).filter(i => i.category === "business" && i.severity !== "low").length;
  if (status === "audited") add("Functionality gaps", Math.min(15, gaps * 4), 15, gaps ? `${gaps} missing feature(s) this kind of business needs` : "No important feature gaps");
  else add("Functionality gaps", 10, 15, "No working website to provide these features");

  if (biz.reviews != null || biz.rating != null) {
    const rv = biz.reviews || 0, rt = biz.rating || 0;
    const pts = Math.min(12, Math.log10(rv + 1) * 6) + (rt >= 4.5 ? 8 : rt >= 4 ? 5 : rt >= 3.5 ? 2 : 0);
    add("Reputation", pts, 20, `${rt ? rt.toFixed(1) + "★" : "no rating"}, ${rv} reviews (${biz.source})`);
  } else add("Reputation", 8, 20, "No review data from this source — counted as neutral (connect Google Places for ratings)");

  let act = 0; const actNotes = [];
  if (biz.phone) { act += 3; actNotes.push("public phone"); }
  if (biz.status === "OPERATIONAL") { act += 4; actNotes.push("Google lists it as operating"); }
  else if (!biz.status) { act += 2; actNotes.push("operating status unknown"); }
  const yr = browse?.desktop?.copyrightYear;
  if (yr && yr >= new Date().getFullYear() - 1) { act += 3; actNotes.push(`site footer dated ${yr}`); }
  if ((browse?.desktop?.social || biz.social || []).length) { act += 1; actNotes.push("social profiles"); }
  add("Business activity", Math.min(10, act), 10, actNotes.join(", ") || "no activity signals");

  const val = HIGH_VALUE.test(biz.category) ? 10 : MID_VALUE.test(biz.category) ? 7 : 5;
  add("Value of improvements", val, 10, val === 10 ? "High-ticket service where one new customer pays for a site" : val === 7 ? "Repeat-customer business that benefits from booking/ordering online" : "General local business");

  let score = parts.reduce((a, p) => a + p.points, 0);
  const caps = [];
  if (biz.chain) { score *= 0.4; caps.push("Looks like a chain or franchise — corporate controls the website (×0.4)"); }
  if (q != null && q >= 80) { score = Math.min(score, 30); caps.push("Website is already good — capped at 30"); }
  if (verify && verify.ownership === "unconfirmed" && status === "audited") caps.push("Couldn't confirm this site belongs to the business — verify before calling");
  return { score: clamp(score), parts, caps };
}

export function classify({ status, quality, match, verify }) {
  if (match && match.strength === "strong") return "Existing Lead – Website Audited";
  if (status === "no-website") return "No Website";
  if (status !== "audited" || (match && match.strength === "weak") || (verify && verify.ownership === "unconfirmed")) return "Needs Verification";
  if (quality == null) return "Needs Verification";
  if (quality < 45) return "New Lead – Very Poor Website";
  if (quality < 65) return "New Lead – Poor Website";
  return "Not a Lead – Website OK";
}
