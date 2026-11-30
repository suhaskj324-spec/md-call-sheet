// Batch jobs: discover -> audit -> rank -> (optionally) sync. State lives in Redis, and each call
// to step() does one small unit of work, so a job survives tab closes, deploys and timeouts and
// simply continues on the next call. One worker at a time (global lock) keeps load on websites
// and on the hosted browser low.
import { AK, hgetJSON, hsetJSON, hgetAllJSON, alert, lock, getSettings } from "./store.js";
import { discover, manualBusiness, CATEGORIES } from "./discovery.js";
import { upsertBusiness, runAudit } from "./audit.js";
import { syncOne, qualifies } from "./sync.js";
import { now, uid, errText } from "./util.js";

const MAX_TRIES = 3, STALE_MS = 6 * 60 * 1000, RECENT_MS = 7 * 24 * 3600 * 1000;

export async function createJob(p) {
  const categories = (Array.isArray(p.categories) ? p.categories : []).map(String).filter(c => CATEGORIES[c] || p.source === "callsheet").slice(0, 10);
  const source = ["auto", "osm", "places", "callsheet", "manual", "reaudit"].includes(p.source) ? p.source : "auto";
  const job = {
    id: uid("j"), createdAt: now(), updatedAt: now(), state: "running", phase: "discover",
    params: {
      source, county: String(p.county || "").slice(0, 60), city: String(p.city || "").slice(0, 60), categories,
      discoverCount: Math.max(1, Math.min(500, +p.discoverCount || 50)), maxAudits: Math.max(1, Math.min(300, +p.maxAudits || 25)),
      minOpp: Number.isFinite(+p.minOpp) ? Math.max(0, Math.min(100, +p.minOpp)) : 65, autoSync: !!p.autoSync, reaudit: !!p.reaudit,
      label: String(p.label || "").slice(0, 80),
    },
    tasks: [], queue: [], items: {}, counts: { discovered: 0, newBiz: 0, chains: 0, queued: 0, audited: 0, noWebsite: 0, inaccessible: 0, failed: 0, skipped: 0, synced: 0, highOpp: 0 },
    log: [], error: "",
  };
  if (source === "manual") {
    const b = manualBusiness(p.business || {});
    if (!b.website && !p.business?.url) throw new Error("Enter a website address");
    const { id } = await upsertBusiness(b, await hgetAllJSON(AK.biz));
    job.queue = [id]; job.items[id] = { s: "pending", tries: 0 }; job.phase = "audit"; job.counts.queued = 1; job.counts.discovered = 1;
    job.params.label = job.params.label || "Single site: " + b.name; job.params.reaudit = true;
  } else if (source === "reaudit") {
    const ids = (p.ids || []).map(String).slice(0, 300);
    if (!ids.length) throw new Error("Select at least one business to re-audit");
    job.queue = ids; for (const id of ids) job.items[id] = { s: "pending", tries: 0 };
    job.phase = "audit"; job.counts.queued = ids.length; job.params.reaudit = true; job.params.label = job.params.label || `Re-audit ${ids.length} business${ids.length > 1 ? "es" : ""}`;
  } else {
    if (source !== "callsheet" && !categories.length) throw new Error("Pick at least one business category");
    const per = Math.ceil(job.params.discoverCount / Math.max(1, categories.length));
    job.tasks = source === "callsheet" ? [{ category: "", limit: job.params.discoverCount, done: false }] : categories.map(c => ({ category: c, limit: per, done: false }));
    job.params.label = job.params.label || `${categories.join(", ") || "Call Sheet leads"} · ${job.params.city || job.params.county || "Maryland"}`;
  }
  logLine(job, "Job created");
  await hsetJSON(AK.jobs, job.id, job);
  return job;
}

function logLine(job, text) { job.log.push({ at: now(), text: String(text).slice(0, 300) }); if (job.log.length > 60) job.log = job.log.slice(-60); }
const save = job => { job.updatedAt = now(); return hsetJSON(AK.jobs, job.id, job); };
// Used by the worker: if someone pressed Stop or Pause while a site was being audited,
// keep that decision instead of writing the job back as "running".
async function saveFromWorker(job) {
  const stored = await hgetJSON(AK.jobs, job.id);
  if (stored && job.state === "running" && (stored.state === "cancelled" || stored.state === "paused")) {
    job.state = stored.state;
    logLine(job, stored.state === "cancelled" ? "Stopped after finishing the current website" : "Paused after finishing the current website");
  }
  return save(job);
}

