// Team features: who's online, hand-drafted leads, shared notes, and which tabs callers can see.
// Owners and callers can both use this route; the visibility switch is owner-only.
import crypto from "node:crypto";
import { guard, body, redis, TEAM_KEY, teamSettings } from "./_lib.js";

const K = {
  presence: "cs:presence", // hash sid -> {sid, name, role, tab, at}
  drafts: "cs:drafts",     // hash id -> drafted lead
  notes: "cs:notes",       // hash id -> note
  ver: "cs:ver",
};
const ONLINE_MS = 45000, FORGET_MS = 10 * 60000;
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const sidOk = s => /^[a-z0-9]{8,40}$/i.test(String(s || ""));
const newId = p => p + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
const TABS = new Set(["restaurants", "leads", "wleads", "drafts", "notes", "auditor"]);

async function all(key) {
  const [flat] = await redis(["HGETALL", key]);
  const out = [];
  for (let i = 1; i < (flat || []).length; i += 2) { try { out.push(JSON.parse(flat[i])); } catch {} }
  return out;
}
async function presenceList() {
  const now = Date.now(), list = await all(K.presence);
  const stale = list.filter(p => now - p.at > FORGET_MS).map(p => p.sid);
  if (stale.length) await redis(["HDEL", K.presence, ...stale]);
  return list.filter(p => now - p.at <= ONLINE_MS).map(({ sid, name, role, tab, at }) => ({ sid, name, role, tab, at })).sort((a, b) => a.name.localeCompare(b.name));
}

