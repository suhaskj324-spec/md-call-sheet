// Website verification: is the listed site reachable, ours to look at (robots.txt), a real
// business site (not parked), and does it actually belong to this business?
import { fetchWithTimeout, errText, nameTokens, phone10, UA } from "./util.js";

// Minimal robots.txt reader: the group for our agent, else "*". Longest match wins, Allow beats ties.
export function parseRobots(text) {
  const groups = []; let cur = null, lastWasAgent = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === "user-agent") {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase()); lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (k === "allow" || k === "disallow")) cur.rules.push({ allow: k === "allow", path: v });
    }
  }
  const mine = groups.filter(g => g.agents.some(a => a !== "*" && "marylandwebsiteauditor".includes(a)));
  const pick = mine.length ? mine : groups.filter(g => g.agents.includes("*"));
  return pick.flatMap(g => g.rules);
}
export function robotsAllows(rules, path) {
  let best = null;
  for (const r of rules) {
    if (!r.path) continue; // "Disallow:" (empty) allows everything
    const pat = "^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$");
    if (new RegExp(pat).test(path)) {
      if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    }
  }
  return !best || best.allow;
}

export async function getRobots(origin) {
  try {
    const r = await fetchWithTimeout(origin + "/robots.txt", {}, 8000);
    if (!r.ok) return { rules: [], found: false, status: r.status };
    const ct = r.headers.get("content-type") || "";
    if (ct.includes("html")) return { rules: [], found: false, status: r.status };
    return { rules: parseRobots((await r.text()).slice(0, 100000)), found: true, status: r.status };
  } catch { return { rules: [], found: false, status: 0 }; }
}

const PARKED = /(this domain (name )?(is|may be) for sale|buy this domain|domain parking|parked (free|domain)|sedoparking|hugedomains|dan\.com|afternic|is parked|website coming soon|under construction|godaddy\.com\/domains|this site can.t be reached|account suspended|default web site page|it works!|welcome to nginx|index of \/)/i;

export async function verifyWebsite(biz) {
  const out = { url: biz.website, checkedAt: Date.now(), reachable: false, status: 0, finalUrl: "", https: false,
    robotsAllowed: true, robotsFound: false, parked: false, ownership: "unconfirmed", ownershipEvidence: "", error: "", server: "", generator: "" };
  if (!biz.website) { out.error = "No website listed"; return out; }
  let origin;
  try { origin = new URL(biz.website).origin; } catch { out.error = "Website address is not valid"; return out; }

  const robots = await getRobots(origin);
  out.robotsFound = robots.found; out.robotsRules = robots.rules.slice(0, 60);
  out.robotsAllowed = robotsAllows(robots.rules, "/");
  if (!out.robotsAllowed) { out.error = "robots.txt asks automated visitors not to load this site"; return out; }

  let res, html = "";
  try {
    res = await fetchWithTimeout(biz.website, { headers: { Accept: "text/html,*/*" } }, 20000);
    out.status = res.status; out.finalUrl = res.url;
    html = (await res.text()).slice(0, 600000);
  } catch (e) {
    // Many small-business sites still only answer on http, or only on https.
    const alt = biz.website.startsWith("https:") ? biz.website.replace(/^https:/, "http:") : biz.website.replace(/^http:/, "https:");
    try {
      res = await fetchWithTimeout(alt, { headers: { Accept: "text/html,*/*" } }, 20000);
      out.status = res.status; out.finalUrl = res.url; html = (await res.text()).slice(0, 600000);
    } catch (e2) { out.error = "Site did not respond: " + errText(e2); return out; }
  }
  out.https = out.finalUrl.startsWith("https:");
  out.server = res.headers.get("server") || "";
  out.generator = (html.match(/<meta[^>]+name=["']generator["'][^>]*content=["']([^"']+)/i) || [])[1] || "";
  if (res.status >= 400) {
    out.error = res.status === 403 || res.status === 429 ? `Site refused automated access (HTTP ${res.status})` : `Site returned HTTP ${res.status}`;
    return out;
  }
  out.reachable = true;
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (PARKED.test(text.slice(0, 5000)) && text.length < 6000) { out.parked = true; out.error = "Domain looks parked, for sale or unfinished"; }

  // Ownership: the business's name words or phone number should appear on the site.
  const low = (text + " " + html.slice(0, 20000)).toLowerCase();
  const toks = nameTokens(biz.name).filter(t => t.length > 2);
  const hits = toks.filter(t => low.includes(t));
  const ph = phone10(biz.phone);
  const digits = low.replace(/\D/g, "");
  if (ph && digits.includes(ph)) { out.ownership = "confirmed"; out.ownershipEvidence = "Business phone number appears on the site"; }
  else if (toks.length && hits.length / toks.length >= 0.6) { out.ownership = "confirmed"; out.ownershipEvidence = `Business name words found on the site (${hits.join(", ")})`; }
  else if (hits.length) { out.ownership = "partial"; out.ownershipEvidence = `Only some name words found (${hits.join(", ")})`; }
  else { out.ownership = "unconfirmed"; out.ownershipEvidence = "Neither the business name nor phone number appears on the home page"; }
  return out;
}

export { UA };