export async function stopAll() {
  const jobs = Object.values(await hgetAllJSON(AK.jobs)).filter(j => j.state === "running" || j.state === "paused");
  for (const j of jobs) { j.state = "cancelled"; logLine(j, "Stopped by you (Stop all). Results so far are kept"); await save(j); }
  return jobs.length;
}

export async function setJobState(id, action) {
  const job = await hgetJSON(AK.jobs, id); if (!job) throw new Error("Job not found");
  if (action === "pause" && job.state === "running") { job.state = "paused"; logLine(job, "Paused"); }
  else if (action === "resume" && (job.state === "paused" || job.state === "failed")) { job.state = "running"; job.error = ""; logLine(job, "Resumed"); }
  else if (action === "cancel" && job.state !== "done") { job.state = "cancelled"; logLine(job, "Stopped by you. Results so far are kept"); }
  else if (action === "retry") {
    let n = 0; for (const it of Object.values(job.items)) if (it.s === "failed") { it.s = "pending"; it.tries = 0; it.nextAt = 0; n++; }
    if (n) { job.state = "running"; job.phase = "audit"; job.counts.failed -= n; logLine(job, `Retrying ${n} failed item(s)`); }
  }
  await save(job); return job;
}

async function pickJob(jobId) {
  if (jobId) { const j = await hgetJSON(AK.jobs, jobId); return j && j.state === "running" ? j : null; }
  const jobs = Object.values(await hgetAllJSON(AK.jobs)).filter(j => j.state === "running").sort((a, b) => a.createdAt - b.createdAt);
  return jobs[0] || null;
}

// Do one unit of work. Returns {idle} when nothing is running, {busy} when another worker holds the lock.
export async function step({ jobId } = {}) {
  const release = await lock("worker", 290);
  if (!release) return { busy: true };
  try {
    const job = await pickJob(jobId);
    if (!job) return { idle: true };
    if (job.phase === "discover") {
      // Interleave: audit what's already been found between category searches,
      // so results show up early instead of after every search finishes.
      const ready = job.queue.some(id => job.items[id].s === "pending" && (job.items[id].nextAt || 0) <= now());
      if (ready && job.lastWas === "discover") { job.lastWas = "audit"; return await auditStep(job); }
      job.lastWas = "discover";
      return await discoverStep(job);
    }
    if (job.phase === "audit") return await auditStep(job);
    return { job: await finish(job) };
  } finally { await release(); }
}

async function discoverStep(job) {
  const task = job.tasks.find(t => !t.done);
  if (!task) { job.phase = "audit"; logLine(job, `Discovery finished: ${job.counts.discovered} businesses, ${job.counts.queued} queued`); await saveFromWorker(job); return { job }; }
  const p = job.params;
  try {
    logLine(job, `Searching for ${task.category || "Call Sheet leads"} in ${p.city || p.county || "Maryland"}…`); await saveFromWorker(job);
    const res = await discover({ source: p.source, county: p.county, city: p.city, category: task.category, limit: task.limit });
    const all = await hgetAllJSON(AK.biz);
    let withSite = 0, added = 0;
    const auditsQueued = () => job.queue.filter(id => job.items[id].site).length;
    for (const b of res.items) {
      const { id, isNew } = await upsertBusiness(b, all);
      job.counts.discovered++; if (isNew) { job.counts.newBiz++; added++; }
      if (job.items[id]) continue;
      if (b.chain) { job.counts.chains++; job.items[id] = { s: "skipped", why: "chain/franchise" }; continue; }
      if (b.website) { if (auditsQueued() >= p.maxAudits) continue; withSite++; }
      job.items[id] = { s: "pending", tries: 0, site: !!b.website }; job.queue.push(id); job.counts.queued++;
    }
    task.done = true; task.found = res.items.length; task.source = res.source;
    logLine(job, `${task.category || "Call Sheet"}: ${res.items.length} found via ${res.source} (${added} new, ${withSite} with websites queued)`);
  } catch (e) {
    task.tries = (task.tries || 0) + 1;
    if (task.tries >= MAX_TRIES) { task.done = true; task.error = errText(e); logLine(job, `${task.category}: discovery failed — ${errText(e)}`); await alert("job", `Discovery failed for ${task.category}: ${errText(e)}`, "#/discover"); }
    else logLine(job, `${task.category}: discovery error, will retry — ${errText(e)}`);
  }
  await saveFromWorker(job);
  return { job };
}

