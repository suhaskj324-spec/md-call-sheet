// Duplicate detection against everything already in the Call Sheet: the restaurant list
// (cs:tile:* and called restaurants in cs:done), the Business leads (data/leads.js) and the
// Website leads this tool created (cs:wleads). Read-only.
import { redis, K, TILES } from "../../api/_lib.js";
import businessLeads from "../../data/leads.js";
import { AK } from "./store.js";
import { nameTokens, nameKey, jaccard, phone10, domainOf, isDirectoryHost, safeJSON } from "./util.js";

const streetKey = a => {
  const m = String(a || "").toLowerCase().match(/(\d{1,6})\s+([a-z0-9]+)/);
  return m ? m[1] + " " + m[2] : "";
};

function entry(type, id, name, { phone, website, address, city }) {
  return { type, id, name, tokens: nameTokens(name), nk: nameKey(name), phone: phone10(phone),
    domain: website && !isDirectoryHost(website) ? domainOf(website) : "", street: streetKey(address), city: String(city || "").toLowerCase() };
}

export async function buildIndex() {
  const out = [];
  for (const l of businessLeads) out.push(entry("business", l.id, l.name, { phone: l.phone, website: l.website, address: l.address, city: l.city }));
  const [raws] = await redis(["MGET", ...TILES.map(T => K.tile(T.id))]);
  const seen = new Set();
  for (const raw of raws || []) {
    const t = safeJSON(raw); if (!t) continue;
    for (const it of t.items || []) if (!seen.has(it.i)) { seen.add(it.i); out.push(entry("restaurant", it.i, it.n, { phone: it.p, address: it.a, city: it.c })); }
  }
  const [doneFlat, wFlat] = await redis(["HGETALL", K.done], ["HGETALL", AK.wleads]);
  for (let i = 1; i < (doneFlat || []).length; i += 2) {
    const d = safeJSON(doneFlat[i]); if (d && !seen.has(d.i)) { seen.add(d.i); out.push(entry("restaurant", d.i, d.n, { phone: d.p, address: d.a, city: d.c })); }
  }
  for (let i = 1; i < (wFlat || []).length; i += 2) {
    const w = safeJSON(wFlat[i]); if (w) out.push(Object.assign(entry("wlead", w.id, w.name, w), { bizId: w.bizId }));
  }
  return out;
}

export function findMatch(index, biz) {
  const b = entry("x", "", biz.name, biz);
  let best = null;
  const consider = (e, strength, by) => {
    const rank = strength === "strong" ? 2 : 1;
    if (!best || rank > best.rank) best = { rank, strength, type: e.type, id: e.id, name: e.name, by, bizId: e.bizId };
  };
  for (const e of index) {
    if (e.type === "wlead" && e.bizId && e.bizId === biz.id) { consider(e, "strong", "same audited business"); continue; }
    if (b.phone && e.phone && b.phone === e.phone) { consider(e, "strong", "phone number"); continue; }
    if (b.domain && e.domain && b.domain === e.domain) { consider(e, "strong", "website domain"); continue; }
    if (!b.nk || !e.nk) continue;
    const sameName = b.nk === e.nk;
    const sim = sameName ? 1 : jaccard(b.tokens, e.tokens);
    if (sim < 0.6) continue;
    const sameStreet = b.street && e.street && b.street === e.street;
    const sameCity = b.city && e.city && b.city === e.city;
    if (sameName && (sameStreet || sameCity)) consider(e, "strong", sameStreet ? "name + street address" : "name + city");
    else if (sim >= 0.75 && sameStreet) consider(e, "strong", "similar name + street address");
    else if (sameName && (!b.city || !e.city)) consider(e, "weak", "same name, location not confirmed");
    else if (sim >= 0.8 && sameCity) consider(e, "weak", "similar name in the same city");
  }
  if (best) delete best.rank;
  return best;
}