function cleanDraft(b, prev) {
  const d = { ...(prev || {}) };
  for (const [k, max] of [["name", 200], ["category", 80], ["phone", 40], ["email", 120], ["address", 200], ["city", 80], ["county", 60], ["website", 300], ["notes", 4000]]) {
    if (k in b) d[k] = str(b[k], max);
  }
  if (d.website && !/^https?:\/\//i.test(d.website)) d.website = "http://" + d.website;
  return d;
}

export default async function handler(req, res) {
  const a = String(req.query?.a || "");
  const isPost = req.method === "POST";
  if (!guard(req, res, { methods: [isPost ? "POST" : "GET"], roles: ["owner", "caller"] })) return;
  const b = isPost ? body(req) : {};
  const sid = sidOk(b.sid) ? b.sid : "";
  try {
    if (!isPost && a === "state") {
      const [team, drafts, notes, presence] = await Promise.all([teamSettings(), all(K.drafts), all(K.notes), presenceList()]);
      return res.json({ role: req.role, team, presence,
        drafts: drafts.sort((x, y) => y.createdAt - x.createdAt),
        notes: notes.sort((x, y) => (y.pinned ? 1 : 0) - (x.pinned ? 1 : 0) || y.at - x.at) });
    }
    if (a === "presence") {
      if (!sid) return res.status(400).json({ error: "Bad session", code: "bad" });
      const rec = { sid, name: str(b.name, 40) || "Teammate", role: req.role, tab: TABS.has(b.tab) ? b.tab : "restaurants", at: Date.now() };
      if (b.leaving) await redis(["HDEL", K.presence, sid]);
      else await redis(["HSET", K.presence, sid, JSON.stringify(rec)]);
      return res.json({ presence: await presenceList() });
    }
    if (a === "visibility") {
      if (req.role !== "owner") return res.status(403).json({ error: "Only the account owner can change this.", code: "forbidden" });
      const cur = await teamSettings();
      const next = { showBusiness: typeof b.showBusiness === "boolean" ? b.showBusiness : cur.showBusiness, showWebsite: typeof b.showWebsite === "boolean" ? b.showWebsite : cur.showWebsite };
      await redis(["SET", TEAM_KEY, JSON.stringify(next)], ["INCR", K.ver]);
      return res.json({ team: next });
    }
    if (a === "draft") {
      const id = str(b.id, 40);
      const [raw] = id ? await redis(["HGET", K.drafts, id]) : [null];
      const prev = raw ? JSON.parse(raw) : null;
      if (id && !prev) return res.status(404).json({ error: "That draft was deleted.", code: "gone" });
      const d = cleanDraft(b, prev);
      if (!d.name) return res.status(400).json({ error: "Give the business a name.", code: "bad" });
      const now = Date.now(), by = str(b.by, 40) || "Teammate";
      const rec = prev
        ? { ...d, updatedAt: now, history: (prev.history || []).concat([{ at: now, event: `Edited by ${by}` }]).slice(-30) }
        : { ...d, id: newId("d-"), createdAt: now, updatedAt: now, by, bySid: sid, byRole: req.role, called: null, history: [{ at: now, event: `Drafted by ${by}` }] };
      await redis(["HSET", K.drafts, rec.id, JSON.stringify(rec)], ["INCR", K.ver]);
      return res.json({ draft: rec });
    }
    if (a === "draft-call") {
      const id = str(b.id, 40); const [raw] = await redis(["HGET", K.drafts, id]);
      if (!raw) return res.status(404).json({ error: "That draft was deleted.", code: "gone" });
      const d = JSON.parse(raw), by = str(b.by, 40), now = Date.now();
      d.called = b.called ? { by, at: now } : null;
      d.history = (d.history || []).concat([{ at: now, event: b.called ? `Called${by ? " by " + by : ""}` : `Put back${by ? " by " + by : ""}` }]).slice(-30);
      await redis(["HSET", K.drafts, id, JSON.stringify(d)], ["INCR", K.ver]);
      return res.json({ draft: d });
    }
    if (a === "draft-delete") {
      const id = str(b.id, 40); const [raw] = await redis(["HGET", K.drafts, id]);
      if (!raw) return res.json({ ok: true });
      const d = JSON.parse(raw);
      if (req.role !== "owner" && d.bySid !== sid) return res.status(403).json({ error: "Only the person who drafted it (or the owner) can delete it.", code: "forbidden" });
      await redis(["HDEL", K.drafts, id], ["INCR", K.ver]);
      return res.json({ ok: true });
    }
    if (a === "note") {
      const text = str(b.text, 4000);
      if (!text) return res.status(400).json({ error: "Write something first.", code: "bad" });
      const id = str(b.id, 40), now = Date.now();
      if (id) {
        const [raw] = await redis(["HGET", K.notes, id]);
        if (!raw) return res.status(404).json({ error: "That note was deleted.", code: "gone" });
        const n = JSON.parse(raw);
        if (req.role !== "owner" && n.bySid !== sid) return res.status(403).json({ error: "You can only edit your own notes.", code: "forbidden" });
        Object.assign(n, { text, editedAt: now });
        await redis(["HSET", K.notes, id, JSON.stringify(n)], ["INCR", K.ver]);
        return res.json({ note: n });
      }
      const n = { id: newId("n-"), text, by: str(b.by, 40) || "Teammate", bySid: sid, role: req.role, at: now, pinned: false };
      await redis(["HSET", K.notes, n.id, JSON.stringify(n)], ["INCR", K.ver]);
      return res.json({ note: n });
    }
    if (a === "note-pin") {
      if (req.role !== "owner") return res.status(403).json({ error: "Only the owner can pin notes.", code: "forbidden" });
      const id = str(b.id, 40); const [raw] = await redis(["HGET", K.notes, id]);
      if (!raw) return res.status(404).json({ error: "That note was deleted.", code: "gone" });
      const n = JSON.parse(raw); n.pinned = !!b.pinned;
      await redis(["HSET", K.notes, id, JSON.stringify(n)], ["INCR", K.ver]);
      return res.json({ note: n });
    }
    if (a === "note-delete") {
      const id = str(b.id, 40); const [raw] = await redis(["HGET", K.notes, id]);
      if (!raw) return res.json({ ok: true });
      const n = JSON.parse(raw);
      if (req.role !== "owner" && n.bySid !== sid) return res.status(403).json({ error: "You can only delete your own notes.", code: "forbidden" });
      await redis(["HDEL", K.notes, id], ["INCR", K.ver]);
      return res.json({ ok: true });
    }
    res.status(404).json({ error: "Unknown action", code: "bad" });
  } catch {
    res.status(502).json({ error: "Couldn't reach storage. Try again in a moment.", code: "storage" });
  }
}