async function auditStep(job) {
  const t = now();
  for (const id of job.queue) { const it = job.items[id]; if (it.s === "running" && t - (it.startedAt || 0) > STALE_MS) { it.s = "pending"; it.tries++; it.err = "Interrupted; retrying"; } }
  const nextId = job.queue.find(id => job.items[id].s === "pending" && (job.items[id].nextAt || 0) <= t);
  if (!nextId) {
    const waiting = job.queue.filter(id => job.items[id].s === "pending");
    if (job.phase === "discover") { await saveFromWorker(job); return { job }; }
    if (waiting.length) { await saveFromWorker(job); return { job, waitMs: Math.max(1000, Math.min(...waiting.map(id => job.items[id].nextAt || 0)) - t) }; }
    return { job: await finish(job) };
  }
  const it = job.items[nextId];
  if (!job.params.reaudit) {
    const s = await hgetJSON(AK.sum, nextId);
    if (s?.auditedAt && t - s.auditedAt < RECENT_MS && s.auditStatus !== "failed") { it.s = "skipped"; it.why = "audited in the last 7 days"; job.counts.skipped++; await saveFromWorker(job); return { job }; }
  }
  it.s = "running"; it.startedAt = t; await saveFromWorker(job);
  try {
    const sum = await runAudit(nextId, { jobId: job.id });
    it.s = "done"; it.status = sum.auditStatus; it.quality = sum.quality; it.opp = sum.opp;
    if (sum.auditStatus === "audited") job.counts.audited++; else if (sum.auditStatus === "no-website") job.counts.noWebsite++; else job.counts.inaccessible++;
    if (sum.opp >= job.params.minOpp) job.counts.highOpp++;
    logLine(job, `${sum.name}: ${sum.auditStatus === "audited" ? `website ${sum.quality ?? "n/a"}/100` : sum.auditStatus}, opportunity ${sum.opp}`);
    const settings = await getSettings();
    if ((job.params.autoSync || settings.autoSync) && sum.opp >= job.params.minOpp && qualifies(sum, { ...settings, minOpp: job.params.minOpp }).ok) {
      const r = await syncOne(nextId, { manual: false });
      if (r.ok) { job.counts.synced++; logLine(job, `${sum.name}: synced to the Call Sheet (${r.action})`); }
    }
    if (sum.opp >= Math.max(75, job.params.minOpp)) await alert("opportunity", `High-opportunity lead: ${sum.name} (${sum.opp}/100)`, "#/report/" + nextId);
  } catch (e) {
    if (e.code === "nobrowser") {
      job.error = e.message;
      it.s = "pending"; job.state = "paused"; job.error = e.message; logLine(job, "Paused: " + e.message);
      await alert("job", e.message, "#/settings");
    } else {
      it.tries = (it.tries || 0) + 1; it.err = errText(e);
      if (it.tries >= MAX_TRIES) { it.s = "failed"; job.counts.failed++; logLine(job, `Failed after ${MAX_TRIES} tries: ${errText(e)}`); }
      else { it.s = "pending"; it.nextAt = now() + 60000 * it.tries; logLine(job, `Error, retrying in ${it.tries} min: ${errText(e)}`); }
    }
  }
  await saveFromWorker(job);
  return { job };
}

async function finish(job) {
  if (job.phase !== "done") {
    job.phase = "done"; job.state = "done"; job.finishedAt = now();
    const c = job.counts;
    logLine(job, `Finished: ${c.audited} audited, ${c.noWebsite} without a website, ${c.inaccessible} unreachable, ${c.failed} failed, ${c.highOpp} high-opportunity`);
    await alert("job", `Batch "${job.params.label}" finished — ${c.audited} audited, ${c.highOpp} high-opportunity`, "#/leads");
    await saveFromWorker(job);
  }
  return job;
}
