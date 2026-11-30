// Redis layout for the Website Auditor. Everything here is additive: the auditor owns the
// "au:*" keys and the new "cs:wleads*" / "cs:audit:link" keys. It never writes the restaurant
// tiles (cs:tile:*), restaurant check-offs (cs:done) or business-lead check-offs (cs:leads:done).
import { redis } from "../../api/_lib.js";
import { safeJSON, now } from "./util.js";

export const AK = {
  biz: "au:biz",              // hash bizId -> discovered business
  sum: "au:sum",              // hash bizId -> audit summary (small; drives tables and charts)
  rep: id => "au:rep:" + id,  // full audit report JSON
  shot: (id, v) => `au:shot:${id}:${v}`, // base64 JPEG screenshot (v = d | m)
  jobs: "au:jobs",            // hash jobId -> batch job
  hist: "au:hist",            // list of audit runs, newest first
  synclog: "au:synclog",      // list of sync attempts, newest first
  alerts: "au:alerts",        // list of alerts, newest first
  alertsSeen: "au:alerts:seen",
  settings: "au:settings",
  outreach: "au:outreach",    // hash bizId -> outreach pack (drafts; never sent)
  ver: "au:ver",
  lock: k => "au:lock:" + k,
  host: h => "au:host:" + h,
  // Call Sheet side (read by the Call Sheet page)
  wleads: "cs:wleads",        // hash w-<bizId> -> website lead
  wdone: "cs:wleads:done",    // hash w-<bizId> -> check-off
  link: "cs:audit:link",      // hash "business:<id>" | "restaurant:<id>" -> audit badge for an existing lead
  csver: "cs:ver",
};

export const DEFAULT_SETTINGS = {
  name: "ssefj_07",
  callerName: "",
  minOpp: 65,
  autoSync: false,
  linkChecks: 12,
  useAI: true,
  syncNoWebsite: true,
};

export function flatToObjects(flat) {
  const out = {};
  for (let i = 0; i + 1 < (flat || []).length; i += 2) { const v = safeJSON(flat[i + 1]); if (v) out[flat[i]] = v; }
  return out;
}

export async function getSettings() {
  const [raw] = await redis(["GET", AK.settings]);
  return { ...DEFAULT_SETTINGS, ...(safeJSON(raw) || {}) };
}
export async function saveSettings(s) {
  const cur = await getSettings();
  const next = { ...cur };
  if (typeof s.name === "string") next.name = s.name.trim().slice(0, 40) || cur.name;
  if (typeof s.callerName === "string") next.callerName = s.callerName.trim().slice(0, 60);
  if (Number.isFinite(+s.minOpp)) next.minOpp = Math.max(0, Math.min(100, Math.round(+s.minOpp)));
  if (typeof s.autoSync === "boolean") next.autoSync = s.autoSync;
  if (Number.isFinite(+s.linkChecks)) next.linkChecks = Math.max(0, Math.min(30, Math.round(+s.linkChecks)));
  if (typeof s.useAI === "boolean") next.useAI = s.useAI;
  if (typeof s.syncNoWebsite === "boolean") next.syncNoWebsite = s.syncNoWebsite;
  await redis(["SET", AK.settings, JSON.stringify(next)], ["INCR", AK.ver]);
  return next;
}

export async function hgetJSON(key, field) { const [r] = await redis(["HGET", key, field]); return safeJSON(r); }
export async function hsetJSON(key, field, obj) { await redis(["HSET", key, field, JSON.stringify(obj)]); return obj; }
export async function hgetAllJSON(key) { const [flat] = await redis(["HGETALL", key]); return flatToObjects(flat); }
export async function getJSON(key) { const [r] = await redis(["GET", key]); return safeJSON(r); }

export async function pushList(key, obj, keep = 500) {
  await redis(["LPUSH", key, JSON.stringify(obj)], ["LTRIM", key, "0", String(keep - 1)]);
}
export async function readList(key, n = 200) {
  const [arr] = await redis(["LRANGE", key, "0", String(n - 1)]);
  return (arr || []).map(x => safeJSON(x)).filter(Boolean);
}

export async function alert(kind, text, link = "") {
  await pushList(AK.alerts, { at: now(), kind, text: String(text).slice(0, 300), link }, 150);
  await redis(["INCR", AK.ver]);
}

// Short-lived lock (SET NX EX). Returns a release function, or null if someone else holds it.
export async function lock(name, seconds) {
  const token = Math.random().toString(36).slice(2);
  const [ok] = await redis(["SET", AK.lock(name), token, "NX", "EX", String(seconds)]);
  if (!ok) return null;
  return async () => {
    const [cur] = await redis(["GET", AK.lock(name)]);
    if (cur === token) await redis(["DEL", AK.lock(name)]);
  };
}
