// Website Auditor API — one route (?a=<action>) so the project stays within Vercel Hobby's
// function limit. Same team-password session as the Call Sheet; no secrets ever reach the page.
import { guard, body, redis, storageReady, tabAllowed } from "./_lib.js";
import { AK, hgetJSON, hsetJSON, hgetAllJSON, getJSON, readList, getSettings, saveSettings, pushList } from "../lib/auditor/store.js";
import { createJob, setJobState, step, stopAll } from "../lib/auditor/jobs.js";
import { syncMany } from "../lib/auditor/sync.js";
import { buildOutreach } from "../lib/auditor/audit.js";
import { COUNTIES, CATEGORIES, placesReady } from "../lib/auditor/discovery.js";
import { browserReady, browserMode } from "../lib/auditor/browser.js";
import { aiReady, MODEL } from "../lib/auditor/vision.js";
import { pagespeedKeySet } from "../lib/auditor/pagespeed.js";
import { WEIGHTS, CAT_LABEL } from "../lib/auditor/scoring.js";
import { now } from "../lib/auditor/util.js";

const DAY = 86400000;
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg, code: "bad" });
const idOk = s => /^[a-z0-9-]{3,40}$/i.test(String(s || ""));

export default async function handler(req, res) {
  const a = String(req.query?.a || "");
  if (a === "cron") return cron(req, res);
  const methods = { "wlead-done": ["POST", "DELETE"] }[a] || (POST_ACTIONS.has(a) ? ["POST"] : ["GET"]);
  const callerOk = ["wleads", "wlead-done", "wlead-note", "shot"].includes(a);
  if (!guard(req, res, { methods, roles: callerOk ? ["owner", "caller"] : ["owner"] })) return;
  if (callerOk && !(await tabAllowed(req, res, "website"))) return;
  try {
    const fn = ACTIONS[a];
    if (!fn) return bad(res, "Unknown action", 404);
    await fn(req, res, body(req));
  } catch (e) {
    console.error("[auditor]", a, e);
    if (!res.headersSent) res.status(502).json({ error: String(e?.message || "Something went wrong").slice(0, 300), code: "server" });
  }
}

const POST_ACTIONS = new Set(["job", "job-action", "stop-all", "work", "sync", "outreach", "outreach-approve", "settings", "alerts-seen", "wlead-note"]);

