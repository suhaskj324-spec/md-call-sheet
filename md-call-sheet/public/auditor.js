(() => {
"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const icon = (n, cls = "ic") => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
const n0 = v => (v == null ? "—" : Number(v).toLocaleString());
function ago(t) { if (!t) return "never"; const m = Math.round((Date.now() - t) / 60000); if (m < 1) return "just now"; if (m < 60) return m + " min ago"; const h = Math.round(m / 60); if (h < 24) return h + " hr ago"; return Math.round(h / 24) + " days ago"; }
const when = t => t ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
const fmtPhone = p => { const d = String(p || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : (p || ""); };
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u || ""; } };
const qClass = q => q == null ? "none" : q >= 80 ? "good" : q >= 65 ? "avg" : q >= 45 ? "poor" : "vpoor";
const LABEL_COLORS = { Excellent: "#3c9a5f", Good: "#86d36b", Average: "#ffc23d", Poor: "#ff5a3a", "Very Poor": "#c3141b" };
const RANGES = { Excellent: "90–100", Good: "80–89", Average: "65–79", Poor: "45–64", "Very Poor": "0–44" };
const STATUS_TEXT = { audited: "Audited", "no-website": "No website", inaccessible: "Unreachable", blocked: "Blocked by site", parked: "Parked domain", pending: "Pending", running: "Running" };
const SYNC_TEXT = { synced: "Synced", failed: "Failed", outdated: "Re-audited — sync again", skipped: "Skipped", "not-synced": "Not synced", pending: "Pending" };

const S = { status: null, overview: null, audits: null, jobs: null, history: null, synclog: null, county: ls.get("au.county") || "", q: "",
  sort: { key: "opp", dir: "desc" }, filters: {}, sel: new Set(), outreach: {}, outTab: {}, pumping: false, ver: -1, authed: true, form: null };

/* ---------------- server ---------------- */
async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: "same-origin", ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { S.authed = false; renderLocked(); throw Object.assign(new Error("Sign in"), { code: "auth" }); }
  if (!r.ok) throw Object.assign(new Error(j.error || "Something went wrong"), { code: j.code || "server" });
  return j;
}
const get = a => api("/api/auditor?a=" + a);
const post = (a, b = {}) => api("/api/auditor?a=" + a, { method: "POST", body: JSON.stringify(b) });

let toastT;
function toast(text) { const t = $("toast"); t.textContent = text; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 4200); }

/* ---------------- silk background (WebGL) ---------------- */
(function silk() {
  const c = $("silk"); const gl = c.getContext("webgl", { antialias: false, premultipliedAlpha: false });
  if (!gl) { c.remove(); return; }
  const vs = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  const fs = `precision highp float;uniform vec2 r;uniform float t;
  void main(){vec2 uv=gl_FragCoord.xy/r;vec2 p=uv*vec2(r.x/r.y,1.)*1.15;
   vec2 q=vec2(sin(p.y*1.7+t*.11)+.6*sin(p.x*1.1-t*.07),cos(p.x*1.4+t*.09)+.6*sin(p.y*2.3+t*.05));
   float a=p.x*1.25-p.y*1.05;
   float f=sin(a*2.6+q.x*1.6+q.y*1.1+t*.13);
   float g=sin(a*4.9-q.y*2.0+q.x*.7-t*.09);
   float s=f*.72+g*.28;
   float shade=smoothstep(-1.,1.,s);
   float ridge=pow(max(0.,1.-abs(s-.35)*1.6),7.);
   float ridge2=pow(max(0.,1.-abs(g-.6)*1.8),9.)*.6;
   vec3 dark=vec3(.10,.02,.012),mid=vec3(.50,.08,.03),hot=vec3(.93,.30,.09),glow=vec3(1.,.66,.36);
   vec3 col=mix(dark,mid,shade);col=mix(col,hot,smoothstep(.5,1.,shade)*.9);
   col+=glow*(ridge*.55+ridge2*.35);
   col*=mix(.38,1.,smoothstep(.02,.55,uv.x));col*=.62+.38*smoothstep(0.,.9,uv.y);
   col=pow(col,vec3(.95));gl_FragColor=vec4(col,1.);}`;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { c.remove(); return; }
  gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const ur = gl.getUniformLocation(pr, "r"), ut = gl.getUniformLocation(pr, "t");
  const scale = .5;
  const size = () => { c.width = Math.round(innerWidth * scale); c.height = Math.round(innerHeight * scale); gl.viewport(0, 0, c.width, c.height); gl.uniform2f(ur, c.width, c.height); };
  size(); addEventListener("resize", size);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let last = 0; const t0 = performance.now() - 40000;
  const frame = now => { if (document.visibilityState === "visible" && now - last > 33) { last = now; gl.uniform1f(ut, (now - t0) / 1000); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); } if (!reduce) requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
})();

