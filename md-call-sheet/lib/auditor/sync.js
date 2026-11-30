// Call Sheet synchronisation.
//  - Business already in the Call Sheet (restaurant or business lead): attach an audit badge in
//    cs:audit:link. The original record (static file / OSM tile) is never rewritten, so nothing
//    about it, including its call history in cs:done / cs:leads:done, can be lost.
//  - Already a Website lead: merge the new audit into it, keeping notes, history and createdAt.
//  - New: create a Website lead in cs:wleads.
import { redis } from "../../api/_lib.js";
import { AK, hgetJSON, hsetJSON, getJSON, pushList, alert, getSettings } from "./store.js";
import { buildIndex, findMatch } from "./matching.js";
import { now } from "./util.js";

export function qualifies(sum, settings, { manual = false } = {}) {
  if (!sum) return { ok: false, why: "Not audited yet" };
  const c = sum.classification || "";
  if (c.startsWith("Not a Lead")) return { ok: manual && sum.forceSync, why: "Website is already in good shape" };
  if (sum.auditStatus === "pending" || sum.auditStatus === "running") return { ok: false, why: "Audit still running" };
  if (manual) return { ok: true };
  if (sum.match?.strength === "weak") return { ok: false, why: "Possible duplicate — needs a manual check" };
  if (c === "No Website" && !settings.syncNoWebsite) return { ok: false, why: "No-website businesses are not auto-synced (Settings)" };
  if ((sum.opp ?? 0) < settings.minOpp) return { ok: false, why: `Opportunity ${sum.opp} is below the minimum ${settings.minOpp}` };
  return { ok: true };
}

function leadFromSummary(sum, report, prev) {
  const t = now();
  const history = (prev?.history || []).concat([{ at: t, event: prev ? `Re-audited: website ${sum.quality ?? "n/a"}/100, opportunity ${sum.opp}` : `Added by Website Auditor: website ${sum.quality ?? "n/a"}/100, opportunity ${sum.opp}` }]).slice(-30);
  return {
    // keep anything a person wrote
    notes: prev?.notes || "",
    createdAt: prev?.createdAt || t,
    ...(prev || {}),
    id: prev?.id || "w-" + sum.id,
    bizId: sum.id,
    name: sum.name, category: sum.category, address: sum.address || prev?.address || "", city: sum.city || prev?.city || "",
    county: sum.county || prev?.county || "", phone: sum.phone || prev?.phone || "", email: sum.email || prev?.email || "",
    website: sum.website || "", classification: sum.classification, quality: sum.quality, qualityLabel: sum.qualityLabel,
    opp: sum.opp, auditStatus: sum.auditStatus, auditedAt: sum.auditedAt,
    problems: (report?.issues || []).slice(0, 5).map(i => i.title),
    recommendations: (report?.recommendations || []).slice(0, 5).map(r => r.title),
    hasShots: !!sum.hasShots, report: "/auditor#/report/" + encodeURIComponent(sum.id),
    rating: sum.rating ?? null, reviews: sum.reviews ?? null,
    source: `Website Auditor · ${sum.source}`, possibleDuplicate: sum.match?.strength === "weak" ? `${sum.match.name} (${sum.match.by})` : "",
    updatedAt: t, history,
  };
}

export async function syncOne(bizId, { manual = false, index = null } = {}) {
  const settings = await getSettings();
  const sum = await hgetJSON(AK.sum, bizId);
  const q = qualifies(sum, settings, { manual });
  if (!q.ok) {
    if (sum && manual) { sum.sync = { ...(sum.sync || {}), status: "skipped", at: now(), error: q.why }; await hsetJSON(AK.sum, bizId, sum); }
    return { ok: false, skipped: true, why: q.why };
  }
  const tries = (sum.sync?.tries || 0) + 1;
  try {
    const report = await getJSON(AK.rep(bizId));
    const idx = index || await buildIndex();
    const match = findMatch(idx, { ...sum, id: bizId });
    let target, action;
    if (match && match.strength === "strong" && (match.type === "business" || match.type === "restaurant")) {
      target = `${match.type}:${match.id}`;
      const prev = await hgetJSON(AK.link, target);
      await hsetJSON(AK.link, target, {
        bizId, name: sum.name, quality: sum.quality, qualityLabel: sum.qualityLabel, opp: sum.opp, classification: "Existing Lead – Website Audited",
        website: sum.website, auditedAt: sum.auditedAt, problems: (report?.issues || []).slice(0, 3).map(i => i.title),
        report: "/auditor#/report/" + encodeURIComponent(bizId), matchedBy: match.by, firstLinkedAt: prev?.firstLinkedAt || now(), updatedAt: now(),
      });
      sum.classification = "Existing Lead – Website Audited";
      action = prev ? "updated existing lead's audit" : "linked audit to existing lead";
    } else {
      const wid = match && match.type === "wlead" && match.strength === "strong" ? match.id : "w-" + bizId;
      const prev = await hgetJSON(AK.wleads, wid);
      const lead = leadFromSummary(sum, report, prev);
      lead.id = wid;
      await hsetJSON(AK.wleads, wid, lead);
      target = `wlead:${wid}`;
      action = prev ? "updated website lead" : "created website lead";
    }
    sum.match = match || null;
    sum.sync = { status: "synced", at: now(), target, action, tries: 0, error: "" };
    await hsetJSON(AK.sum, bizId, sum);
    await redis(["INCR", AK.csver], ["INCR", AK.ver]);
    await pushList(AK.synclog, { at: now(), id: bizId, name: sum.name, result: "synced", action, target }, 800);
    return { ok: true, action, target };
  } catch (e) {
    const err = String(e?.message || e).slice(0, 200);
    sum.sync = { status: "failed", at: now(), tries, error: err };
    await hsetJSON(AK.sum, bizId, sum);
    await pushList(AK.synclog, { at: now(), id: bizId, name: sum.name, result: "failed", error: err }, 800);
    await alert("sync-failed", `Sync failed for ${sum.name}: ${err}`, "#/sync");
    return { ok: false, error: err };
  }
}

export async function syncMany(ids, { manual = true } = {}) {
  const index = await buildIndex();
  const out = { synced: 0, skipped: 0, failed: 0, results: [] };
  for (const id of ids) {
    const r = await syncOne(id, { manual, index });
    if (r.ok) out.synced++; else if (r.skipped) out.skipped++; else out.failed++;
    out.results.push({ id, ...r });
  }
  return out;
}