const ACTIONS = {
  async status(req, res) {
    const [settings, [ver, seen]] = await Promise.all([getSettings(), redis(["GET", AK.ver], ["GET", AK.alertsSeen])]);
    const alerts = await readList(AK.alerts, 30);
    res.json({
      settings, ver: +ver || 0, unread: alerts.filter(x => x.at > (+seen || 0)).length,
      services: {
        browser: browserReady() ? browserMode() : "", ai: aiReady() ? MODEL : "", places: placesReady(), pagespeedKey: pagespeedKeySet(), storage: !!storageReady(),
      },
      counties: COUNTIES, categories: Object.keys(CATEGORIES), weights: WEIGHTS, catLabels: CAT_LABEL,
    });
  },

  async overview(req, res) {
    const settings = await getSettings();
    const [sumMap, [bizCount], hist, synclog, alerts] = await Promise.all([hgetAllJSON(AK.sum), redis(["HLEN", AK.biz]), readList(AK.hist, 3000), readList(AK.synclog, 800), readList(AK.alerts, 40)]);
    const county = String(req.query.county || "");
    const inC = x => !county || x.county === county;
    const sums = Object.values(sumMap).filter(inC);
    const audited = sums.filter(s => s.auditStatus === "audited" && s.quality != null);
    const t = now();
    const within = (ts, a, b) => ts && t - ts >= a * DAY && t - ts < b * DAY;
    const trend = (arr, key) => { const cur = arr.filter(x => within(x[key], 0, 7)).length, prev = arr.filter(x => within(x[key], 7, 14)).length; return prev ? Math.round((cur - prev) / prev * 100) : cur ? null : 0; };
    const spark = (arr, key) => Array.from({ length: 14 }, (_, i) => arr.filter(x => within(x[key], 13 - i, 14 - i)).length);
    const allBiz = await hgetAllJSON(AK.biz);
    const bizArr = Object.values(allBiz).filter(inC);
    const hi = sums.filter(s => s.opp >= settings.minOpp && !String(s.classification).startsWith("Not a Lead"));
    const dist = { Excellent: 0, Good: 0, Average: 0, Poor: 0, "Very Poor": 0 };
    for (const s of audited) dist[s.qualityLabel] = (dist[s.qualityLabel] || 0) + 1;
    const group = (arr, key) => { const m = {}; for (const s of arr) { const k = s[key] || "Unknown"; (m[k] ||= { name: k, count: 0, high: 0, oppSum: 0 }); m[k].count++; m[k].oppSum += s.opp || 0; if (s.opp >= settings.minOpp) m[k].high++; } return Object.values(m).map(x => ({ ...x, avgOpp: Math.round(x.oppSum / x.count) })).sort((a, b) => b.high - a.high || b.count - a.count); };
    const days = n => Array.from({ length: n }, (_, i) => { const d = new Date(t - (n - 1 - i) * DAY); return d.toISOString().slice(0, 10); });
    const d30 = days(30);
    const perDay = (arr, pred = () => true) => d30.map(d => arr.filter(x => pred(x) && new Date(x.at).toISOString().slice(0, 10) === d).length);
    const lead = s => ({ id: s.id, name: s.name, city: s.city, county: s.county, category: s.category, quality: s.quality, opp: s.opp, status: s.auditStatus, hasShots: s.hasShots, classification: s.classification, topIssues: s.topIssues, website: s.website });
    const top = sums.filter(s => !String(s.classification).startsWith("Not a Lead")).sort((a, b) => b.opp - a.opp);
    const featured = top.find(s => s.hasShots) || null;
    const activity = [
      ...hist.filter(inC).slice(0, 15).map(h => ({ at: h.at, kind: "audit", text: h.status === "audited" ? "Audit completed" : h.status === "no-website" ? "No website found" : "Site unreachable", name: h.name, detail: h.quality != null ? `${h.quality}/100` : h.status, id: h.id })),
      ...synclog.slice(0, 15).map(s => ({ at: s.at, kind: s.result === "synced" ? "sync" : "sync-failed", text: s.result === "synced" ? "Lead synced to Call Sheet" : "Sync failed", name: s.name, detail: s.action || s.error || "", id: s.id })),
      ...alerts.filter(x => x.kind === "opportunity").slice(0, 10).map(x => ({ at: x.at, kind: "opportunity", text: "New opportunity found", name: x.text.replace(/^High-opportunity lead: /, ""), detail: "", id: (x.link || "").split("/").pop() })),
    ].sort((a, b) => b.at - a.at).slice(0, 12);
    res.json({
      minOpp: settings.minOpp,
      kpi: {
        discovered: county ? bizArr.length : (+bizCount || 0), discoveredTrend: trend(bizArr, "discoveredAt"), discoveredSpark: spark(bizArr, "discoveredAt"),
        audited: audited.length, auditedTrend: trend(audited, "auditedAt"), auditedSpark: spark(audited, "auditedAt"),
        highOpp: hi.length, highOppTrend: trend(hi, "auditedAt"), highOppSpark: spark(hi, "auditedAt"),
        avgScore: audited.length ? +(audited.reduce((a, s) => a + s.quality, 0) / audited.length).toFixed(1) : null,
        poor: dist.Poor, veryPoor: dist["Very Poor"], noWebsite: sums.filter(s => s.auditStatus === "no-website").length,
        unreachable: sums.filter(s => ["inaccessible", "blocked", "parked"].includes(s.auditStatus)).length,
        existingMatched: sums.filter(s => s.match?.strength === "strong").length,
        newLeads: sums.filter(s => /^New Lead|^No Website/.test(s.classification || "") && s.match?.strength !== "strong").length,
        synced: sums.filter(s => s.sync?.status === "synced").length, syncFailed: sums.filter(s => s.sync?.status === "failed").length,
      },
      distribution: dist, byCategory: group(sums.filter(s => s.auditStatus !== "pending"), "category").slice(0, 10), byCounty: group(sums, "county").slice(0, 8),
      activityDays: d30, auditsPerDay: perDay(hist.filter(inC)), syncedPerDay: perDay(synclog, x => x.result === "synced"), syncFailedPerDay: perDay(synclog, x => x.result !== "synced"),
      top: top.slice(0, 6).map(lead), featured: featured ? lead(featured) : null, activity,
      lastSync: synclog[0] || null, alerts: alerts.slice(0, 20),
    });
  },

  async audits(req, res) {
    const sums = Object.values(await hgetAllJSON(AK.sum)).sort((a, b) => (b.auditedAt || 0) - (a.auditedAt || 0));
    res.json({ audits: sums });
  },

  async report(req, res) {
    const id = String(req.query.id || ""); if (!idOk(id)) return bad(res, "Bad id");
    const [report, sum, outreach] = await Promise.all([getJSON(AK.rep(id)), hgetJSON(AK.sum, id), hgetJSON(AK.outreach, id)]);
    if (!report) return bad(res, "No audit for that business yet", 404);
    res.json({ report, summary: sum, outreach });
  },

  async shot(req, res) {
    const id = String(req.query.id || ""), v = req.query.v === "m" ? "m" : "d";
    if (!idOk(id)) return bad(res, "Bad id");
    const [b64] = await redis(["GET", AK.shot(id, v)]);
    if (!b64) return res.status(404).json({ error: "No screenshot" });
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=600");
    res.status(200).send(Buffer.from(b64, "base64"));
  },

  async jobs(req, res) {
    const jobs = Object.values(await hgetAllJSON(AK.jobs)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
    res.json({ jobs: jobs.map(j => ({ ...j, items: undefined, queue: undefined, total: j.queue.length, done: j.queue.filter(id => ["done", "failed", "skipped"].includes(j.items[id]?.s)).length, failedIds: j.queue.filter(id => j.items[id]?.s === "failed") })) });
  },

  async history(req, res) {
    res.json({ history: await readList(AK.hist, 600) });
  },

  async synclog(req, res) {
    res.json({ log: await readList(AK.synclog, 300) });
  },

  async alerts(req, res) {
    const [[seen], list] = await Promise.all([redis(["GET", AK.alertsSeen]), readList(AK.alerts, 60)]);
    res.json({ alerts: list, seen: +seen || 0 });
  },

  async wleads(req, res) {
    const [w, d, l] = await Promise.all([hgetAllJSON(AK.wleads), hgetAllJSON(AK.wdone), hgetAllJSON(AK.link)]);
    res.json({ wleads: Object.values(w), done: Object.values(d), links: l });
  },

  /* ---------- writes ---------- */

  async job(req, res, b) {
    try { res.json({ job: await createJob(b) }); }
    catch (e) { bad(res, e.message); }
  },

  async "job-action"(req, res, b) {
    if (!["pause", "resume", "cancel", "retry"].includes(b.action)) return bad(res, "Bad action");
    res.json({ job: await setJobState(String(b.id || ""), b.action) });
  },

  async "stop-all"(req, res) {
    res.json({ stopped: await stopAll() });
  },

  async work(req, res, b) {
    const r = await step({ jobId: b.jobId ? String(b.jobId) : "" });
    const j = r.job;
    res.json({ ...r, job: j ? { id: j.id, state: j.state, phase: j.phase, counts: j.counts, total: j.queue.length, done: j.queue.filter(id => ["done", "failed", "skipped"].includes(j.items[id]?.s)).length, log: j.log.slice(-6), label: j.params.label, error: j.error } : null });
  },

  async sync(req, res, b) {
    let ids = Array.isArray(b.ids) ? b.ids.map(String).filter(idOk).slice(0, 200) : [];
    if (b.qualified) {
      const settings = await getSettings();
      ids = Object.values(await hgetAllJSON(AK.sum)).filter(s => s.opp >= settings.minOpp && s.sync?.status !== "synced" && !String(s.classification).startsWith("Not a Lead") && s.match?.strength !== "weak").map(s => s.id).slice(0, 200);
    }
    if (b.failed) ids = Object.values(await hgetAllJSON(AK.sum)).filter(s => s.sync?.status === "failed" || s.sync?.status === "outdated").map(s => s.id).slice(0, 200);
    if (!ids.length) return res.json({ synced: 0, skipped: 0, failed: 0, results: [] });
    res.json(await syncMany(ids, { manual: !b.qualified }));
  },

  async outreach(req, res, b) {
    const id = String(b.id || ""); if (!idOk(id)) return bad(res, "Bad id");
    const s = await getSettings();
    res.json({ outreach: await buildOutreach(id, { useAI: b.ai !== false && s.useAI, sender: s.callerName || s.name }) });
  },

  async "outreach-approve"(req, res, b) {
    const id = String(b.id || ""); if (!idOk(id)) return bad(res, "Bad id");
    const o = await hgetJSON(AK.outreach, id); if (!o) return bad(res, "Generate the outreach first", 404);
    o.approved = !!b.approved; o.approvedAt = o.approved ? now() : null;
    if (typeof b.opening === "string") o.opening = b.opening.slice(0, 2000);
    if (typeof b.emailSubject === "string") o.emailSubject = b.emailSubject.slice(0, 200);
    if (typeof b.emailBody === "string") o.emailBody = b.emailBody.slice(0, 5000);
    o.history = (o.history || []).concat([{ at: now(), event: o.approved ? "Approved by you (not sent — send it yourself)" : "Approval removed" }]).slice(-20);
    await hsetJSON(AK.outreach, id, o);
    res.json({ outreach: o });
  },

  async settings(req, res, b) {
    res.json({ settings: await saveSettings(b) });
  },

  async "alerts-seen"(req, res) {
    await redis(["SET", AK.alertsSeen, String(now())]);
    res.json({ ok: true });
  },

  async "wlead-done"(req, res, b) {
    if (req.method === "POST") {
      const id = String(b.id || ""); if (!/^w-[a-z0-9]{3,40}$/i.test(id)) return bad(res, "Unknown lead");
      const lead = await hgetJSON(AK.wleads, id); if (!lead) return bad(res, "Unknown lead");
      const rec = { id, by: typeof b.by === "string" ? b.by.slice(0, 40) : "", doneAt: now() };
      await redis(["HSET", AK.wdone, id, JSON.stringify(rec)], ["INCR", AK.csver]);
      lead.history = (lead.history || []).concat([{ at: now(), event: `Called${rec.by ? " by " + rec.by : ""}` }]).slice(-30);
      await hsetJSON(AK.wleads, id, lead);
      return res.json({ ok: true });
    }
    const id = String(req.query.id || ""); if (!/^w-[a-z0-9]{3,40}$/i.test(id)) return bad(res, "Unknown lead");
    await redis(["HDEL", AK.wdone, id], ["INCR", AK.csver]);
    res.json({ ok: true });
  },

  async "wlead-note"(req, res, b) {
    const id = String(b.id || ""); const lead = await hgetJSON(AK.wleads, id); if (!lead) return bad(res, "Unknown lead");
    lead.notes = String(b.notes || "").slice(0, 4000); lead.updatedAt = now();
    lead.history = (lead.history || []).concat([{ at: now(), event: "Notes edited" }]).slice(-30);
    await redis(["HSET", AK.wleads, id, JSON.stringify(lead)], ["INCR", AK.csver]);
    res.json({ ok: true, lead });
  },
};

// Daily safety net (Vercel Hobby crons run once a day): keep any running batch moving.
async function cron(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const secret = process.env.CRON_SECRET;
  const fromVercel = secret ? req.headers.authorization === `Bearer ${secret}` : String(req.headers["user-agent"] || "").startsWith("vercel-cron");
  if (!fromVercel) return res.status(401).json({ error: "Not allowed" });
  if (!storageReady()) return res.status(200).json({ skipped: "storage not set up" });
  const t0 = Date.now(); let steps = 0;
  while (Date.now() - t0 < 200000) {
    const r = await step();
    if (r.idle || r.busy) break;
    steps++;
    if (r.waitMs) break;
  }
  res.status(200).json({ steps });
}

export { pushList };