/* ---------------- charts ---------------- */
function sparkSVG(vals, id) {
  const v = vals && vals.length ? vals : [0, 0];
  const max = Math.max(1, ...v), W = 200, H = 60;
  const pts = v.map((y, i) => [i / (v.length - 1) * W, H - 6 - (y / max) * (H - 14)]);
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2; d += ` C${cx},${y0} ${cx},${y1} ${x1},${y1}`; }
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="sg${id}" x1="0" x2="1"><stop offset="0" stop-color="#ff7a3a" stop-opacity="0"/><stop offset=".5" stop-color="#ff7a3a"/><stop offset="1" stop-color="#ffb070"/></linearGradient><filter id="sf${id}"><feGaussianBlur stdDeviation="2.5"/></filter></defs>
  <path d="${d}" fill="none" stroke="url(#sg${id})" stroke-width="5" opacity=".5" filter="url(#sf${id})"/><path d="${d}" fill="none" stroke="url(#sg${id})" stroke-width="2.2" stroke-linecap="round"/></svg>`;
}
function donutSVG(dist) {
  const total = Object.values(dist).reduce((a, b) => a + b, 0);
  const R = 64, C = 2 * Math.PI * R; let off = 0;
  const segs = total ? Object.entries(dist).filter(([, v]) => v).map(([k, v]) => { const len = v / total * C; const s = `<circle cx="85" cy="85" r="${R}" fill="none" stroke="${LABEL_COLORS[k]}" stroke-width="24" stroke-dasharray="${Math.max(0, len - 2)} ${C}" stroke-dashoffset="${-off}"/>`; off += len; return s; }).join("") : "";
  return `<svg viewBox="0 0 170 170" aria-hidden="true"><circle cx="85" cy="85" r="${R}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="24"/>${segs}<circle cx="85" cy="85" r="50" fill="rgba(25,5,3,.55)"/></svg>`;
}
function areaChart(days, series, colors) {
  const W = 640, H = 200, P = 26, n = days.length;
  const max = Math.max(1, ...series.flat());
  const x = i => P + i / (n - 1) * (W - P * 2), y = v => H - P - v / max * (H - P * 2);
  const paths = series.map((s, k) => {
    const line = s.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    return `<path d="${line}L${x(n - 1)},${H - P}L${x(0)},${H - P}Z" fill="${colors[k]}" opacity=".18"/><path d="${line}" fill="none" stroke="${colors[k]}" stroke-width="2.2" stroke-linejoin="round"/>`;
  }).join("");
  const ticks = [0, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1].map(i => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${new Date(days[i] + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Activity over the last 30 days"><line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="rgba(255,255,255,.15)"/><text x="${P}" y="14">${max}</text>${paths}${ticks}</svg>`;
}

/* ---------------- shell ---------------- */
const NAV = [["overview", "Overview", "home"], ["audits", "Website Audits", "search"], ["discover", "Discover", "compass"], ["leads", "Priority Leads", "star"], ["sync", "Call Sheet", "phone"], ["history", "History", "history"], ["settings", "Settings", "gear"]];
function renderNav(active) {
  $("nav").innerHTML = NAV.map(([k, t, i]) => `<a href="#/${k}" class="${k === active ? "on" : ""}" ${k === active ? 'aria-current="page"' : ""}>${icon(i)}<span>${t}</span>${k === "discover" && S.running ? `<em class="count">${S.running}</em>` : ""}</a>`).join("");
}
function greeting() { const h = new Date().getHours(); return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; }

async function loadStatus() {
  const s = await get("status");
  S.status = s;
  const name = s.settings.name || "";
  $("avatar").textContent = (name.replace(/[^a-z0-9]/gi, "")[0] || "S").toUpperCase();
  $("avatar").title = name;
  const sel = $("g-county");
  if (sel.options.length <= 1) { sel.innerHTML = `<option value="">Maryland</option>` + s.counties.map(c => `<option>${esc(c)}</option>`).join(""); sel.value = S.county; }
  $("bell-n").hidden = !s.unread; $("bell-n").textContent = s.unread;
  const missing = !s.services.browser;
  $("sys").innerHTML = `<span class="dot ${missing ? "warn" : ""}"></span><div><b>${missing ? "Browser not connected" : "System Online"}</b><small>Last updated:<br>${esc(new Date().toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }))}</small></div>`;
  const changed = s.ver !== S.ver; S.ver = s.ver;
  return changed;
}

/* ---------------- router ---------------- */
let route = "overview", routeArg = "";
async function go() {
  const h = location.hash.replace(/^#\/?/, "").split("/");
  route = NAV.some(n => n[0] === h[0]) || h[0] === "report" ? h[0] : "overview";
  routeArg = decodeURIComponent(h[1] || "");
  renderNav(route === "report" ? "audits" : route);
  const v = $("view"); v.style.animation = "none"; void v.offsetWidth; v.style.animation = "";
  try { await VIEWS[route](v); } catch (e) { if (e.code !== "auth") v.innerHTML = `<div class="card glass empty"><b>Couldn't load this page</b>${esc(e.message)}</div>`; }
  if (document.activeElement === document.body) v.focus({ preventScroll: true });
}
addEventListener("hashchange", () => { scrollTo({ top: 0 }); go(); });

function renderLocked() {
  $("view").innerHTML = `<div class="locked"><div class="card glass"><h2 style="justify-content:center">Sign in first</h2><p class="muted">The Website Auditor uses the same team password as the Maryland Call Sheet.</p><a class="btn primary" href="/">Open the Call Sheet to sign in</a><p class="small muted" style="margin-top:14px">Then come back to <b>/auditor</b>.</p></div></div>`;
}

/* ---------------- Overview ---------------- */
function kpiCard(title, ic, val, trend, spark, id) {
  const tr = trend == null ? `<span class="trend flat">new</span>` : trend === 0 ? `<span class="trend flat">no change</span>` : trend > 0 ? `<span class="trend">${icon("up")}+${trend}%</span>` : `<span class="trend down">${trend}%</span>`;
  return `<div class="card glass kpi"><span class="icb">${icon(ic)}</span><div><p>${title}</p><div class="num"><b>${n0(val)}</b>${val ? tr : ""}</div><small class="muted small">vs. previous 7 days</small></div>${sparkSVG(spark, id)}</div>`;
}
const thumb = (l, cls = "thumb") => l.hasShots ? `<img class="${cls}" src="/api/auditor?a=shot&v=d&id=${esc(l.id)}" alt="" loading="lazy">` : `<span class="${cls}">${esc((l.name || "?")[0])}</span>`;

const VIEWS = {};
VIEWS.overview = async v => {
  const o = S.overview = await get("overview" + (S.county ? "&county=" + encodeURIComponent(S.county) : ""));
  const k = o.kpi, name = S.status?.settings?.name || "";
  const total = Object.values(o.distribution).reduce((a, b) => a + b, 0);
  const counties = o.byCounty.filter(c => c.name !== "Unknown").slice(0, 5), cmax = Math.max(1, ...counties.map(c => c.high));
  const synced = o.lastSync;
  const empty = !k.discovered;
  v.innerHTML = `
  <section class="hello"><div><h1>${greeting()}${name ? ", " + esc(name) : ""}</h1><p>Your ${esc(S.county || "Maryland")} website opportunities at a glance</p></div></section>
  ${empty ? `<div class="card glass empty"><b>No businesses discovered yet</b>Start a batch in <a href="#/discover">Discover</a>: pick a county and categories, and the auditor will find real businesses, visit their websites and score them. Nothing on this page is sample data.</div>` : ""}
  <div class="grid g3">
    ${kpiCard("Businesses Discovered", "building", k.discovered, k.discoveredTrend, k.discoveredSpark, 1)}
    ${kpiCard("Websites Audited", "globe", k.audited, k.auditedTrend, k.auditedSpark, 2)}
    ${kpiCard("High-Opportunity Leads", "star-f", k.highOpp, k.highOppTrend, k.highOppSpark, 3)}
  </div>
  <div class="grid g-ov">
    <div class="card glass">
      <div class="card-head"><h2>${icon("chart")}Audit Overview</h2><a class="link" href="#/audits">All audits ${icon("arrow")}</a></div>
      <div class="ov-body">
        <div><h3>Website Quality Distribution</h3>
          <div class="donut-wrap"><div class="donut">${donutSVG(o.distribution)}<div class="ctr"><b>${k.avgScore ?? "—"}</b><small>Avg Score</small></div></div>
          <ul class="legend">${Object.entries(o.distribution).map(([l, c]) => `<li><i style="background:${LABEL_COLORS[l]}"></i><span>${l} <em>(${RANGES[l]})</em></span><b>${total ? Math.round(c / total * 100) : 0}%</b></li>`).join("")}</ul></div>
        </div>
        <div class="vline"></div>
        <div><h3>Top Opportunities</h3>
          ${o.top.length ? `<ul class="toplist">${o.top.slice(0, 3).map(l => `<li><a href="#/report/${esc(l.id)}">${thumb(l)}<span class="t"><b>${esc(l.name)}</b><small>${icon("pin")}${esc([l.city, "MD"].filter(Boolean).join(", "))}</small></span><span class="pill-score">${l.opp}</span></a></li>`).join("")}</ul>` : `<p class="muted small">Opportunities appear here after the first audits.</p>`}
        </div>
      </div>
    </div>
    <div class="stack">
      <div class="card glass">
        <div class="card-head"><h2>${icon("pin-f")}Maryland County Opportunities</h2><a class="round glass" style="width:34px;height:34px" href="#/audits" aria-label="See all">${icon("arrow")}</a></div>
        ${counties.length ? `<div class="bars">${counties.map(c => `<a class="bar" href="#/audits" data-county="${esc(c.name)}"><b>${c.high}</b><i style="height:${Math.max(6, c.high / cmax * 100)}px"></i><span>${esc(c.name.replace(/ County$/, ""))}</span></a>`).join("")}</div>` : `<p class="muted small">Counties appear once businesses are discovered.</p>`}
      </div>
      <div class="syncline glass">
        <div class="sp"><span class="ring idle">${icon("sync")}</span><div><small>Last Sync</small><b>${synced ? esc(ago(synced.at)) : "Not synced yet"}</b></div></div>
        <div class="sp"><span class="ring ${k.syncFailed ? "bad" : synced ? "ok" : "idle"}">${icon(k.syncFailed ? "alert" : "check")}</span><div><b class="${k.syncFailed ? "" : synced ? "ok" : ""}">${k.syncFailed ? `${k.syncFailed} failed` : synced ? "All Leads Synced" : "Nothing synced"}</b><small>with Maryland Call Sheet</small></div></div>
      </div>
    </div>
  </div>
  <div class="grid g-feat">
    <div class="card glass">
      <div class="card-head"><h2>${icon("monitor")}Featured Audit</h2></div>
      ${o.featured ? (() => { const f = o.featured; return `<div class="feat">
        <a class="shot" href="#/report/${esc(f.id)}"><img src="/api/auditor?a=shot&v=d&id=${esc(f.id)}" alt="Desktop screenshot of ${esc(f.name)}"></a>
        <div><h3>${esc(f.name)}</h3><div class="loc-line">${icon("pin")}${esc([f.city, "MD"].filter(Boolean).join(", "))}</div>
          <div class="scores"><div class="scorebox"><small>Website Score</small><b class="c-${qClass(f.quality)}">${f.quality ?? "—"} / 100</b></div><div class="scorebox"><small>Opportunity Score</small><b class="c-good">${f.opp} / 100</b></div></div></div>
        <div class="vline"></div>
        <div><b>Key Issues:</b><ul class="issues-mini">${(f.topIssues || []).slice(0, 3).map(i => `<li>${icon("alert")}${esc(i)}</li>`).join("")}</ul><a class="btn ghost" href="#/report/${esc(f.id)}">View Full Report ${icon("arrow")}</a></div>
      </div>`; })() : `<p class="muted">The highest-opportunity audit with screenshots will be featured here.</p>`}
    </div>
    <div class="card glass">
      <div class="card-head"><h2>${icon("clock")}Recent Activity</h2><a class="link" href="#/history">View All ${icon("arrow")}</a></div>
      ${o.activity.length ? `<ul class="timeline">${o.activity.slice(0, 4).map(a => `<li class="${a.kind === "sync" ? "ok" : a.kind === "sync-failed" ? "bad" : ""}"><div class="t"><b>${esc(a.text)}</b><small>${icon("pin")}${esc(a.name)}${a.detail ? " • " + esc(a.detail) : ""}</small></div><time>${esc(ago(a.at))}</time></li>`).join("")}</ul>` : `<p class="muted small">Audits, syncs and new opportunities will show up here.</p>`}
    </div>
  </div>
  <div class="metrics">
    ${[["Average website score", k.avgScore ?? "—"], ["Poor websites", k.poor], ["Very poor websites", k.veryPoor], ["No website", k.noWebsite], ["Unreachable sites", k.unreachable], ["Existing leads matched", k.existingMatched], ["New leads discovered", k.newLeads], ["Synced leads", k.synced], ["Failed syncs", k.syncFailed]].map(([t, val]) => `<div class="metric glass"><small>${t}</small><b>${typeof val === "number" ? n0(val) : esc(val)}</b></div>`).join("")}
  </div>
  <div class="grid g-ov">
    <div class="card glass"><div class="card-head"><h2>${icon("chart")}Audit Activity</h2><span class="muted small">last 30 days</span></div>${areaChart(o.activityDays, [o.auditsPerDay], ["#ff7a3a"])}</div>
    <div class="card glass"><div class="card-head"><h2>${icon("sync")}Lead Sync Activity</h2></div>${areaChart(o.activityDays, [o.syncedPerDay, o.syncFailedPerDay], ["#7fe0a0", "#ff5a3a"])}<p class="small muted"><span style="color:#7fe0a0">■</span> synced &nbsp; <span style="color:#ff5a3a">■</span> failed</p></div>
  </div>
  <div class="card glass"><div class="card-head"><h2>${icon("building")}Opportunities by Business Category</h2><span class="muted small">high-opportunity / audited</span></div>
    ${o.byCategory.length ? `<div class="hbars">${(() => { const m = Math.max(1, ...o.byCategory.map(c => c.count)); return o.byCategory.map(c => `<div class="hbar"><span title="${esc(c.name)}">${esc(c.name)}</span><i style="width:${Math.max(3, c.high / m * 100)}%"></i><b>${c.high}/${c.count}</b></div>`).join(""); })()}</div>` : `<p class="muted small">No categories yet.</p>`}
  </div>`;
  v.querySelectorAll("[data-county]").forEach(a => a.onclick = () => { S.filters.county = a.dataset.county; });
};

/* ---------------- Website audits table ---------------- */
async function loadAudits(force) { if (!S.audits || force) S.audits = (await get("audits")).audits; return S.audits; }
function filteredAudits() {
  const f = S.filters, q = S.q.toLowerCase();
  let a = S.audits.slice();
  const county = f.county || S.county;
  if (county) a = a.filter(x => x.county === county);
  if (f.city) a = a.filter(x => String(x.city).toLowerCase().includes(f.city.toLowerCase()));
  if (f.category) a = a.filter(x => x.category === f.category);
  if (f.minScore) a = a.filter(x => (x.quality ?? -1) >= +f.minScore);
  if (f.maxScore) a = a.filter(x => x.quality != null && x.quality <= +f.maxScore);
  if (f.minOpp) a = a.filter(x => x.opp >= +f.minOpp);
  if (f.status) a = a.filter(x => x.auditStatus === f.status);
  if (f.sync) a = a.filter(x => (x.sync?.status || "not-synced") === f.sync);
  if (q) a = a.filter(x => [x.name, x.city, x.county, x.category, x.website, x.phone].join(" ").toLowerCase().includes(q));
  const { key, dir } = S.sort, m = dir === "asc" ? 1 : -1;
  const val = x => key === "sync" ? (x.sync?.status || "") : key === "location" ? (x.city || x.county || "") : x[key];
  a.sort((x, y) => { const p = val(x), r = val(y); if (p == null && r == null) return 0; if (p == null) return 1; if (r == null) return -1; return (typeof p === "number" ? p - r : String(p).localeCompare(String(r))) * m; });
  return a;
}
VIEWS.audits = async v => {
  await loadAudits(true);
  const cats = [...new Set(S.audits.map(a => a.category))].sort();
  const counties = S.status?.counties || [];
  const f = S.filters;
  const sel = (id, label, opts, cur) => `<select class="inp" id="${id}" aria-label="${label}"><option value="">${label}</option>${opts.map(o => { const [val, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(cur || "") === String(val) ? "selected" : ""}>${esc(t)}</option>`; }).join("")}</select>`;
  v.innerHTML = `
  <section class="hello"><div><h1>Website Audits</h1><p>Every business the auditor has looked at. Click a row for the full report.</p></div></section>
  <div class="card glass">
    <div class="filters">
      <input class="inp" id="f-q" type="search" placeholder="Search business, city, website" value="${esc(S.q)}" style="flex:1;min-width:200px">
      ${sel("f-county", "All counties", counties, f.county || S.county)}
      <input class="inp" id="f-city" placeholder="City" value="${esc(f.city || "")}" style="width:130px">
      ${sel("f-category", "All categories", cats, f.category)}
      ${sel("f-minScore", "Min score", [0, 45, 65, 80, 90], f.minScore)}
      ${sel("f-maxScore", "Max score", [44, 64, 79, 89], f.maxScore)}
      ${sel("f-minOpp", "Min opportunity", [50, 65, 75, 85], f.minOpp)}
      ${sel("f-status", "Any audit status", Object.entries(STATUS_TEXT).slice(0, 5), f.status)}
      ${sel("f-sync", "Any sync status", Object.entries(SYNC_TEXT), f.sync)}
      <button class="btn" id="f-clear">Clear</button>
    </div>
    <div class="row" style="margin-bottom:12px"><span class="muted small" id="sel-n"></span><span class="spacer"></span>
      <button class="btn" id="b-reaudit" disabled>${icon("sync")}Re-audit selected</button>
      <button class="btn primary" id="b-sync" disabled>${icon("phone")}Sync selected to Call Sheet</button></div>
    <div class="tablewrap"><table><thead><tr>
      <th><input type="checkbox" class="ck" id="ck-all" aria-label="Select all"></th>
      ${[["name", "Business"], ["category", "Category"], ["location", "Location"], ["website", "Website"], ["quality", "Website Score"], ["opp", "Opportunity"], ["auditStatus", "Audit Status"], ["sync", "Call Sheet"], ["auditedAt", "Last Audited"]].map(([k, t]) => `<th><button data-sort="${k}" ${S.sort.key === k ? `data-dir="${S.sort.dir}"` : ""}>${t}</button></th>`).join("")}
      <th>Actions</th></tr></thead><tbody id="tb"></tbody></table></div>
    <div class="tbl-foot"><span id="tb-n"></span><span>Sort by Opportunity to see the best prospects first.</span></div>
  </div>`;
  const draw = () => {
    const rows = filteredAudits();
    $("tb-n").textContent = `${rows.length} of ${S.audits.length} businesses`;
    $("tb").innerHTML = rows.length ? rows.map(a => `<tr data-id="${esc(a.id)}">
      <td><input type="checkbox" class="ck" data-ck="${esc(a.id)}" ${S.sel.has(a.id) ? "checked" : ""} aria-label="Select ${esc(a.name)}"></td>
      <td><span class="nm">${esc(a.name)}</span><span class="sub">${esc(a.classification || "")}</span></td>
      <td>${esc(a.category)}</td><td>${esc(a.city || "—")}<span class="sub" style="display:block">${esc(a.county || "")}</span></td>
      <td>${a.website ? `<a class="site" href="${esc(a.website)}" target="_blank" rel="noopener" data-stop>${esc(host(a.website))}</a>${a.auditStatus === "no-website" ? `<span class="sub" style="display:block">listing only</span>` : ""}` : `<span class="muted">none</span>`}</td>
      <td><span class="num-pill np-${qClass(a.quality)}">${a.quality ?? "—"}</span></td>
      <td><span class="num-pill np-opp ${a.opp < (S.status?.settings?.minOpp || 65) ? "low" : ""}">${a.opp}</span></td>
      <td>${esc(STATUS_TEXT[a.auditStatus] || a.auditStatus)}</td>
      <td><span class="chip ${a.sync?.status === "synced" ? "good" : a.sync?.status === "failed" ? "vpoor" : a.sync?.status === "outdated" ? "avg" : ""}">${esc(SYNC_TEXT[a.sync?.status || "not-synced"])}</span></td>
      <td class="small">${esc(ago(a.auditedAt))}</td>
      <td><a class="link" href="#/report/${esc(a.id)}" data-stop>Report ${icon("arrow")}</a></td></tr>`).join("") : `<tr><td colspan="11" class="empty">${S.audits.length ? "No businesses match these filters." : "No audits yet. Start one in Discover."}</td></tr>`;
    const n = S.sel.size; $("sel-n").textContent = n ? `${n} selected` : "Select rows to sync or re-audit";
    $("b-sync").disabled = $("b-reaudit").disabled = !n;
  };
  draw();
  const bind = (id, key) => $(id).onchange = $(id).oninput = e => { S.filters[key] = e.target.value; draw(); };
  [["f-county", "county"], ["f-city", "city"], ["f-category", "category"], ["f-minScore", "minScore"], ["f-maxScore", "maxScore"], ["f-minOpp", "minOpp"], ["f-status", "status"], ["f-sync", "sync"]].forEach(([i, k]) => bind(i, k));
  $("f-q").oninput = e => { S.q = e.target.value; $("g-q").value = S.q; draw(); };
  $("f-clear").onclick = () => { S.filters = {}; S.q = ""; $("g-q").value = ""; go(); };
  v.querySelectorAll("[data-sort]").forEach(b => b.onclick = () => { const k = b.dataset.sort; S.sort = { key: k, dir: S.sort.key === k && S.sort.dir === "desc" ? "asc" : "desc" }; v.querySelectorAll("[data-sort]").forEach(x => x.removeAttribute("data-dir")); b.dataset.dir = S.sort.dir; draw(); });
  $("tb").onclick = e => {
    if (e.target.closest("[data-stop]")) return;
    const ck = e.target.closest("[data-ck]"); if (ck) { ck.checked ? S.sel.add(ck.dataset.ck) : S.sel.delete(ck.dataset.ck); draw(); return; }
    const tr = e.target.closest("tr[data-id]"); if (tr) location.hash = "#/report/" + tr.dataset.id;
  };
  $("ck-all").onchange = e => { const rows = filteredAudits(); rows.forEach(r => e.target.checked ? S.sel.add(r.id) : S.sel.delete(r.id)); draw(); };
  $("b-sync").onclick = async () => { const ids = [...S.sel]; $("b-sync").disabled = true; try { const r = await post("sync", { ids }); toast(`${r.synced} synced, ${r.skipped} skipped, ${r.failed} failed`); S.sel.clear(); await loadAudits(true); draw(); } catch (e) { toast(e.message); } };
  $("b-reaudit").onclick = async () => { try { await post("job", { source: "reaudit", ids: [...S.sel] }); S.sel.clear(); toast("Re-audit queued"); startPump(); location.hash = "#/discover"; } catch (e) { toast(e.message); } };
};

/* ---------------- Report ---------------- */
VIEWS.report = async v => {
  const id = routeArg;
  const { report: r, summary: s, outreach } = await api("/api/auditor?a=report&id=" + encodeURIComponent(id));
  if (outreach) S.outreach[id] = outreach;
  const b = r.biz, sc = r.scores, cats = sc.categories || {};
  const W = S.status?.weights || {}, L = S.status?.catLabels || {};
  const D = r.browse?.desktop, M = r.browse?.mobile, P = r.psi;
  const yes = (c, t) => `<li>${icon(c ? "check" : "x", "ic " + (c ? "y" : "n"))}<span>${t}</span></li>`;
  const sevChip = s => `<span class="chip ${s === "high" ? "vpoor" : s === "medium" ? "avg" : "info"}">${s}</span>`;
  v.innerHTML = `
  <div class="card glass">
    <div class="rep-head">
      <div>
        <a class="link small" href="#/audits">← All audits</a>
        <h1>${esc(b.name)}</h1>
        <div class="facts">
          <span>${icon("building")}${esc(b.category)}</span>
          <span>${icon("pin")}${esc([b.address || b.city, b.county].filter(Boolean).join(" · ") || "Maryland")}</span>
          ${b.phone ? `<span>${icon("phone")}${esc(fmtPhone(b.phone))}</span>` : ""}
          ${b.email ? `<span>✉ ${esc(b.email)}</span>` : ""}
          ${b.website ? `<span>${icon("globe")}<a href="${esc(b.website)}" target="_blank" rel="noopener">${esc(host(b.website))}</a></span>` : ""}
          ${b.rating != null ? `<span>${icon("star-f")}${b.rating} (${b.reviews ?? 0} reviews)</span>` : ""}
        </div>
        <div class="row" style="margin-top:14px">
          <span class="chip ${/Very Poor/.test(r.classification) ? "vpoor" : /Poor/.test(r.classification) ? "poor" : /Existing/.test(r.classification) ? "info" : /Not a Lead/.test(r.classification) ? "good" : "avg"}">${esc(r.classification)}</span>
          <span class="chip">${esc(STATUS_TEXT[r.status] || r.status)}</span>
          <span class="chip ${s?.sync?.status === "synced" ? "good" : s?.sync?.status === "failed" ? "vpoor" : ""}">Call Sheet: ${esc(SYNC_TEXT[s?.sync?.status || "not-synced"])}</span>
          ${r.match ? `<span class="chip info">Matches ${esc(r.match.type === "wlead" ? "Website lead" : r.match.type === "business" ? "Business lead" : "Restaurant")} “${esc(r.match.name)}” (${esc(r.match.by)}${r.match.strength === "weak" ? " — please verify" : ""})</span>` : ""}
        </div>
        <p class="small muted" style="margin:12px 0 0">Audited ${esc(when(r.auditedAt))} in ${(r.ms / 1000).toFixed(0)}s · Source: ${esc(b.source)}${b.sourceUrl ? ` (<a href="${esc(b.sourceUrl)}" target="_blank" rel="noopener">listing</a>)` : ""}</p>
      </div>
      <div>
        <div class="big-scores">
          <div class="big-score glass-in"><small>Website Score</small><b class="c-${qClass(sc.quality)}">${sc.quality ?? "—"}</b><em class="c-${qClass(sc.quality)}">${esc(sc.label)}</em></div>
          <div class="big-score glass-in"><small>Opportunity</small><b class="c-good">${r.opp.score}</b><em>out of 100</em></div>
        </div>
        <div class="row" style="margin-top:14px;justify-content:flex-end">
          <button class="btn" id="r-reaudit">${icon("sync")}Re-audit</button>
          <button class="btn primary" id="r-sync">${icon("phone")}Sync to Call Sheet</button>
        </div>
      </div>
    </div>
    ${r.note ? `<p class="small" style="margin:16px 0 0;color:#ffd0b8">${icon("alert", "ic")} ${esc(r.note)}</p>` : ""}
  </div>

  ${Object.keys(cats).length ? `<div class="card glass"><div class="card-head"><h2>${icon("chart")}Category Breakdown</h2><span class="muted small">Click a category for the evidence behind its score</span></div>
    <div class="cats">${Object.keys(W).map(k => { const c = cats[k] || {}; const s2 = c.score; return `<details class="catrow"><summary><span class="cn">${esc(L[k] || k)} <small>${W[k]}% · ${esc(c.source || "")}</small></span><span class="meter"><i style="width:${s2 ?? 0}%;background:${s2 == null ? "transparent" : LABEL_COLORS[s2 >= 90 ? "Excellent" : s2 >= 80 ? "Good" : s2 >= 65 ? "Average" : s2 >= 45 ? "Poor" : "Very Poor"]}"></i></span><span class="sc c-${qClass(s2)}">${s2 ?? "n/a"}</span></summary>
      <ul>${(c.evidence || []).map(e => `<li class="${e.delta < 0 ? "minus" : ""}">${e.delta ? `<b>${e.delta > 0 ? "+" : ""}${e.delta}</b> ` : ""}${esc(e.text)}</li>`).join("") || "<li>No details</li>"}</ul></details>`; }).join("")}</div>
    ${sc.partial ? `<p class="small muted">Some categories couldn't be measured, so the score uses only the measured ${sc.weightsUsed}% of the rubric.</p>` : ""}
  </div>` : ""}

  ${s?.hasShots ? `<div class="card glass"><div class="card-head"><h2>${icon("monitor")}Screenshots</h2><span class="muted small">Real renders captured during the audit</span></div>
    <div class="shots"><figure><figcaption>Desktop · 1366px</figcaption><div class="frame"><img src="/api/auditor?a=shot&v=d&id=${esc(id)}" alt="Desktop screenshot of ${esc(b.name)}"></div></figure>
    <figure><figcaption>Mobile · 390px</figcaption><div class="frame"><img src="/api/auditor?a=shot&v=m&id=${esc(id)}" alt="Mobile screenshot of ${esc(b.name)}"></div></figure></div></div>` : ""}

  ${r.issues.length ? `<div class="card glass"><div class="card-head"><h2>${icon("alert")}Identified Problems</h2><span class="muted small">${r.issues.length} found</span></div>
    <div class="list">${r.issues.map(i => `<div class="issue"><span class="sev ${i.severity}"></span><div><h4>${esc(i.title)} ${sevChip(i.severity)} <span class="chip">${esc(L[i.category] || i.category)}</span></h4><p>${esc(i.detail)}</p><div class="ev"><b>Evidence:</b> ${esc(i.evidence)} · <i>${esc(i.source)}</i></div></div></div>`).join("")}</div></div>` : ""}

  ${r.recommendations.length ? `<div class="card glass"><div class="card-head"><h2>${icon("check")}Recommended Improvements</h2></div>
    <div class="list">${r.recommendations.map(x => `<div class="rec"><b>${esc(x.title)} <span class="chip ${x.impact === "high" ? "poor" : x.impact === "medium" ? "avg" : "info"}">${esc(x.impact)} impact</span></b><p>${esc(x.detail)}${x.fixes ? ` <span class="muted">Fixes: ${esc(x.fixes)}</span>` : ""}</p></div>`).join("")}</div></div>` : ""}

  <div class="grid g-ov">
    ${D ? `<div class="card glass"><div class="card-head"><h2>${icon("clock")}Performance</h2><span class="muted small">${P?.ok ? "Lighthouse via PageSpeed Insights (mobile)" : "Measured in one browser visit"}</span></div>
      <div class="kv">${P?.ok ? [
        ["Performance", P.scores.performance + "/100"], ["Accessibility", P.scores.accessibility + "/100"], ["Best practices", P.scores.bestPractices + "/100"], ["SEO (Lighthouse)", P.scores.seo + "/100"],
        ["Largest Contentful Paint", P.metrics.lcp ? (P.metrics.lcp / 1000).toFixed(1) + "s" : "—"], ["Total Blocking Time", P.metrics.tbt != null ? Math.round(P.metrics.tbt) + "ms" : "—"], ["Layout shift (CLS)", P.metrics.cls != null ? P.metrics.cls.toFixed(2) : "—"], ["Page weight", P.metrics.weightKB ? (P.metrics.weightKB / 1024).toFixed(1) + " MB" : "—"],
      ].map(([a, b2]) => `<div><small>${a}</small><b>${esc(b2)}</b></div>`).join("") : [
        ["Time to first byte", D.perf.ttfb != null ? D.perf.ttfb + "ms" : "—"], ["Page loaded", D.perf.load ? (D.perf.load / 1000).toFixed(1) + "s" : "—"], ["Largest paint", D.perf.lcp ? (D.perf.lcp / 1000).toFixed(1) + "s" : "—"], ["Layout shift", D.perf.cls],
        ["Requests", D.perf.requests], ["Transferred", D.perf.transfer ? (D.perf.transfer / 1024).toFixed(2) + " MB" : "—"], ["Images", D.imgStats.total], ["Platform", D.platform || "unknown"],
      ].map(([a, b2]) => `<div><small>${a}</small><b>${esc(b2)}</b></div>`).join("")}</div>
      ${P?.ok && P.opportunities.length ? `<h3 style="margin-top:18px">Speed opportunities</h3><ul class="checks">${P.opportunities.map(o2 => `<li>${icon("alert", "ic n")}<span>${esc(o2.title)}${o2.display ? ` <span class="muted">${esc(o2.display)}</span>` : ""}</span></li>`).join("")}</ul>` : ""}
      ${!P?.ok && P?.error ? `<p class="small muted">Lighthouse wasn't available: ${esc(P.error)}</p>` : ""}
    </div>` : ""}
    ${D ? `<div class="card glass"><div class="card-head"><h2>${icon("search")}SEO Findings</h2></div>
      <ul class="checks">
        ${yes(D.title, `Page title: <b>${esc(D.title || "missing")}</b>`)}
        ${yes(D.metaDescription, `Meta description: ${esc(D.metaDescription ? D.metaDescription.slice(0, 160) : "missing")}`)}
        ${yes((D.h1 || []).length === 1, `Main heading (H1): ${esc((D.h1 || []).join(" | ") || "none")}`)}
        ${yes(D.imgStats.total === 0 || D.imgStats.missingAlt / D.imgStats.total <= .3, `Image alt text: ${D.imgStats.total - D.imgStats.missingAlt} of ${D.imgStats.total} images described`)}
        ${yes((D.ldTypes || []).length, `Structured data: ${esc((D.ldTypes || []).join(", ") || "none")}`)}
        ${yes(D.mdMention, "Local keywords (town / Maryland) in title or headings")}
        ${yes(r.verify?.https, "Secure HTTPS connection")}
        ${yes(!/noindex/i.test(D.robotsMeta || ""), "Allowed in search results (no noindex)")}
        ${yes(D.canonical, "Canonical URL set")}
      </ul></div>` : ""}
  </div>

  ${D ? `<div class="grid g-ov">
    <div class="card glass"><div class="card-head"><h2>${icon("building")}Business Functionality</h2><span class="muted small">checked on home${r.browse.contact ? " and contact" : ""} page</span></div>
      <ul class="checks">
        ${yes(D.phoneText || D.telLinks, `Phone number${D.telLinks ? " (tap-to-call)" : ""}`)}
        ${yes((D.mailto || []).length || r.browse.contact?.mailto?.length || r.browse.contact?.emailText, "Email address")}
        ${yes((D.forms || []).some(f => f.kind === "contact") || (r.browse.contact?.forms || []).some(f => f.fields >= 2), "Contact form (inspected, never submitted)")}
        ${yes(D.servicesText, "Services / menu listed")}
        ${yes(D.bookingText || D.bookingWidget, `Online booking or ordering${D.bookingWidget ? " (" + esc(D.bookingWidget) + ")" : ""}${sc.need && !sc.need.booking ? " <span class='muted'>(not expected for this business)</span>" : ""}`)}
        ${yes(D.testimonialText, "Testimonials / reviews")}
        ${yes(D.hoursText || r.browse.contact?.hoursText, "Business hours")}
        ${yes(D.addressText || D.mapEmbed || r.browse.contact?.addressText, `Location${D.mapEmbed || r.browse.contact?.mapEmbed ? " with map" : ""}`)}
      </ul></div>
    <div class="card glass"><div class="card-head"><h2>${icon("phone")}Mobile Check</h2><span class="muted small">390 × 844 phone</span></div>
      ${M ? `<ul class="checks">
        ${yes(M.viewport, "Mobile viewport tag")}
        ${yes(!M.overflowX, M.overflowX ? `Scrolls sideways (${M.scrollWidth}px wide)` : "No sideways scrolling")}
        ${yes(M.smallTextShare <= .25, `Readable text (median ${M.medianFont ? Math.round(M.medianFont) : "?"}px)`)}
        ${yes(!M.targets || M.smallTargets / M.targets <= .35, `Tap targets: ${M.smallTargets} of ${M.targets} too small`)}
        ${yes(M.hamburger || M.visibleNav <= 6, M.hamburger ? "Mobile menu button" : `${M.visibleNav} menu links shown`)}
        ${yes(M.ctaAbove || M.telAbove, "Call / book button on first screen")}
      </ul>` : `<p class="muted">Mobile visit didn't complete.</p>`}
      <h3 style="margin-top:18px">Links</h3><p class="small muted" style="margin:0">${(r.browse.links || []).length} internal links checked, ${(r.browse.links || []).filter(l => !l.ok).length} broken.</p>
      ${(r.browse.links || []).filter(l => !l.ok).length ? `<ul class="checks small" style="margin-top:8px">${r.browse.links.filter(l => !l.ok).map(l => `<li>${icon("x", "ic n")}<span>${esc(l.text || l.href)} → ${esc(l.status || l.error)}</span></li>`).join("")}</ul>` : ""}
    </div></div>` : ""}

  <div class="card glass"><div class="card-head"><h2>${icon("star-f")}Opportunity Score</h2><b class="c-good" style="font-size:22px">${r.opp.score}/100</b></div>
    <div class="opp-parts">${r.opp.parts.map(p => `<div class="opp-part"><span>${esc(p.label)}</span><span class="meter"><i style="width:${p.points / p.max * 100}%;background:linear-gradient(90deg,#e2401a,#ffb062)"></i></span><b style="text-align:right">${p.points}/${p.max}</b><small>${esc(p.note)}</small></div>`).join("")}</div>
    ${r.opp.caps.length ? `<ul class="checks small" style="margin-top:12px">${r.opp.caps.map(c => `<li>${icon("alert", "ic n")}<span>${esc(c)}</span></li>`).join("")}</ul>` : ""}
    <p class="small muted">A poor website doesn't mean the owner wants a new one. This score only ranks who is worth a call.</p>
  </div>

  <div class="card glass" id="out-card"><div class="card-head"><h2>${icon("phone")}Outreach Preparation</h2></div><div id="out-body"></div></div>`;
  renderOutreach($("out-body"), id, r);
  $("r-sync").onclick = async () => { $("r-sync").disabled = true; try { const x = await post("sync", { ids: [id] }); const res = x.results[0]; toast(res.ok ? `Synced: ${res.action}` : res.why || res.error || "Not synced"); S.audits = null; go(); } catch (e) { toast(e.message); $("r-sync").disabled = false; } };
  $("r-reaudit").onclick = async () => { try { await post("job", { source: "reaudit", ids: [id] }); toast("Re-audit queued"); startPump(); } catch (e) { toast(e.message); } };
};

function renderOutreach(el, id, report) {
  const o = S.outreach[id];
  if (!o) {
    el.innerHTML = `<p class="muted">Get the contact details, a 3-point summary, three cold-call openers, a voicemail script and an email draft, all written from this audit's real findings. Nothing is ever sent or dialed for you.</p><button class="btn primary" data-prep="${esc(id)}">${icon("check")}Prepare outreach</button>`;
    return;
  }
  const tab = S.outTab[id] || 0;
  const openers = o.openers || [o.opening];
  el.innerHTML = `<div class="out">
    <div class="kv">${[["Business", o.contact.name], ["Phone", fmtPhone(o.contact.phone) || "not listed"], ["Email", o.contact.email || "not found"], ["Website", host(o.contact.website) || "none"]].map(([a, b]) => `<div><small>${a}</small><b style="font-size:15px;word-break:break-word">${esc(b)}</b></div>`).join("")}</div>
    <p style="margin:0"><b>Summary:</b> ${esc(o.summary)}</p>
    <div class="grid g-ov" style="gap:16px"><div><h3>Three specific problems</h3><ol>${o.problems.slice(0, 3).map(p => `<li>${esc(p)}</li>`).join("")}</ol></div><div><h3>Three recommended improvements</h3><ol>${o.improvements.slice(0, 3).map(p => `<li>${esc(p)}</li>`).join("")}</ol></div></div>
    <div class="row"><h3 style="margin:0">Cold-call opener</h3><span class="tabs">${openers.map((_, i) => `<button data-otab="${i}" data-oid="${esc(id)}" aria-pressed="${i === tab}">Version ${i + 1}</button>`).join("")}</span><span class="spacer"></span><button class="btn" data-copy="opener">${icon("copy")}Copy</button></div>
    <div class="script" id="o-opener">${esc(openers[tab] || openers[0])}</div>
    ${o.voicemail ? `<div class="row"><h3 style="margin:0">Voicemail</h3><span class="spacer"></span><button class="btn" data-copy="vm">${icon("copy")}Copy</button></div><div class="script" id="o-vm">${esc(o.voicemail)}</div>` : ""}
    <label class="fld">Email subject<input id="o-subj" value="${esc(o.emailSubject)}"></label>
    <label class="fld">Follow-up email<textarea id="o-body" rows="10">${esc(o.emailBody)}</textarea></label>
    <div class="row"><button class="btn" data-copy="email">${icon("copy")}Copy email</button>
      <button class="btn ${o.approved ? "" : "primary"}" data-approve="${esc(id)}">${icon("check")}${o.approved ? "Approved — click to undo" : "Approve this outreach"}</button>
      <button class="btn" data-prep="${esc(id)}">${icon("sync")}Rewrite from latest audit</button><span class="spacer"></span>
      <span class="note">${icon("alert", "ic")}Drafts only: nothing is called or sent automatically. ${esc(o.source)}.</span></div>
  </div>`;
}
document.addEventListener("click", async e => {
  const prep = e.target.closest("[data-prep]");
  if (prep) { prep.disabled = true; try { const r = await post("outreach", { id: prep.dataset.prep }); S.outreach[prep.dataset.prep] = r.outreach; const box = prep.closest("[data-outbox]") || $("out-body"); renderOutreach(box, prep.dataset.prep); } catch (err) { toast(err.message); prep.disabled = false; } return; }
  const ot = e.target.closest("[data-otab]");
  if (ot) { S.outTab[ot.dataset.oid] = +ot.dataset.otab; renderOutreach(ot.closest("[data-outbox]") || $("out-body"), ot.dataset.oid); return; }
  const cp = e.target.closest("[data-copy]");
  if (cp) { const box = cp.closest(".out"); const t = cp.dataset.copy === "opener" ? box.querySelector("#o-opener").textContent : cp.dataset.copy === "vm" ? box.querySelector("#o-vm").textContent : `Subject: ${box.querySelector("#o-subj").value}\n\n${box.querySelector("#o-body").value}`; try { await navigator.clipboard.writeText(t); toast("Copied"); } catch { toast("Couldn't copy. Select the text instead."); } return; }
  const ap = e.target.closest("[data-approve]");
  if (ap) { const id = ap.dataset.approve, o = S.outreach[id], box = ap.closest(".out"); try { const r = await post("outreach-approve", { id, approved: !o.approved, emailSubject: box.querySelector("#o-subj").value, emailBody: box.querySelector("#o-body").value }); S.outreach[id] = r.outreach; renderOutreach(ap.closest("[data-outbox]") || $("out-body"), id); toast(r.outreach.approved ? "Approved. You still make the call or send the email yourself." : "Approval removed"); } catch (err) { toast(err.message); } }
});

/* ---------------- Discover + jobs ---------------- */
VIEWS.discover = async v => {
  const st = S.status;
  const f = S.form ||= { source: "auto", county: S.county || "Montgomery County", city: "", categories: ["Barbershops & Hair Salons", "Restaurants", "Landscaping & Lawn Care"], discoverCount: 100, maxAudits: 25, minOpp: st?.settings?.minOpp ?? 65, autoSync: !!st?.settings?.autoSync };
  const srcs = [["auto", st?.services?.places ? "Automatic (Google Places)" : "Automatic (OpenStreetMap)"], ["osm", "OpenStreetMap"], ["places", "Google Places" + (st?.services?.places ? "" : " (needs key)")], ["callsheet", "Existing Call Sheet leads with websites"]];
  v.innerHTML = `
  <section class="hello"><div><h1>Discover Businesses</h1><p>Find real Maryland businesses, visit their websites, and rank the opportunities.</p></div></section>
  ${!st?.services?.browser ? `<div class="card glass" style="border-color:#ffb020"><b>Website visits need a browser.</b> <span class="muted">Add <code>BROWSERLESS_TOKEN</code> in Vercel's environment variables (free at browserless.io) and redeploy. Discovery still works, and batches pause until a browser is connected.</span></div>` : ""}
  <div class="card glass">
    <div class="card-head"><h2>${icon("compass")}New batch</h2></div>
    <div class="form">
      <label class="fld">Source<select id="d-source">${srcs.map(([k, t]) => `<option value="${k}" ${f.source === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      <label class="fld">Location<input value="Maryland, USA" disabled></label>
      <label class="fld">County<select id="d-county"><option value="">All of Maryland</option>${(st?.counties || []).map(c => `<option ${f.county === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
      <label class="fld">City <span class="hint">optional, e.g. Rockville</span><input id="d-city" value="${esc(f.city)}"></label>
      <div class="fld wide">Business categories<div class="chips" id="d-cats">${(st?.categories || []).map(c => `<button type="button" aria-pressed="${f.categories.includes(c)}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div></div>
      <label class="fld">Businesses to discover<input id="d-count" type="number" min="1" max="500" value="${f.discoverCount}"></label>
      <label class="fld">Max websites to audit<input id="d-max" type="number" min="1" max="300" value="${f.maxAudits}"></label>
      <label class="fld">Minimum opportunity score<input id="d-minopp" type="number" min="0" max="100" value="${f.minOpp}"></label>
      <div class="fld">Sync<label class="switch"><input type="checkbox" id="d-auto" ${f.autoSync ? "checked" : ""}>Sync qualified leads to the Call Sheet automatically</label></div>
    </div>
    <div class="row" style="margin-top:18px"><button class="btn primary" id="d-go">${icon("compass")}Start batch</button><span class="muted small">Runs one website at a time, with pauses between requests, and respects each site's robots.txt. Keep this tab open to keep it moving; a daily run finishes anything left.</span></div>
  </div>
  <div class="card glass">
    <div class="card-head"><h2>${icon("globe")}Audit one website</h2></div>
    <div class="form">
      <label class="fld">Business name<input id="m-name" placeholder="e.g. Summit Co."></label>
      <label class="fld">Website<input id="m-url" placeholder="example.com"></label>
      <label class="fld">Category<input id="m-cat" list="cat-list" placeholder="e.g. Roofing & Contractors"><datalist id="cat-list">${(st?.categories || []).map(c => `<option>${esc(c)}</option>`).join("")}</datalist></label>
      <label class="fld">City<input id="m-city" placeholder="e.g. Columbia"></label>
      <label class="fld">Phone <span class="hint">helps match the Call Sheet</span><input id="m-phone"></label>
    </div>
    <div class="row" style="margin-top:16px"><button class="btn" id="m-go">${icon("search")}Audit this website</button></div>
  </div>
  <div class="card glass"><div class="card-head"><h2>${icon("history")}Batches</h2><span class="row"><span class="muted small" id="pump-state"></span><button class="btn stop" id="stop-all" hidden>${icon("x")}Stop all</button></span></div><div class="list" id="jobs"></div></div>`;
  $("d-cats").onclick = e => { const b = e.target.closest("[data-cat]"); if (!b) return; const c = b.dataset.cat; f.categories = f.categories.includes(c) ? f.categories.filter(x => x !== c) : f.categories.concat(c); b.setAttribute("aria-pressed", f.categories.includes(c)); };
  const read = () => Object.assign(f, { source: $("d-source").value, county: $("d-county").value, city: $("d-city").value.trim(), discoverCount: +$("d-count").value, maxAudits: +$("d-max").value, minOpp: +$("d-minopp").value, autoSync: $("d-auto").checked });
  v.querySelectorAll("#d-source,#d-county,#d-city,#d-count,#d-max,#d-minopp,#d-auto").forEach(el => el.onchange = read);
  $("d-go").onclick = async () => { read(); $("d-go").disabled = true; try { await post("job", f); toast("Batch started"); startPump(); await drawJobs(); } catch (e) { toast(e.message); } $("d-go").disabled = false; };
  $("m-go").onclick = async () => { try { await post("job", { source: "manual", business: { name: $("m-name").value, url: $("m-url").value, category: $("m-cat").value, city: $("m-city").value, phone: $("m-phone").value } }); toast("Audit queued"); startPump(); await drawJobs(); } catch (e) { toast(e.message); } };
  await drawJobs();
};
async function drawJobs() {
  const el = $("jobs"); if (!el) return;
  const { jobs } = await get("jobs"); S.jobs = jobs;
  S.running = jobs.filter(j => j.state === "running").length; renderNav(route);
  const sa = $("stop-all"); if (sa) sa.hidden = !jobs.some(j => j.state === "running" || j.state === "paused");
  el.innerHTML = jobs.length ? jobs.map(j => { const pct = j.phase === "discover" ? 4 : j.total ? Math.round(j.done / j.total * 100) : 100; const c = j.counts; return `<div class="job glass-in">
    <div class="job-top"><b>${esc(j.params.label)}</b><span class="chip ${j.state === "done" ? "good" : j.state === "running" ? "info" : j.state === "paused" ? "avg" : "vpoor"}">${esc(j.state)}${j.state === "running" ? " · " + esc(j.phase) : ""}</span><span class="muted small">${esc(ago(j.createdAt))}</span><span class="spacer"></span>
      ${j.state === "running" ? `<button class="btn" data-job="${j.id}" data-act="pause">Pause</button>` : ""}${j.state === "paused" ? `<button class="btn primary" data-job="${j.id}" data-act="resume">Resume</button>` : ""}
      ${j.failedIds.length ? `<button class="btn" data-job="${j.id}" data-act="retry">Retry ${j.failedIds.length} failed</button>` : ""}${["running", "paused"].includes(j.state) ? `<button class="btn stop" data-job="${j.id}" data-act="cancel">${icon("x")}Stop batch</button>` : ""}</div>
    <div class="prog ${j.state === "running" ? "run" : ""}"><i style="width:${pct}%"></i></div>
    <div class="job-stats"><span><b>${c.discovered}</b> discovered</span><span><b>${j.done}/${j.total}</b> processed</span><span><b>${c.audited}</b> audited</span><span><b>${c.noWebsite}</b> no website</span><span><b>${c.inaccessible}</b> unreachable</span><span><b>${c.highOpp}</b> high-opportunity</span><span><b>${c.synced}</b> synced</span>${c.chains ? `<span><b>${c.chains}</b> chains skipped</span>` : ""}${c.failed ? `<span style="color:#ff9d8a"><b>${c.failed}</b> failed</span>` : ""}</div>
    ${j.error ? `<p class="small" style="color:#ffc58a;margin:0">${esc(j.error)}</p>` : ""}
    <ul class="job-log">${j.log.slice(-4).reverse().map(l => `<li>${esc(l.text)}</li>`).join("")}</ul></div>`; }).join("") : `<p class="muted">No batches yet.</p>`;
}
document.addEventListener("click", async e => {
  if (e.target.closest("#stop-all")) { try { const r = await post("stop-all"); toast(r.stopped ? `Stopped ${r.stopped} batch${r.stopped > 1 ? "es" : ""}. Results so far are kept` : "Nothing to stop"); await drawJobs(); } catch (err) { toast(err.message); } return; }
  const b = e.target.closest("[data-job]"); if (!b) return;
  try { await post("job-action", { id: b.dataset.job, action: b.dataset.act }); if (b.dataset.act === "cancel") toast("Batch stopped. If a website was mid-audit, it finishes that one first; results so far are kept"); if (b.dataset.act === "resume" || b.dataset.act === "retry") startPump(); await drawJobs(); } catch (err) { toast(err.message); }
});

// Keeps running batches moving while the dashboard is open (Vercel Hobby crons only run daily).
async function startPump() {
  if (S.pumping) return; S.pumping = true;
  const label = t => { const el = $("pump-state"); if (el) el.textContent = t; };
  try {
    for (;;) {
      if (document.visibilityState !== "visible") { label("Paused while this tab is hidden"); await new Promise(r => setTimeout(r, 3000)); continue; }
      label("Working…");
      let r;
      try { r = await post("work", {}); } catch (e) { if (e.code === "auth") break; label("Server busy, retrying…"); await new Promise(res => setTimeout(res, 8000)); continue; }
      if (route === "discover") drawJobs().catch(() => {});
      if (r.idle) { label("All batches finished"); break; }
      if (r.busy) { label("Another worker is running…"); await new Promise(res => setTimeout(res, 6000)); continue; }
      if (r.waitMs) { label(`Waiting ${Math.ceil(r.waitMs / 1000)}s before retrying`); await new Promise(res => setTimeout(res, Math.min(r.waitMs, 60000))); }
      S.audits = null;
    }
  } finally { S.pumping = false; loadStatus().catch(() => {}); if (route === "discover") drawJobs().catch(() => {}); }
}

/* ---------------- Priority leads ---------------- */
VIEWS.leads = async v => {
  await loadAudits(true);
  const min = S.status?.settings?.minOpp ?? 65;
  const list = S.audits.filter(a => a.opp >= min && !String(a.classification).startsWith("Not a Lead") && (!S.county || a.county === S.county)).sort((a, b) => b.opp - a.opp);
  v.innerHTML = `<section class="hello"><div><h1>High-Priority Leads</h1><p>${list.length} businesses with opportunity ${min}+, ranked. Prepare outreach, then you decide whether to call.</p></div></section>
  ${list.length ? `<div class="lead-cards">${list.map(a => `<article class="lead-card glass">
    <div class="row">${thumb(a)}<div style="flex:1;min-width:0"><h3>${esc(a.name)}</h3><span class="muted small">${esc(a.category)} · ${esc(a.city || a.county || "MD")}</span></div><span class="pill-score" title="Opportunity">${a.opp}</span></div>
    <div class="row small"><span class="num-pill np-${qClass(a.quality)}">Website ${a.quality ?? "—"}</span><span class="chip">${esc(a.classification)}</span><span class="chip ${a.sync?.status === "synced" ? "good" : ""}">${esc(SYNC_TEXT[a.sync?.status || "not-synced"])}</span></div>
    <div class="small">${a.phone ? `${icon("phone", "ic")} ${esc(fmtPhone(a.phone))}` : "<span class='muted'>No phone listed</span>"}${a.email ? ` · ✉ ${esc(a.email)}` : ""}${a.website ? ` · <a href="${esc(a.website)}" target="_blank" rel="noopener">${esc(host(a.website))}</a>` : ""}</div>
    <ol>${(a.topIssues || []).slice(0, 3).map(i => `<li>${esc(i)}</li>`).join("")}</ol>
    <div class="row"><a class="btn" href="#/report/${esc(a.id)}">Full report ${icon("arrow")}</a></div>
    <div data-outbox="${esc(a.id)}"></div>
  </article>`).join("")}</div>` : `<div class="card glass empty"><b>No high-priority leads yet</b>Run a batch in <a href="#/discover">Discover</a>, or lower the minimum opportunity in <a href="#/settings">Settings</a>.</div>`}`;
  for (const a of list) { const box = v.querySelector(`[data-outbox="${CSS.escape(a.id)}"]`); renderOutreach(box, a.id); }
};

/* ---------------- Call Sheet sync ---------------- */
VIEWS.sync = async v => {
  await loadAudits(true);
  const { log } = await get("synclog");
  const st = S.status.settings;
  const a = S.audits;
  const cnt = k => a.filter(x => (x.sync?.status || "not-synced") === k).length;
  const pending = a.filter(x => x.opp >= st.minOpp && x.sync?.status !== "synced" && !String(x.classification).startsWith("Not a Lead") && x.match?.strength !== "weak");
  const weak = a.filter(x => x.match?.strength === "weak");
  const last = log[0];
  v.innerHTML = `<section class="hello"><div><h1>Maryland Call Sheet Sync</h1><p>The Call Sheet stays your source of truth. The auditor only adds to it.</p></div></section>
  <div class="syncline glass">
    <div class="sp"><span class="ring ${cnt("failed") ? "bad" : last ? "ok" : "idle"}">${icon(cnt("failed") ? "alert" : "sync")}</span><div><small>Status</small><b>${cnt("failed") ? `${cnt("failed")} failed — retry below` : last ? "Healthy" : "Not synced yet"}</b></div></div>
    <div class="sp"><div><small>Last synchronization</small><b>${last ? esc(when(last.at)) : "—"}</b></div></div>
    <div class="sp"><label class="switch"><input type="checkbox" id="s-auto" ${st.autoSync ? "checked" : ""}>Automatic sync</label></div>
  </div>
  <div class="metrics">${[["Synced", cnt("synced")], ["Waiting to sync (qualified)", pending.length], ["Failed", cnt("failed")], ["Re-audited, needs re-sync", cnt("outdated")], ["Possible duplicates to check", weak.length], ["Existing leads matched", a.filter(x => x.match?.strength === "strong").length]].map(([t, n]) => `<div class="metric glass"><small>${t}</small><b>${n}</b></div>`).join("")}</div>
  <div class="card glass"><div class="card-head"><h2>${icon("sync")}Sync controls</h2></div>
    <div class="row"><button class="btn primary" id="s-all" ${pending.length ? "" : "disabled"}>${icon("phone")}Sync ${pending.length} qualified lead${pending.length === 1 ? "" : "s"}</button>
      <button class="btn" id="s-retry" ${cnt("failed") + cnt("outdated") ? "" : "disabled"}>${icon("sync")}Retry failed / re-sync updated</button>
      <a class="btn" href="/" target="_blank" rel="noopener">${icon("ext")}Open Call Sheet</a></div>
    <p class="small muted">How it works: a business that's already in the Call Sheet (matched by phone, website domain, or name plus address) gets an audit badge on its existing card. Its notes and call history aren't touched. New businesses go to the Call Sheet's <b>Website leads</b> tab. Syncing again updates the same lead and never creates a duplicate.</p>
  </div>
  ${weak.length ? `<div class="card glass"><div class="card-head"><h2>${icon("alert")}Needs verification</h2><span class="muted small">possible duplicates: open the report, then sync by hand if it's a different business</span></div><div class="list">${weak.map(x => `<a class="rec" style="text-decoration:none;display:block" href="#/report/${esc(x.id)}"><b>${esc(x.name)}</b><p>Looks like “${esc(x.match.name)}” in the Call Sheet (${esc(x.match.by)})</p></a>`).join("")}</div></div>` : ""}
  <div class="card glass"><div class="card-head"><h2>${icon("history")}Sync log</h2></div>
    ${log.length ? `<div class="tablewrap"><table style="min-width:640px"><thead><tr><th>When</th><th>Business</th><th>Result</th><th>Details</th></tr></thead><tbody>${log.slice(0, 100).map(l => `<tr data-id="${esc(l.id)}"><td class="small">${esc(when(l.at))}</td><td>${esc(l.name)}</td><td><span class="chip ${l.result === "synced" ? "good" : "vpoor"}">${esc(l.result)}</span></td><td class="small">${esc(l.action || l.error || "")}${l.target ? ` <span class="muted">(${esc(l.target)})</span>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Nothing synced yet.</p>`}
  </div>`;
  $("s-auto").onchange = async e => { try { S.status.settings = (await post("settings", { autoSync: e.target.checked })).settings; toast(e.target.checked ? "Automatic sync on" : "Automatic sync off"); } catch (err) { toast(err.message); } };
  const run = async body => { try { const r = await post("sync", body); toast(`${r.synced} synced, ${r.skipped} skipped, ${r.failed} failed`); go(); } catch (e) { toast(e.message); } };
  $("s-all").onclick = () => run({ qualified: true });
  $("s-retry").onclick = () => run({ failed: true });
  v.querySelectorAll("tr[data-id]").forEach(tr => tr.onclick = () => location.hash = "#/report/" + tr.dataset.id);
};

/* ---------------- History ---------------- */
VIEWS.history = async v => {
  const [{ history }, { jobs }] = await Promise.all([get("history"), get("jobs")]);
  v.innerHTML = `<section class="hello"><div><h1>Audit History</h1><p>Every audit run and batch, newest first.</p></div></section>
  <div class="card glass"><div class="card-head"><h2>${icon("history")}Audit runs</h2><span class="muted small">${history.length} runs</span></div>
    ${history.length ? `<div class="tablewrap"><table style="min-width:760px"><thead><tr><th>When</th><th>Business</th><th>Category</th><th>Result</th><th>Website</th><th>Opportunity</th><th>Took</th></tr></thead><tbody>${history.map(h => `<tr data-id="${esc(h.id)}"><td class="small">${esc(when(h.at))}</td><td>${esc(h.name)}</td><td class="small">${esc(h.category)}</td><td>${esc(STATUS_TEXT[h.status] || h.status)}</td><td><span class="num-pill np-${qClass(h.quality)}">${h.quality ?? "—"}</span></td><td><span class="num-pill np-opp">${h.opp}</span></td><td class="small">${h.ms ? Math.round(h.ms / 1000) + "s" : ""}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No audits yet.</p>`}
  </div>
  <div class="card glass"><div class="card-head"><h2>${icon("compass")}Batches</h2></div>
    ${jobs.length ? `<div class="list">${jobs.map(j => `<div class="rec"><b>${esc(j.params.label)} <span class="chip">${esc(j.state)}</span></b><p>${esc(when(j.createdAt))} · ${j.counts.discovered} discovered · ${j.counts.audited} audited · ${j.counts.highOpp} high-opportunity · ${j.counts.synced} synced${j.counts.failed ? ` · ${j.counts.failed} failed` : ""}</p></div>`).join("")}</div>` : `<p class="muted">No batches yet.</p>`}
  </div>`;
  v.querySelectorAll("tr[data-id]").forEach(tr => tr.onclick = () => location.hash = "#/report/" + tr.dataset.id);
};

/* ---------------- Settings ---------------- */
VIEWS.settings = async v => {
  await loadStatus();
  const s = S.status.settings, sv = S.status.services;
  const svc = (ok, name, desc, env, optional) => `<div class="svc-row"><span class="dot ${ok ? "" : optional ? "warn" : "bad"}"></span><div><b>${name}</b><small>${desc}</small></div><span class="chip ${ok ? "good" : optional ? "" : "vpoor"}">${ok ? "Connected" : optional ? "Optional" : "Missing"}</span>${!ok ? `<small style="grid-column:2/-1">Add <code>${env}</code> in Vercel → Settings → Environment Variables, then redeploy.</small>` : ""}</div>`;
  v.innerHTML = `<section class="hello"><div><h1>Settings</h1><p>Shared by everyone who signs in with the team password.</p></div></section>
  <div class="card glass"><div class="card-head"><h2>${icon("gear")}Preferences</h2></div>
    <div class="form">
      <label class="fld">Name in greeting<input id="s-name" value="${esc(s.name)}" maxlength="40"></label>
      <label class="fld">Caller name in scripts <span class="hint">used in cold-call openers and emails</span><input id="s-caller" value="${esc(s.callerName || "")}" placeholder="${esc(s.name)}" maxlength="60"></label>
      <label class="fld">Minimum opportunity for high-priority<input id="s-min" type="number" min="0" max="100" value="${s.minOpp}"></label>
      <label class="fld">Links checked per site <span class="hint">0–30; kept low to be gentle</span><input id="s-links" type="number" min="0" max="30" value="${s.linkChecks}"></label>
      <div class="fld">Sync<label class="switch"><input type="checkbox" id="s-auto2" ${s.autoSync ? "checked" : ""}>Sync qualified leads automatically</label><label class="switch"><input type="checkbox" id="s-nows" ${s.syncNoWebsite ? "checked" : ""}>Include businesses with no website</label></div>
    </div>
    <div class="row" style="margin-top:16px"><button class="btn primary" id="s-save">Save settings</button></div>
  </div>
  <div class="card glass"><div class="card-head"><h2>${icon("globe")}Connections</h2><span class="muted small">Keys stay on the server. This page only sees whether each one is set.</span></div>
    <div class="svc">
      ${svc(!!sv.storage, "Call Sheet database (Upstash Redis)", "Same database as the Call Sheet", "KV_REST_API_URL / KV_REST_API_TOKEN")}
      ${svc(!!sv.browser, "Browser for website visits", sv.browser ? `Mode: ${esc(sv.browser)}` : "Real Chromium that renders each site, takes screenshots and checks layout", "BROWSERLESS_TOKEN")}
      ${svc(sv.pagespeedKey, "Google PageSpeed Insights", "Lighthouse performance, SEO and accessibility scores (the free shared quota is often used up)", "GOOGLE_PAGESPEED_API_KEY", true)}
      ${svc(sv.places, "Google Places", "Better discovery: phone numbers, websites, ratings and review counts. OpenStreetMap is used without it", "GOOGLE_PLACES_API_KEY", true)}
      ${svc(!!sv.ai, "AI screenshot review (Anthropic)", "Not required: visual scores and cold-call openers are built in. If added, the AI review is blended into the visual score", "ANTHROPIC_API_KEY", true)}
    </div>
  </div>
  <div class="card glass"><div class="card-head"><h2>${icon("chart")}How scoring works</h2></div>
    <p class="small" style="margin-top:0">Website score = Visual Design 20% + User Experience 20% + Mobile 20% + Performance 15% + Business Functionality 15% + SEO 10%. Each category starts at 100 and loses points only for problems measured on the real page, and each deduction is listed in the report. 90+ Excellent, 80–89 Good, 65–79 Average, 45–64 Poor, below 45 Very Poor. Features a business doesn't need aren't penalised (a plumber isn't expected to have online booking).</p>
    <p class="small muted" style="margin-bottom:0">Opportunity score = website problems (45) + missing features this business needs (15) + reputation (20) + activity (10) + value of improvements (10). Chains are cut to 40%, and sites that already score 80+ are capped at 30.</p>
  </div>`;
  $("s-save").onclick = async () => { try { S.status.settings = (await post("settings", { name: $("s-name").value, callerName: $("s-caller").value, minOpp: +$("s-min").value, linkChecks: +$("s-links").value, autoSync: $("s-auto2").checked, syncNoWebsite: $("s-nows").checked })).settings; toast("Settings saved"); loadStatus(); } catch (e) { toast(e.message); } };
};

/* ---------------- header controls ---------------- */
$("g-county").onchange = e => { S.county = e.target.value; ls.set("au.county", S.county); S.filters.county = ""; go(); };
let gq; $("g-q").oninput = e => { clearTimeout(gq); gq = setTimeout(() => { S.q = e.target.value.trim(); if (route !== "audits") location.hash = "#/audits"; else go(); }, 250); };
$("bell").onclick = async e => {
  e.stopPropagation();
  const pop = $("bell-pop");
  if (!pop.hidden) { pop.hidden = true; $("bell").setAttribute("aria-expanded", "false"); return; }
  try {
    const { alerts, seen } = await get("alerts");
    pop.innerHTML = `<h4>Notifications</h4>` + (alerts.length ? alerts.map(a => `<a href="${esc(a.link || "#/overview")}" class="${a.at > seen ? "new" : ""}">${esc(a.text)}<small>${esc(ago(a.at))}</small></a>`).join("") : `<p class="muted small" style="padding:0 8px">No notifications yet.</p>`);
    pop.hidden = false; $("bell").setAttribute("aria-expanded", "true");
    await post("alerts-seen"); $("bell-n").hidden = true;
  } catch {}
};
document.addEventListener("click", e => { const pop = $("bell-pop"); if (!pop.hidden && !pop.contains(e.target)) { pop.hidden = true; $("bell").setAttribute("aria-expanded", "false"); } });

/* ---------------- start ---------------- */
(async () => {
  try {
    await loadStatus();
    await go();
    const { jobs } = await get("jobs"); S.running = jobs.filter(j => j.state === "running").length; renderNav(route);
    if (S.running) startPump();
  } catch (e) { if (e.code !== "auth") $("view").innerHTML = `<div class="card glass empty"><b>Can't reach the server</b>${esc(e.message)}</div>`; }
  setInterval(async () => {
    if (!S.authed || document.visibilityState !== "visible") return;
    try { const changed = await loadStatus(); if (changed && route === "overview") VIEWS.overview($("view")); } catch {}
  }, 20000);
})();
})();
