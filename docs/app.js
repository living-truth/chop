/* Chop: the app. Talks to the food-log server; the server does all the maths. */
{
"use strict";
const $ = (id) => document.getElementById(id);
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : null; };
const r1 = (n) => Math.round(n * 10) / 10;
const fmt = (n, d = 0) => (n == null || !isFinite(n)) ? "–" : Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
const pad = (n) => (n < 10 ? "0" : "") + n;
const todayStr = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
const parseD = (s) => { const a = String(s).slice(0, 10).split("-"); return new Date(+a[0], +a[1] - 1, +a[2]); };
const shortD = (s) => parseD(s).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const wk = (s) => parseD(s).toLocaleDateString(undefined, { weekday: "short" });
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const k in attrs) { const v = attrs[k]; if (v == null || v === false) continue; if (k === "text") e.textContent = v; else if (k === "class") e.className = v; else if (k === "style") e.style.cssText = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? "" : v); }
  for (const c of kids.flat()) { if (c == null || c === false) continue; e.append(typeof c === "string" || typeof c === "number" ? String(c) : c); }
  return e;
}
const icon = (name, style = "duotone") => h("i", { class: `ph-${style} ph-${name}`, "aria-hidden": "true" });
const clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); };
let toastT; function toast(t) { const e = $("toast"); e.textContent = t; e.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove("on"), 2600); }
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

/* ---------- config + auth ---------- */
const CFG = Object.assign({ supabaseUrl: "", anonKey: "" }, window.CHOP_CONFIG || {});
let sb = null, session = null;
function initClient() { if (CFG.supabaseUrl && CFG.anonKey && window.supabase) { sb = window.supabase.createClient(CFG.supabaseUrl, CFG.anonKey); return true; } return false; }
const API = () => CFG.supabaseUrl.replace(/\/+$/, "") + "/functions/v1/food-log";
async function api(path, body) {
  const r = await fetch(API() + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: "Bearer " + (session?.access_token || "") }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: "Bad response (" + r.status + ")" }));
  if (!r.ok || (j && j.error && !j.intent)) { const e = new Error(j?.error || "HTTP " + r.status); e.tried = j?.tried; throw e; }
  return j;
}
const tool = (name, args) => api("/api/tool/" + name, args || {});

/* ---------- state ---------- */
const TABS = ["today", "foods", "trends", "you"];
const S = { tab: TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "today", days: [], foods: [], me: null, move: null, maint: null, showMaint: false, page: 1, desc: true, range: "30", open: {}, fq: "", ff: "all", all: false, pending: null, newToken: null };
const P = () => S.me?.profile || { k: 2500, p: 150, c: 300, f: 70, bone_share: 0.188 };
const totals = (d) => (d.entries || []).length ? d.entries.reduce((t, e) => ({ k: t.k + (+e.k || 0), p: t.p + (+e.p || 0), c: t.c + (+e.c || 0), f: t.f + (+e.f || 0) }), { k: 0, p: 0, c: 0, f: 0 }) : { k: +d.k || 0, p: +d.p || 0, c: +d.c || 0, f: +d.f || 0 };
const targetsOf = (d) => ({ k: +(d.tk ?? P().k), p: +(d.tp ?? P().p), c: +(d.tc ?? P().c), f: +(d.tf ?? P().f) });
const openDay = () => { for (let i = S.days.length - 1; i >= 0; i--) if (!S.days[i].closed) return S.days[i]; return null; };
const weights = () => { const own = S.days.filter((r) => r.weight_start).map((r) => ({ date: String(r.date).slice(0, 10), kg: +r.weight_start })), have = new Set(own.map((w) => w.date)); return [...own, ...(S.health || []).filter((r) => r.weight_kg != null && !have.has(r.date)).map((r) => ({ date: r.date, kg: +r.weight_kg, health: true }))].sort((a, b) => (a.date < b.date ? -1 : 1)); };
const foodById = (id) => S.foods.find((f) => f.id === id) || null;
const rateText = (f) => (f.basis === "unit" ? "per " + (f.unit || "unit") : "per " + fmt(f.per || 100) + "g") + " · " + fmt(f.k) + " kcal · P " + fmt(f.p, 1) + " · C " + fmt(f.c, 1) + " · F " + fmt(f.f, 1);

/* ---------- Apple Health (one shortcut: "Chop Health") ---------- */
const HS = "Chop Health", HKEY = "iPhone Health";
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const AKEY = "Android Health";
// One tap runs Chop Health, then (if added) Chop Health Extras, then comes back here. Automations can't be shared,
// so every in-app sync (Sync now, weigh-in, Connect) chains both through x-callback URLs.
const HX = "Chop Health Extras";
const extrasOn = () => { if (!CFG.healthExtrasUrl) return false; const v = store.get("chop_hx", null); return v === null ? !!S.me?.profile?.health_extras_at : !!v; };
const runShortcut = (text, back = "today") => {
  const home = location.href.split("#")[0] + "#" + back;
  const after = extrasOn() ? "shortcuts://x-callback-url/run-shortcut?name=" + encodeURIComponent(HX) + "&x-success=" + encodeURIComponent(home) + "&x-error=" + encodeURIComponent(home) + "&x-cancel=" + encodeURIComponent(home) : home;
  return "shortcuts://x-callback-url/run-shortcut?name=" + encodeURIComponent(HS) + "&input=text&text=" + encodeURIComponent(text || "{}") + "&x-success=" + encodeURIComponent(after) + "&x-error=" + encodeURIComponent(home);
};
async function connectHealth() {
  try {
    for (const t of (S.me?.tokens || []).filter((t) => t.name === HKEY)) await api("/api/tokens/delete", { id: t.id });
    const r = await withBusy("Preparing Apple Health…", () => api("/api/tokens", { name: HKEY }), "The Shortcuts app opens next");
    location.href = runShortcut(JSON.stringify({ setup_key: r.token }), "you");
  } catch (e) { toast(e.message); }
}
async function reload() {
  const today = await tool("get_today", {}); // opens today's log if the 6 am rollover is due
  const [days, foods, me, hd, acts] = await Promise.all([tool("get_history", { days: 400, entries: true }), tool("search_foods", {}), api("/api/me"), tool("get_health_days", { days: 120 }).catch(() => []), tool("get_activities", { days: 120 }).catch(() => [])]);
  S.acts = (acts || []).map((a) => ({ ...a, date: String(a.date).slice(0, 10) }));
  S.health = (hd || []).map((r) => ({ ...r, date: String(r.date).slice(0, 10) }));
  S.days = days.map((d) => ({ ...d, date: String(d.date).slice(0, 10) })).sort((a, b) => (a.date < b.date ? -1 : 1));
  S.foods = foods; S.move = today.movement; S.me = me; S.maint = null;
  render();
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && sb && S.me) reload().catch(() => {}); });
async function act(fn, ok) { try { await fn(); await reload(); if (ok) toast(ok); } catch (e) { toast(e.message || String(e)); } }

/* ---------- calculator for previews (server recalculates on save) ---------- */
function calc(food, it) {
  let factor, amount, note = "";
  if (food.basis === "unit") { let q = num(it.qty); if (q == null && num(it.grams) != null && food.unit_grams) q = num(it.grams) / food.unit_grams; if (q == null) q = 1; factor = q; amount = fmt(q, q % 1 ? 1 : 0) + " " + (food.unit || "unit") + (q === 1 ? "" : "s"); }
  else { let g = num(it.grams); if (g == null && num(it.qty) != null && food.unit_grams) g = num(it.qty) * food.unit_grams; if (g == null) g = 0; let ed = g;
    if (food.bone_in) { if (it.bone === "none") note = "no bone deducted"; else if (num(it.bone) != null) { ed = g - num(it.bone); note = "minus " + fmt(num(it.bone)) + "g bone"; } else { ed = g * (1 - P().bone_share); note = "minus " + fmt(P().bone_share * 100, 1) + "% bone"; } }
    factor = ed / (food.per || 100); amount = fmt(g, g % 1 ? 1 : 0) + "g"; }
  return { k: r1(food.k * factor), p: r1(food.p * factor), c: r1(food.c * factor), f: r1(food.f * factor), amount, note };
}

/* ---------- food icons ---------- */
const FI = [[/chicken|thigh|drum|turkey|patty/i, "bird", "k"], [/egg/i, "egg", "c"], [/bread|bun|biscuit|munch|cracker|toast/i, "bread", "c"], [/fish|tilapia|sardine|tuna|kenkey/i, "fish", "p"], [/rice|grain|oat|waakye|jollof|beans/i, "grains", "c"], [/cassava|yam|plantain|potato|fries|chips/i, "carrot", "k"],
  [/milk|creamer|milo|shake|protein|whey/i, "coffee", "p"], [/ice cream|pop/i, "ice-cream", "f"], [/choc|sweet|candy|welch|snack|corner/i, "cookie", "f"], [/cheese|gouda|laughing/i, "cheese", "c"], [/stew|shito|sauce|ketchup|pepper/i, "pepper", "k"], [/goat|beef|meat|heart|burger/i, "hamburger", "k"], [/peanut|nut|butter/i, "acorn", "c"], [/drip/i, "drop", "p"], [/fruit|orange|banana|apple/i, "orange", "c"]];
function foodTile(name) { const m = FI.find(([re]) => re.test(name)) || [0, "bowl-food", "p"]; const c = m[2]; return h("div", { class: "tile", style: `background:var(--${c}T);color:var(--${c}2)` }, icon(m[1])); }

/* ---------- rings ---------- */
function rings(t, g) {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 150 150"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${fmt(t.k)} of ${fmt(g.k)} calories, protein ${fmt(t.p)} of ${fmt(g.p)} grams, carbs ${fmt(t.c)} of ${fmt(g.c)}, fat ${fmt(t.f)} of ${fmt(g.f)}`);
  const spec = [["k", 67, 12, t.k / g.k], ["p", 52, 10, t.p / g.p], ["c", 39, 9, t.c / g.c], ["f", 27, 8, t.f / g.f]];
  const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  for (const [key, r, w, frac] of spec) {
    const f = Math.max(0, isFinite(frac) ? frac : 0);
    svg.append(el("circle", { cx: 75, cy: 75, r, fill: "none", stroke: `var(--${key})`, "stroke-opacity": ".2", "stroke-width": w }));
    const lap1 = Math.min(1, f);
    if (lap1 > 0) svg.append(el("circle", { cx: 75, cy: 75, r, fill: "none", stroke: `var(--${key})`, "stroke-width": w, "stroke-linecap": "round", pathLength: 100, "stroke-dasharray": `${(lap1 * 100).toFixed(2)} 100`, transform: "rotate(-90 75 75)" }));
    if (f > 1) svg.append(el("circle", { cx: 75, cy: 75, r, fill: "none", stroke: `var(--${key}2)`, "stroke-width": w, "stroke-linecap": "round", pathLength: 100, "stroke-dasharray": `${(Math.min(1, f - 1) * 100).toFixed(2)} 100`, transform: "rotate(-90 75 75)", style: "filter:drop-shadow(0 0 2px rgba(0,0,0,.35))" }));
  }
  return svg;
}

/* ---------- TODAY ---------- */
function renderToday() {
  const d = openDay(), calm = !!P().calm_mode;
  document.body.classList.toggle("calm", calm);
  $("pre").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  renderWeighCard(d);
  renderHealthCard();
  renderCycle();
  renderRecap();
  const rg = $("rings"), lg = $("legend"), ft = $("hero-foot"); clear(rg); clear(lg); clear(ft);
  if (!d) {
    rg.append(rings({ k: 0, p: 0, c: 0, f: 0 }, { k: 1, p: 1, c: 1, f: 1 }), h("div", { class: "center" }, h("div", { class: "lbl", text: "Weigh in" }), h("div", { class: "lbl", text: "to start" })));
    lg.append(h("div", { style: "font-size:15px;font-weight:600" }, "Good morning"), h("div", { style: "font-size:13px;color:var(--onhero2)" }, "Type your morning weight below, like 76.4, to open today."));
  } else {
    const t = totals(d), g = targetsOf(d), rem = g.k - t.k, above = rem < 0;
    rg.append(rings(t, g), h("div", { class: "center" }, icon(calm ? "sun-horizon" : "fork-knife")));
    lg.append(calm ? h("div", { class: "hnum", style: "font-size:24px", text: "Today so far" }) : h("div", { class: "hnum num", text: fmt(Math.abs(rem)) }), h("div", { class: "hlbl" }, h("i"), calm ? "Calories ring" : above ? "kcal above your " + fmt(g.k) + " goal" : "kcal left of " + fmt(g.k)));
    for (const [k, l, e, gg] of [["p", "Protein", t.p, g.p], ["c", "Carbs", t.c, g.c], ["f", "Fat", t.f, g.f]])
      lg.append(h("div", { class: "lg" }, h("i", { style: `background:var(--${k})` }), h("b", { text: l }), calm ? h("span", { text: Math.round(Math.min(e / gg, 9.99) * 100) + "%" }) : h("span", { class: "num", text: `${fmt(e)} / ${fmt(gg)}g` })));
    const ce = P().ceiling;
    ft.append(d.date !== todayStr() ? h("span", null, "Still open: ", h("b", { text: wk(d.date) + " " + shortD(d.date) })) : h("span", null, d.weight_start ? h("b", { class: "num", text: fmt(d.weight_start, 2) + " kg" }) : "No weigh-in", " this morning"),
      calm || !ce ? h("span") : h("span", { class: "num" }, t.k > g.k ? (t.k <= ce ? h("b", { text: fmt(ce - t.k) }) : h("b", { text: fmt(t.k - ce) })) : "Ceiling ", t.k > g.k ? (t.k <= ce ? " to your ceiling" : " past your ceiling") : h("b", { text: fmt(ce) })));
  }
  // movement
  const m = S.move || {}; $("steps").textContent = m.steps == null ? "–" : fmt(m.steps); $("steps-l").textContent = m.steps == null ? (IS_IOS ? "Sync Apple Health to see steps" : "Add steps, or sync from your phone") : "steps";
  const w = $("workouts"); clear(w);
  (m.workouts || []).forEach((x) => w.append(h("span", { class: "chip" }, icon("barbell"), `${String(x.type).replace("_", " ")} · ${fmt(x.minutes)} min`, x.source === "manual" ? h("button", { "aria-label": "Remove " + x.type, style: "border:0;background:none;padding:0 0 0 4px;color:var(--mut);cursor:pointer", onclick: () => act(() => tool("delete_activity", { id: x.id }), "Removed") }, icon("x", "bold")) : null)));
  $("sync-health").href = runShortcut(null, "today"); $("sync-health").hidden = !IS_IOS; $("add-steps").hidden = IS_IOS; $("sync-health").parentElement.style.gridTemplateColumns = "1fr 1fr";
  // entries
  const en = $("entries"); clear(en);
  if (!d) { $("ecount").textContent = ""; en.append(h("div", { class: "empty" }, icon("sun-horizon"), "Your day starts with a weigh-in.")); return; }
  const list = (d.entries || []).map((e, i) => ({ e, i })).reverse();
  $("ecount").textContent = list.length ? list.length + " item" + (list.length === 1 ? "" : "s") : "";
  if (!list.length) { en.append(h("div", { class: "empty" }, icon("bowl-food"), "Nothing yet. Tell Chop what you ate.")); return; }
  (S.all ? list : list.slice(0, 8)).forEach(({ e, i }) => {
    let nm = e.name || "", det = e.src || ""; if (!det) { const j = nm.indexOf(" ("); if (j > 0) { det = nm.slice(j + 2).replace(/\)$/, ""); nm = nm.slice(0, j); } }
    en.append(h("button", { class: "list-row", onclick: () => entrySheet(e, i) }, foodTile(nm), h("div", null, h("div", { class: "t1", text: nm }), h("div", { class: "t2 num", text: calm ? det : `P ${fmt(e.p)} · C ${fmt(e.c)} · F ${fmt(e.f)}` })), calm ? h("span") : h("div", { class: "v num" }, fmt(e.k), h("small", { text: "kcal" }))));
  });
  if (list.length > 8) en.append(h("button", { class: "btn ghost sm", style: "margin-top:8px;width:100%", text: S.all ? "Show fewer" : "Show all " + list.length, onclick: () => { S.all = !S.all; renderToday(); } }));
}
// First thing on Today when today hasn't started: the morning weigh-in (it closes the previous day and opens today).
function renderWeighCard(d) {
  const box = $("weighcard"); clear(box);
  const today = todayStr(), early = !d || d.date < today; // before 6 am the open day is still yesterday
  if (!early && (d.weight_start || store.get("chop_weigh_skip", "") === today)) { box.hidden = true; return; }
  box.hidden = false;
  const inp = h("input", { id: "wc-kg", type: "text", inputmode: "decimal", placeholder: "e.g. 76.40", "aria-label": "Weight in kg", autocomplete: "off" });
  const go = () => { const kg = num(inp.value); if (kg == null || kg < 25 || kg > 300) { toast("Enter your weight in kg"); return; } weighIn(kg); };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  if (early) box.append(h("div", { class: "sub", text: "Up early" }), h("h2", { text: "Start today with a weigh\u2011in?" }),
    h("div", { class: "sub", text: d ? "Optional. It closes " + wk(d.date) + " " + shortD(d.date) + " now; otherwise a new day starts at 6 am." : "Optional. A new day starts at 6 am either way." }));
  else box.append(h("div", { class: "row between" }, h("div", null, h("div", { class: "sub", text: "Optional" }), h("h2", { text: "Weighed yourself today?" })),
      h("button", { class: "btn ghost sm", text: "Not today", onclick: () => { store.set("chop_weigh_skip", today); renderWeighCard(d); } })),
    h("div", { class: "sub", text: "Each weigh-in, or a smart scale in Apple Health, sharpens your maintenance estimate." }));
  box.append(h("div", { class: "wrow" }, inp, h("button", { class: "btn k", text: "Log", onclick: go })));
}
function renderRecap() {
  const box = $("recap"); clear(box);
  const closed = S.days.filter((d) => d.closed); const last = closed[closed.length - 1];
  const od = openDay();
  if (!last || !od || od.date !== todayStr() || store.get("chop_recap_seen", "") === last.date || last.date < shortAgo(2)) { box.hidden = true; return; }
  const t = totals(last), g = targetsOf(last), est = last.est_out != null ? +last.est_out : null, diff = est != null ? Math.round((t.k - est) / 10) * 10 : null;
  const wch = last.weight_start && od.weight_start ? r1((od.weight_start - last.weight_start) * 100) / 100 : null;
  box.hidden = false;
  box.append(h("div", { class: "row between" }, h("div", null, h("div", { class: "sub", text: (last.date === new Date(Date.parse(todayStr()) - 86400000).toISOString().slice(0, 10) ? "Yesterday · " : "Last logged day · ") + wk(last.date) + " " + shortD(last.date) }), h("h2", { style: "margin-top:2px", text: "How the day closed" })),
    h("button", { class: "icon-btn", "aria-label": "Dismiss", style: "width:36px;height:36px;font-size:17px", onclick: () => { store.set("chop_recap_seen", last.date); renderRecap(); } }, icon("x", "bold"))),
    h("div", { class: "kpi" },
      h("div", null, h("b", { class: "num", text: fmt(t.k) }), h("span", { text: "eaten, goal " + fmt(g.k) })),
      h("div", null, h("b", { class: "num", text: diff == null ? "–" : (diff > 0 ? "+" : "") + fmt(diff) }), h("span", { text: diff == null ? "no estimate yet" : diff >= 0 ? "above est. maintenance" : "below est. maintenance" })),
      h("div", null, h("b", { class: "num", text: wch == null ? "–" : (wch > 0 ? "+" : "") + wch.toFixed(2) }), h("span", { text: "kg overnight" }))),
    est != null ? h("div", { class: "sub", style: "margin-top:10px" }, "Estimated maintenance that day: ", h("b", { class: "num", text: "~" + fmt(est) }), " kcal. One day is noise; the trend is what counts.") : "");
  box.append(h("button", { class: "btn ghost sm", style: "margin-top:10px", onclick: () => daySheet(last.date) }, icon("list-bullets"), "See the whole day"));
}
function shortAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }

/* ---------- composer: read with the AI chain ---------- */
function showThinking(label) { const pv = $("pv"); clear(pv); pv.hidden = false; pv.append(h("div", { class: "think" }, h("div", { class: "dots" }, h("i"), h("i"), h("i")), h("span", { text: label }))); }
function hidePv() { S.pending = null; const pv = $("pv"); clear(pv); pv.hidden = true; }
function showMessage(t, extra) { S.pending = null; const pv = $("pv"); clear(pv); pv.hidden = false; pv.append(h("div", { style: "font-size:16px;font-weight:550", text: t }), extra || null, h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn ghost sm", text: "OK", onclick: hidePv }))); }
const WEIGH = /^\s*(?:weigh(?:-|\s)?in:?\s*|weight:?\s*)?(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kg)?\s*$/i;
function triedNote(tried) { return tried && tried.length ? h("div", { class: "flag", text: tried.map((x) => `${x.provider} (${x.model}) failed: ${String(x.error).slice(0, 80)}`).join("\n") }) : null; }
async function send() {
  const text = $("msg").value.trim(); if (!text) return;
  const wm = text.match(WEIGH); if (wm) { const kg = num(wm[1]); if (kg >= 25 && kg <= 300) { previewWeigh(kg); return; } }
  showThinking("Reading that"); $("send").disabled = true;
  try { const o = await api("/api/parse", { text }); if (o._tried?.length) toast(`Switched to ${o._ai.provider} after ${o._tried.length} failed`); previewParse(o); }
  catch (e) { showMessage(e.message, triedNote(e.tried)); }
  finally { $("send").disabled = false; }
}
function lineFrom(it) {
  let food = it.foodId ? foodById(String(it.foodId)) : null, isNew = false;
  if (!food && it.newFood && typeof it.newFood === "object") { const n = it.newFood; isNew = true;
    food = { id: null, name: String(n.name || "New food"), aliases: Array.isArray(n.aliases) ? n.aliases.map(String) : [], basis: n.basis === "unit" ? "unit" : "g", per: num(n.per) || (n.basis === "unit" ? 1 : 100), unit: n.unit || null, unit_grams: num(n.unit_grams), k: num(n.k) || 0, p: num(n.p) || 0, c: num(n.c) || 0, f: num(n.f) || 0, bone_in: !!n.bone_in, source: String(n.source || "estimate"), conf: ["label", "db", "est"].includes(n.conf) ? n.conf : "est", confidence: "est" }; }
  if (!food) return null;
  return { food, isNew, saveNew: true, grams: num(it.grams), qty: num(it.qty), bone: it.bone ?? "default" };
}
function previewParse(o) {
  const d = openDay(), intent = String(o.intent || "log");
  if (o.ask) return showMessage(String(o.ask));
  if (intent === "question") return showMessage(String(o.reply || "No answer."));
  if (intent === "activity") {
    const acts = (Array.isArray(o.activities) ? o.activities : []).filter((a) => a.type && num(a.minutes));
    if (!acts.length) return showMessage("I couldn't tell the workout and how long it was.");
    S.pending = { type: "activity", acts }; return renderPending();
  }
  if (intent === "rate") { const rs = (Array.isArray(o.rates) ? o.rates : []).map((r) => ({ food: foodById(String(r.id || r.foodId)), r })).filter((x) => x.food); if (!rs.length) return showMessage("I couldn't match that label to a saved food. Add it in Foods."); return previewRates(rs); }
  if (intent === "edit") {
    if (!d) return showMessage("There's no open day to edit.");
    const eds = (Array.isArray(o.edits) ? o.edits : []).filter((x) => d.entries[num(x.index)]); if (!eds.length) return showMessage("I couldn't tell which entry to change.");
    S.pending = { type: "edit", edits: eds }; return renderPending();
  }
  if (intent === "recipe") {
    const ls = (Array.isArray(o.items) ? o.items : []).map(lineFrom).filter(Boolean);
    if (!ls.length) return showMessage("I couldn't find the ingredients. List what went into the pot, with weights.");
    const r = o.recipe || {}, ex = r.id ? foodById(String(r.id)) : null;
    S.pending = { type: "recipe", lines: ls, ai: o._ai, recipe: { name: String(r.name || ex?.name || "My dish"), id: ex?.recipe ? ex.id : null, cooked: num(r.cooked_g), gross: num(r.pot_gross_g), tare: num(r.pot_tare_g) ?? store.get("chop_pot_tare", null), portion: num(r.portion_g) } };
    return renderPending();
  }
  const lines = (Array.isArray(o.items) ? o.items : []).map(lineFrom).filter(Boolean);
  if (intent === "plan") lines.forEach((l) => { if (l.grams == null && l.qty == null) l.solve = true; });
  const drip = num(o.drip_g);
  if (!lines.length && !drip) return showMessage("I couldn't find a food in that. Try adding the amount.");
  if (intent !== "plan" && !d) return showMessage("Today's log isn't open yet. Pull down to refresh and try again.");
  S.pending = { type: intent === "plan" ? "plan" : "log", lines, drip, ai: o._ai }; renderPending();
}
function solveAmount(l, d) { const left = (d ? targetsOf(d).k - totals(d).k : P().k); const one = calc(l.food, l.food.basis === "unit" ? { qty: 1 } : { grams: 100, bone: l.bone }); if (one.k <= 0 || left <= 0) return 0; return l.food.basis === "unit" ? Math.floor(left / one.k) : Math.floor(left / one.k * 100); }
function renderPending() {
  const pv = $("pv"); clear(pv); pv.hidden = false; const d = openDay(), p = S.pending, calm = !!P().calm_mode;
  if (p.type === "activity") {
    pv.append(h("h3", { text: "Log this movement?" }));
    p.acts.forEach((a) => pv.append(h("div", { class: "pvrow" }, h("div", { style: "grid-column:1 / -1" }, h("div", { class: "nm", text: String(a.type) }), h("div", { class: "src", text: `${fmt(num(a.minutes))} min · ${a.intensity || "moderate"}` })))));
    pv.append(h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn k", text: "Log it", onclick: commit }), h("button", { class: "btn ghost", text: "Discard", onclick: hidePv })));
    return;
  }
  if (p.type === "edit") {
    pv.append(h("h3", { text: "Change these entries?" }));
    p.edits.forEach((x) => { const e = d.entries[num(x.index)]; pv.append(h("div", { class: "pvrow" }, h("div", { style: "grid-column:1 / -1" }, h("div", { class: "nm", text: String(e.name).split(" (")[0] }), h("div", { class: "src", text: x.action === "delete" ? "Remove" : "Change to " + (x.grams != null ? x.grams + "g" : x.qty + " units") })))); });
    pv.append(h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn k", text: "Apply", onclick: commit }), h("button", { class: "btn ghost", text: "Discard", onclick: hidePv })));
    return;
  }
  if (p.type === "recipe") return renderRecipe(pv, p);
  const isPlan = p.type === "plan"; pv.append(h("h3", { text: isPlan ? "Just planning, nothing logged yet" : "Check before logging" }));
  const tot = { k: 0, p: 0, c: 0, f: 0 };
  p.lines.forEach((l, idx) => {
    if (l.solve) { if (l.food.basis === "unit") l.qty = solveAmount(l, d); else l.grams = solveAmount(l, d); l.solved = true; l.solve = false; }
    const c = calc(l.food, l); tot.k += c.k; tot.p += c.p; tot.c += c.c; tot.f += c.f;
    const isUnit = l.food.basis === "unit";
    const inp = h("input", { inputmode: "decimal", "aria-label": "Amount for " + l.food.name, value: String(isUnit ? (l.qty ?? 1) : (l.grams ?? "")) });
    inp.addEventListener("change", () => { const v = num(inp.value); if (isUnit) l.qty = v; else { l.grams = v; l.qty = null; } renderPending(); });
    const tag = l.isNew ? h("span", { class: "tag new", text: "New · estimate" }) : h("span", { class: "tag" + (l.food.confidence === "est" ? " est" : ""), text: l.food.confidence === "label" ? "Your label" : l.food.confidence === "est" ? "Saved estimate" : l.food.confidence === "recipe" ? "Your recipe" : "Saved rate" });
    const row = h("div", { class: "pvrow" },
      h("div", null, h("div", { class: "nm", text: l.food.name }), h("div", { class: "src" }, tag, h("span", { text: (c.note ? c.note + " · " : "") + (l.solved ? "fills what's left today" : "") }))),
      h("div", { class: "amt" }, inp, h("span", { text: isUnit ? (l.food.unit || "unit") : "g" })),
      h("div", { class: "mac num" }, calm ? null : h("span", { class: "chip", style: "background:var(--kT);color:var(--k2)", text: fmt(c.k) + " kcal" }), h("span", { class: "chip", style: "background:var(--pT);color:var(--p2)", text: "P " + fmt(c.p, 1) }), h("span", { class: "chip", style: "background:var(--cT);color:var(--c2)", text: "C " + fmt(c.c, 1) }), h("span", { class: "chip", style: "background:var(--fT);color:var(--f2)", text: "F " + fmt(c.f, 1) }),
        h("button", { class: "btn ghost sm", style: "margin-left:auto;min-height:32px", text: "Remove", onclick: () => { p.lines.splice(idx, 1); if (!p.lines.length && !p.drip) hidePv(); else renderPending(); } })));
    if (l.isNew) { const cb = h("input", { type: "checkbox", id: "sv" + idx, style: "width:20px;height:20px;min-height:0" }); cb.checked = l.saveNew; cb.addEventListener("change", () => { l.saveNew = cb.checked; }); row.append(h("label", { for: "sv" + idx, class: "sub", style: "grid-column:1 / -1;display:flex;gap:8px;align-items:center" }, cb, "Save to my foods (" + l.food.source + ")")); }
    pv.append(row);
  });
  if (p.drip) { tot.k -= 9 * p.drip; tot.f -= p.drip; pv.append(h("div", { class: "pvrow" }, h("div", { style: "grid-column:1 / -1" }, h("div", { class: "nm", text: "Rendered drip" }), h("div", { class: "src", text: fmt(p.drip, 1) + "g fat not eaten" })))); }
  if (!calm) { const t = d ? totals(d) : { k: 0 }, g = d ? targetsOf(d) : P(), after = t.k + tot.k;
    pv.append(h("div", { class: "pvtot num" }, h("b", { text: "Adds " + fmt(tot.k) + " kcal" }), h("div", { class: "sub", text: "Day would be " + fmt(after) + " of " + fmt(g.k) + (after > g.k ? " (" + fmt(after - g.k) + " above goal)" : " (" + fmt(g.k - after) + " left)") }))); }
  if (p.lines.some((l) => l.isNew)) pv.append(h("div", { class: "flag", text: "New foods use the AI's estimate. A label photo makes them exact." }));
  if (p.ai) pv.append(h("div", { class: "sub", style: "margin-top:8px", text: "Read by " + p.ai.provider + " · " + p.ai.model }));
  const n = p.lines.length + (p.drip ? 1 : 0);
  pv.append(h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn k", text: isPlan ? "Log these" : "Log " + n + " item" + (n === 1 ? "" : "s"), onclick: commit }), h("button", { class: "btn ghost", text: "Discard", onclick: hidePv })));
}
async function commit() {
  const p = S.pending; if (!p) return;
  await act(async () => {
    if (p.type === "activity") { for (const a of p.acts) await tool("log_activity", { type: a.type, minutes: num(a.minutes), intensity: a.intensity || "moderate" }); }
    else if (p.type === "edit") { for (const x of p.edits.slice().sort((a, b) => num(b.index) - num(a.index))) await tool("edit_entry", { index: num(x.index), action: x.action === "delete" ? "delete" : "set_amount", grams: x.grams, qty: x.qty, foodId: x.foodId }); }
    else {
      const items = [];
      for (const l of p.lines) {
        if (l.isNew && l.saveNew) { const f = l.food; const r = await tool("save_food", { name: f.name, aliases: f.aliases, basis: f.basis, per: f.per, unit: f.unit, unit_grams: f.unit_grams, k: f.k, p: f.p, c: f.c, f: f.f, bone_in: f.bone_in, source: f.source, conf: f.conf || "est" }); items.push({ foodId: r.created, grams: l.grams, qty: l.qty, bone: l.bone }); }
        else if (l.isNew) { const c = calc(l.food, l); await tool("add_custom_entry", { name: l.food.name + " " + c.amount, k: c.k, p: c.p, c: c.c, f: c.f, source: l.food.source }); }
        else items.push({ foodId: l.food.id, grams: l.grams, qty: l.qty, bone: l.bone });
      }
      if (items.length || p.drip) await tool("log_food", { items, drip_g: p.drip || undefined });
    }
    hidePv(); $("msg").value = "";
  }, "Logged");
}
function previewWeigh(kg) {
  const od = openDay(), today = todayStr(), pv = $("pv"); clear(pv); pv.hidden = false;
  pv.append(h("h3", { text: "Log " + fmt(kg, 2) + " kg?" }), h("div", { class: "sub", text: od && od.date !== today ? "This closes " + wk(od.date) + " " + shortD(od.date) + " and opens today." : od ? "This sets today's starting weight." : "This opens today." }),
    h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn k", text: "Log weigh-in", onclick: () => weighIn(kg) }), h("button", { class: "btn ghost", text: "Discard", onclick: hidePv })));
}
async function weighIn(kg) {
  try {
    const r = await withBusy("Logging your weigh-in…", () => tool("weigh_in", { kg })); hidePv(); $("msg").value = ""; $("w-kg").value = ""; await reload();
    const cd = r.closed_day; const payload = { weight_kg: kg }; if (cd) Object.assign(payload, { kcal: cd.eaten.k, protein: cd.eaten.p, carbs: cd.eaten.c, fat: cd.eaten.f, date: cd.date });
    if (/iPhone|iPad/.test(navigator.userAgent)) { const pv = $("pv"); clear(pv); pv.hidden = false; pv.append(h("div", { class: "row between" }, h("div", null, h("b", { text: "Weigh-in logged" }), h("div", { class: "sub", text: "Send it" + (cd ? " and yesterday's food" : "") + " to Apple Health now, or let tonight's automatic sync do it." })), h("a", { class: "btn ghost sm", style: "text-decoration:none", href: runShortcut(null, "today"), onclick: () => setTimeout(hidePv, 500) }, icon("heartbeat"), "Save"))); }
    else toast("Weigh-in logged");
  } catch (e) { toast(e.message); }
}

/* ---------- label photos and rate changes ---------- */
const fileToB64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(file); });
async function onPhoto(file) {
  if (!file) return; showThinking("Reading the label");
  try {
    const o = await api("/api/label", { image: await fileToB64(file), mime: file.type || "image/jpeg", note: $("msg").value.trim() });
    if (!o || o.readable === false) return showMessage("I couldn't read that label. Try a sharper photo of the nutrition panel.");
    const r = { basis: o.basis === "unit" ? "unit" : "g", per: num(o.per) || 100, k: num(o.k), p: num(o.p), c: num(o.c), f: num(o.f) };
    const food = o.id ? foodById(String(o.id)) : null;
    if (food) previewRates([{ food, r }], o.note);
    else { hidePv(); foodSheet({ id: null, name: String(o.name || ""), aliases: [], basis: r.basis, per: r.per, k: r.k, p: r.p, c: r.c, f: r.f, bone_in: false, source: "label photo " + todayStr(), confidence: "label" }, "New food from the label. Check the numbers, then save."); }
  } catch (e) { showMessage(e.message, triedNote(e.tried)); }
  finally { $("photo").value = ""; }
}
function previewRates(list, note) {
  const pv = $("pv"); clear(pv); pv.hidden = false; pv.append(h("h3", { text: "Update " + (list.length === 1 ? "this rate" : "these rates") + "?" }));
  list.forEach(({ food, r }) => { const nf = { ...food, basis: r.basis || food.basis, per: num(r.per) || food.per, k: num(r.k) ?? food.k, p: num(r.p) ?? food.p, c: num(r.c) ?? food.c, f: num(r.f) ?? food.f }; r._nf = nf;
    pv.append(h("div", { class: "pvrow" }, h("div", { style: "grid-column:1 / -1" }, h("div", { class: "nm", text: food.name }), h("div", { class: "src", text: "Was " + rateText(food) }), h("div", { class: "src", style: "color:var(--ink);font-weight:600", text: "New " + rateText(nf) })))); });
  if (note) pv.append(h("div", { class: "flag", text: String(note) }));
  pv.append(h("div", { class: "sub", style: "margin-top:8px", text: "Applies from today. Logged days keep their numbers; the old rate stays in the food's history." }),
    h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn k", text: "Update", onclick: () => act(async () => { for (const { food, r } of list) { const n = r._nf; await tool("save_food", { id: food.id, name: food.name, basis: n.basis, per: n.per, k: n.k, p: n.p, c: n.c, f: n.f, source: "label " + todayStr(), conf: "label" }); } hidePv(); $("msg").value = ""; }, "Rate updated") }), h("button", { class: "btn ghost", text: "Discard", onclick: hidePv })));
}

/* ---------- sheets ---------- */
let lastFocus = null;
function openSheet(title, ...content) { const s = $("sheet"); clear(s); lastFocus = document.activeElement; s.append(h("div", { class: "grab" }), h("div", { class: "row between", style: "margin-bottom:14px" }, h("h2", { id: "sheet-h", style: "font-size:20px;margin:0", text: title }), h("button", { class: "icon-btn", "aria-label": "Close", style: "width:36px;height:36px;font-size:17px", onclick: closeSheet }, icon("x", "bold"))), ...content); $("scrim").classList.add("on"); s.classList.add("on"); setTimeout(() => { const f = s.querySelector("input,select,textarea"); if (f) f.focus(); }, 320); }
function closeSheet() { $("scrim").classList.remove("on"); $("sheet").classList.remove("on"); if (lastFocus?.focus) lastFocus.focus(); }
const fld = (id, l, v, attrs) => h("div", null, h("label", { class: "f", for: id, text: l }), h("input", { id, value: v == null ? "" : String(v), ...(attrs || {}) }));
function entrySheet(e, i) {
  const food = e.foodId ? foodById(e.foodId) : null;
  const amt = h("input", { id: "ed-amt", inputmode: "decimal", value: String(e.grams ?? e.qty ?? "") });
  openSheet(String(e.name).split(" (")[0],
    h("div", { class: "row wrap", style: "gap:6px;margin-bottom:12px" }, ...[["k", fmt(e.k) + " kcal"], ["p", "P " + fmt(e.p, 1)], ["c", "C " + fmt(e.c, 1)], ["f", "F " + fmt(e.f, 1)]].map(([k, t]) => h("span", { class: "chip", style: `background:var(--${k}T);color:var(--${k}2)`, text: t }))),
    e.src ? h("div", { class: "sub", style: "margin-bottom:14px", text: e.src }) : null,
    food ? h("div", null, h("label", { class: "f", for: "ed-amt", text: food.basis === "unit" ? "Count" : "Grams" }), amt) : null,
    h("div", { class: "row", style: "margin-top:16px" },
      food ? h("button", { class: "btn k", text: "Save amount", onclick: () => { const v = num(amt.value); if (v == null) return; closeSheet(); act(() => tool("edit_entry", { index: i, action: "set_amount", grams: food.basis === "unit" ? null : v, qty: food.basis === "unit" ? v : null, foodId: food.id }), "Updated"); } }) : null,
      h("button", { class: "btn ghost", onclick: () => { closeSheet(); act(() => tool("edit_entry", { index: i, action: "delete" }), "Removed"); } }, icon("trash"), "Delete")));
}
function manualSheet() {
  openSheet("Add manually", fld("m-n", "Food and amount", "", { placeholder: "391g loaded fries" }),
    h("div", { class: "g4", style: "margin-top:10px" }, fld("m-k", "kcal", "", { inputmode: "decimal" }), fld("m-p", "Protein", "", { inputmode: "decimal" }), fld("m-c", "Carbs", "", { inputmode: "decimal" }), fld("m-f", "Fat", "", { inputmode: "decimal" })),
    h("div", { class: "sub", id: "m-note", style: "margin-top:8px" }),
    h("button", { class: "btn k", style: "margin-top:12px;width:100%", text: "Add entry", onclick: () => { const n = $("m-n").value.trim(), k = num($("m-k").value); if (!openDay()) { $("m-note").textContent = "Log your morning weight first."; return; } if (!n || k == null) { $("m-note").textContent = "Add a name and calories."; return; } const a = { name: n, k, p: num($("m-p").value) || 0, c: num($("m-c").value) || 0, f: num($("m-f").value) || 0, source: "manual" }; closeSheet(); act(() => tool("add_custom_entry", a), "Added"); } }));
}
const WTYPES = ["strength", "running", "walking", "swimming", "football", "cycling", "hiit", "circuit", "boxing", "basketball", "rowing", "jump_rope", "yoga", "dance", "hiking", "stairs", "other"];
function workoutSheet() {
  const ty = h("select", { id: "w-type" }, ...WTYPES.map((t) => h("option", { value: t, text: t.replace("_", " ").replace(/^./, (c) => c.toUpperCase()) })));
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Intensity" }, ...["light", "moderate", "vigorous"].map((x) => h("button", { type: "button", "data-i": x, "aria-pressed": x === "moderate" ? "true" : "false", text: x[0].toUpperCase() + x.slice(1) })));
  seg.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); });
  openSheet("Log a workout", h("div", { style: "display:grid;gap:12px" }, h("div", null, h("label", { class: "f", for: "w-type", text: "Activity" }), ty), fld("w-min", "Minutes", "", { inputmode: "numeric", placeholder: "45" }), h("div", null, h("div", { class: "f", text: "Effort" }), seg),
    h("div", { class: "sub", text: "Use this for anything your phone can't see, like swimming or football. It shows as movement, never as calories." }),
    h("button", { class: "btn k", text: "Log workout", onclick: () => { const m = num($("w-min").value); if (!m) return; const i = seg.querySelector("[aria-pressed=true]").dataset.i; closeSheet(); act(() => tool("log_activity", { type: ty.value, minutes: m, intensity: i }), "Workout logged"); } })));
}

/* ---------- FOODS ---------- */
function renderFoods() {
  const box = $("flist"); clear(box); const q = S.fq.toLowerCase();
  const list = S.foods.filter((f) => (S.ff === "all" || f.confidence === S.ff) && (!q || f.name.toLowerCase().includes(q) || (f.aliases || []).some((a) => a.toLowerCase().includes(q)))).sort((a, b) => a.name.localeCompare(b.name));
  if (!list.length) { box.append(h("div", { class: "empty" }, icon("bowl-food"), S.foods.length ? "No match." : "No saved foods yet.")); return; }
  list.forEach((f) => box.append(h("button", { class: "list-row", onclick: () => foodSheet(f) }, foodTile(f.name), h("div", null, h("div", { class: "t1", text: f.name }), h("div", { class: "t2 num", text: rateText(f) })), h("span", { class: "tag" + (f.confidence === "est" ? " est" : ""), text: f.confidence === "label" ? "Label" : f.confidence === "est" ? "Est." : f.confidence === "recipe" ? "Recipe" : "Data" }))));
}
function foodSheet(f, msg) {
  const isNew = !f.id;
  const basis = h("select", { id: "e-basis" }, h("option", { value: "g", text: "Per grams" }), h("option", { value: "unit", text: "Per unit (piece, bag, patty)" })); basis.value = f.basis || "g";
  const bone = h("input", { type: "checkbox", id: "e-bone" }); bone.checked = !!f.bone_in;
  const rec = f.recipe ? h("div", { class: "flag", style: "margin:0 0 12px", text: `Your recipe: ${fmt(f.recipe.cooked_g)} g cooked from ${(f.recipe.ingredients || []).join(", ")}${f.recipe.made ? " (" + shortD(f.recipe.made) + ")" : ""}. Cooked it again? Use Cook a batch with the same name and the rate updates.` }) : null;
  openSheet(isNew ? "New food" : "Edit food", msg ? h("div", { class: "flag", style: "margin:0 0 12px", text: msg }) : rec,
    h("div", { style: "display:grid;gap:12px" }, fld("e-name", "Name", f.name), fld("e-al", "Other names, comma separated", (f.aliases || []).join(", ")),
      h("div", { class: "g2" }, h("div", null, h("label", { class: "f", for: "e-basis", text: "Rate is" }), basis), fld("e-per", "Per g (or 1 unit)", f.per ?? 100, { inputmode: "decimal" })),
      h("div", { class: "g2" }, fld("e-unit", "Unit name", f.unit), fld("e-ug", "Grams per unit", f.unit_grams, { inputmode: "decimal" })),
      h("div", { class: "g4" }, fld("e-k", "kcal", f.k, { inputmode: "decimal" }), fld("e-p", "Protein", f.p, { inputmode: "decimal" }), fld("e-c", "Carbs", f.c, { inputmode: "decimal" }), fld("e-f", "Fat", f.f, { inputmode: "decimal" })),
      fld("e-src", "Source", f.source),
      h("label", { class: "row", style: "justify-content:space-between" }, h("span", { text: "Weighed with bone (deduct bone share)" }), h("span", { class: "switch" }, bone, h("span")))),
    !isNew && f.history && f.history.length ? h("div", { class: "sub", style: "margin-top:14px;display:grid;gap:4px" }, h("b", { style: "color:var(--ink)", text: "Earlier rates" }), ...f.history.slice().reverse().map((x) => h("div", { class: "num", text: "Until " + shortD(x.until) + ": " + rateText(x) }))) : null,
    h("div", { class: "row", style: "margin-top:16px" },
      h("button", { class: "btn k", text: "Save", onclick: () => { const v = { name: $("e-name").value.trim(), aliases: $("e-al").value.split(",").map((x) => x.trim()).filter(Boolean), basis: basis.value, per: num($("e-per").value) || (basis.value === "unit" ? 1 : 100), unit: $("e-unit").value.trim() || null, unit_grams: num($("e-ug").value), k: num($("e-k").value), p: num($("e-p").value) || 0, c: num($("e-c").value) || 0, f: num($("e-f").value) || 0, source: $("e-src").value.trim(), bone_in: bone.checked, conf: f.confidence || "label" }; if (!v.name || v.k == null) return; closeSheet(); act(() => tool("save_food", isNew ? v : { id: f.id, ...v }), "Saved"); } }),
      !isNew ? h("button", { class: "btn ghost", onclick: () => { closeSheet(); act(() => tool("delete_food", { id: f.id }), "Deleted"); } }, icon("trash"), "Delete") : null));
}

/* ---------- TRENDS ---------- */
function renderTrends() {
  const w = weights(), dl = $("w-delta");
  if (!w.length) { $("w-big").textContent = "–"; dl.hidden = true; }
  else { const last = w[w.length - 1], prev = w[w.length - 2]; $("w-big").textContent = last.kg.toFixed(2); if (prev) { const ch = last.kg - prev.kg; dl.hidden = false; dl.textContent = (ch > 0 ? "+" : "") + ch.toFixed(2) + " since " + shortD(prev.date); } else dl.hidden = true; }
  chart(w); renderMaint(); renderDays();
}
function chart(all) {
  const box = $("chart"); clear(box); const w = S.range === "all" ? all : all.slice(-(+S.range));
  if (w.length < 2) { box.append(h("div", { class: "empty" }, icon("chart-line-up"), "A few morning weigh-ins draw your trend.")); return; }
  const W = Math.max(300, box.clientWidth || 360), H = 190, L = 34, R = 8, T = 12, B = 24, NS = "http://www.w3.org/2000/svg";
  const vals = w.map((x) => x.kg), avg = w.map((x, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - 6); j <= i; j++) { s += w[j].kg; n++; } return s / n; });
  const lo = Math.min(...vals), hi = Math.max(...vals), pd = Math.max(.25, (hi - lo) * .15), mn = lo - pd, mx = hi + pd;
  const X = (i) => L + (W - L - R) * (i / (w.length - 1)), Y = (v) => T + (H - T - B) * (1 - (v - mn) / (mx - mn));
  const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Morning weight trend, latest " + vals[vals.length - 1].toFixed(2) + " kg" });
  const defs = el("defs", {}); const gr = el("linearGradient", { id: "wg", x1: 0, x2: 0, y1: 0, y2: 1 }); const cs = getComputedStyle(document.documentElement), C1 = cs.getPropertyValue("--chart").trim() || "#7FAE45", C2 = cs.getPropertyValue("--chart2").trim() || "#94703C"; gr.append(el("stop", { offset: "0%", "stop-color": C1, "stop-opacity": ".3" }), el("stop", { offset: "100%", "stop-color": C1, "stop-opacity": "0" })); defs.append(gr); svg.append(defs);
  [lo, (lo + hi) / 2, hi].forEach((v) => { const y = Y(v); svg.append(el("line", { x1: L, x2: W - R, y1: y, y2: y, stroke: "currentColor", "stroke-opacity": ".08" })); const t = el("text", { x: L - 6, y: y + 4, "text-anchor": "end" }); t.textContent = v.toFixed(1); svg.append(t); });
  const step = Math.max(1, Math.ceil(w.length / 5)); w.forEach((p, i) => { if ((i % step === 0 && X(w.length - 1) - X(i) > 52) || i === w.length - 1) { const t = el("text", { x: X(i), y: H - 6, "text-anchor": i === 0 ? "start" : i === w.length - 1 ? "end" : "middle" }); t.textContent = shortD(p.date); svg.append(t); } });
  const smooth = (pts) => pts.map((p, i) => i ? `C${(pts[i - 1][0] + p[0]) / 2},${pts[i - 1][1]} ${(pts[i - 1][0] + p[0]) / 2},${p[1]} ${p[0]},${p[1]}` : `M${p[0]},${p[1]}`).join(" ");
  const pts = w.map((p, i) => [X(i), Y(p.kg)]), apts = avg.map((v, i) => [X(i), Y(v)]);
  svg.append(el("path", { d: smooth(apts) + ` L${X(w.length - 1)},${H - B} L${X(0)},${H - B} Z`, fill: "url(#wg)" }));
  svg.append(el("path", { d: smooth(apts), fill: "none", stroke: C1, "stroke-width": 3, "stroke-linecap": "round" }));
  pts.forEach(([x, y], i) => { const last = i === pts.length - 1; const c = el("circle", { cx: x, cy: y, r: last ? 5.5 : 3, fill: last ? C1 : "var(--card)", stroke: last ? "var(--card)" : C2, "stroke-width": last ? 3 : 1.5 }); const t = document.createElementNS(NS, "title"); t.textContent = shortD(w[i].date) + ": " + w[i].kg.toFixed(2) + " kg"; c.append(t); svg.append(c); });
  box.append(svg, h("div", { class: "sub", style: "margin-top:6px", text: "Line: 7-day average · dots: each morning" }));
}
function renderMaint() {
  const box = $("maint"); clear(box);
  box.append(h("div", { class: "row between" }, h("div", null, h("div", { class: "sub", text: "Maintenance" }), h("h2", { style: "color:var(--onhero);margin-top:2px", text: "Your estimate" })), h("div", { class: "tile" }, icon("flame"))));
  if (!S.showMaint) { box.append(h("p", { class: "sub", style: "margin:10px 0 12px", text: "Built from what you log, your weigh-ins, steps and workouts. Kept tucked away until you want it." }), h("button", { class: "btn k sm", onclick: async () => { S.showMaint = true; renderMaint(); } }, icon("eye"), "Show my estimate")); return; }
  if (!S.maint) { box.append(h("div", { class: "think", style: "color:var(--onhero2);margin-top:12px" }, h("div", { class: "dots" }, h("i"), h("i"), h("i")), "Working it out")); tool("get_maintenance", {}).then((m) => { S.maint = m; renderMaint(); }).catch((e) => toast(e.message)); return; }
  const m = S.maint;
  box.append(h("div", { class: "reveal" }, h("div", { class: "row", style: "align-items:baseline;gap:8px" }, h("span", { class: "num", style: "font-size:40px;font-weight:750;letter-spacing:-.03em", text: "~" + fmt(m.maintenance_typical_day) }), h("span", { class: "sub", text: "kcal on a typical day" })),
    h("div", { class: "sub num", text: `Likely between ${fmt(m.range[0])} and ${fmt(m.range[1])} · confidence ${m.confidence}` }),
    h("div", { class: "sub num", style: "margin-top:4px", text: `Today, with your movement: ~${fmt(m.estimate_for_date.kcal)}` }),
    m.profile_missing ? h("div", { class: "flag", text: m.profile_missing }) : null));
  const closed = S.days.filter((d) => d.closed && d.est_out != null).slice(-10);
  if (closed.length) {
    box.append(h("div", { class: "sub", style: "margin:16px 0 6px;font-weight:600;color:var(--onhero)", text: "How each day closed" }));
    const maxD = Math.max(300, ...closed.map((d) => Math.abs(totals(d).k - d.est_out)));
    closed.slice().reverse().forEach((d) => { const diff = Math.round((totals(d).k - d.est_out) / 10) * 10, wpct = Math.min(50, Math.abs(diff) / maxD * 50);
      box.append(h("div", { class: "bal" }, h("span", { text: wk(d.date) + " " + shortD(d.date).split(" ").pop() }), h("div", { class: "bar" }, h("span", { class: "mid" }), h("i", { style: diff >= 0 ? `left:50%;width:${wpct}%;background:var(--c)` : `right:50%;width:${wpct}%;background:var(--p)` })), h("span", { class: "num", style: "text-align:right", text: (diff > 0 ? "+" : "") + fmt(diff) }))); });
  }
  box.append(h("details", { style: "margin-top:12px" }, h("summary", { class: "sub", style: "cursor:pointer", text: "How it's worked out" }), h("p", { class: "sub", style: "margin:8px 0 0", text: m.method })),
    h("button", { class: "btn sm", style: "margin-top:12px;background:rgba(255,246,234,.12)", onclick: () => { S.showMaint = false; renderMaint(); } }, icon("eye-slash"), "Hide"));
}
function renderDays() {
  const box = $("days"), pg = $("pager"); clear(box); clear(pg);
  const list = S.days.slice(); if (S.desc) list.reverse();
  const PAGE = 8, pages = Math.max(1, Math.ceil(list.length / PAGE)); S.page = Math.min(Math.max(1, S.page), pages);
  if (!list.length) { box.append(h("div", { class: "empty" }, icon("calendar-blank"), "No days yet.")); return; }
  list.slice((S.page - 1) * PAGE, S.page * PAGE).forEach((d) => {
    const t = totals(d), g = targetsOf(d), open = !!S.open[d.date];
    const mini = h("div", { class: "mini" }); [["k", t.k, g.k], ["p", t.p, g.p], ["c", t.c, g.c], ["f", t.f, g.f]].forEach(([k, a, b]) => mini.append(h("span", null, h("i", { style: `width:${Math.min(100, b ? a / b * 100 : 0)}%;background:var(--${k})` }))));
    const bal = d.est_out != null ? Math.round((t.k - d.est_out) / 10) * 10 : null;
    const el = h("div", { class: "day" }, h("button", { "aria-label": "Open " + longD(d.date), onclick: () => daySheet(d.date) },
      h("div", { class: "dt" }, wk(d.date) + " " + shortD(d.date).split(" ").pop(), h("small", { text: !d.closed ? "open" : d.weight_start ? fmt(d.weight_start, 2) + " kg" : ((S.health || []).find((r) => r.date === d.date)?.steps != null ? fmt((S.health || []).find((r) => r.date === d.date).steps) + " steps" : "no weigh-in") })),
      h("div", null, h("div", { class: "num", style: "font-weight:650", text: fmt(t.k) + " kcal" }), mini),
      bal == null ? h("span") : h("span", { class: "chip num", style: bal >= 0 ? "background:var(--cT);color:var(--c2)" : "background:var(--pT);color:var(--p2)", title: "vs estimated maintenance", text: (bal > 0 ? "+" : "") + fmt(bal) })));
    box.append(el);
  });
  if (pages > 1) pg.append(h("button", { class: "btn ghost sm", text: "Newer", disabled: S.page <= 1, onclick: () => { S.page--; renderDays(); } }), h("span", { class: "sub num", text: S.page + " / " + pages }), h("button", { class: "btn ghost sm", text: "Older", disabled: S.page >= pages, onclick: () => { S.page++; renderDays(); } }));
}

/* ---------- YOU ---------- */
const MODELS = { gemini: "gemini-3.8-flash", openai: "gpt-4.1-mini", anthropic: "claude-haiku-5-5", openrouter: "openrouter/auto" };
const PNAME = { gemini: "Google Gemini", openai: "OpenAI (ChatGPT)", anthropic: "Anthropic (Claude)", openrouter: "OpenRouter" };
const cell = (ic, color, title, sub, right, onclick) => h(onclick ? "button" : "div", { class: "cell", style: onclick ? "width:100%;border-left:0;border-right:0;border-bottom:0;background:none;text-align:left;cursor:pointer;color:inherit" : null, onclick }, h("div", { class: "ic", style: `background:var(--${color}T);color:var(--${color}2)` }, icon(ic)), h("div", { class: "grow" }, h("b", { text: title }), sub ? h("div", { class: "t2", text: sub }) : null), right || null);
function renderYou() {
  const p = P(), me = S.me || {};
  $("who").textContent = session?.user?.email || "";
  // targets
  let g = $("g-targets"); clear(g);
  g.append(h("h3", { text: "Daily targets" }), cell("target", "k", fmt(p.k) + " kcal goal", `P ${fmt(p.p)}g · C ${fmt(p.c)}g · F ${fmt(p.f)}g` + (p.ceiling ? ` · ceiling ${fmt(p.ceiling)}` : ""), h("i", { class: "ph ph-caret-right muted" }), targetsSheet));
  const calm = h("input", { type: "checkbox", "aria-label": "Calm mode" }); calm.checked = !!p.calm_mode; calm.addEventListener("change", () => act(() => tool("set_profile", { calm_mode: calm.checked }), calm.checked ? "Calm mode on" : "Calm mode off"));
  g.append(cell("flower-lotus", "p", "Calm mode", "Hide numbers on Today and show rings only", h("span", { class: "switch" }, calm, h("span"))));
  // profile
  g = $("g-profile"); clear(g);
  g.append(h("h3", { text: "About you" }), cell("user", "c", p.display_name || "Your name", [p.height_cm ? p.height_cm + " cm" : "height?", p.age ? p.age + " yrs" : "age?", p.sex || "sex?", p.tz || ""].join(" · "), h("i", { class: "ph ph-caret-right muted" }), profileSheet));
  // AI chain
  g = $("g-ai"); clear(g);
  g.append(h("h3", { text: "AI agents (tried in this order)" }));
  const prov = me.providers || [];
  const sh = me.shared_ai;
  if (sh) g.append(cell("gift", "k", prov.length ? "Chop's free AI (backup)" : "Chop's free AI is on", (prov.length ? "Takes over if your AIs fail. " : "No setup. ") + Math.max(0, sh.daily - sh.used) + " of " + sh.daily + " left today. Uses Gemini's free tier, so Google may use these messages to improve its products."));
  else if (!prov.length) g.append(h("div", { class: "cell" }, h("div", { class: "grow sub", text: "Link at least one AI to read what you type and your label photos." })));
  prov.forEach((x, i) => {
    const en = h("input", { type: "checkbox", "aria-label": "Use " + PNAME[x.provider] }); en.checked = x.enabled; en.addEventListener("change", () => act(() => api("/api/providers", { id: x.id, enabled: en.checked })));
    const sb_ = (ic, label, fn, dis) => h("button", { class: "btn ghost sm", style: "min-height:34px;padding:0 12px", disabled: dis, onclick: fn }, icon(ic), label);
    g.append(h("div", { class: "cell", style: "display:block" },
      h("div", { class: "row" }, h("div", { class: "ic", style: "background:var(--card2);color:var(--ink2);font-weight:700;font-size:14px" }, String(i + 1)),
        h("div", { class: "grow" }, h("b", { text: PNAME[x.provider] }), h("div", { class: "t2", text: `${x.model} · key ${x.key_hint || ""}` })), h("span", { class: "switch" }, en, h("span"))),
      x.last_error ? h("div", { class: "t2 warn", style: "margin:6px 0 0 46px;white-space:normal", text: "Last error: " + x.last_error }) : x.last_ok_at ? h("div", { class: "t2 ok", style: "margin:6px 0 0 46px", text: "Working" }) : null,
      h("div", { class: "row wrap", style: "gap:6px;margin:8px 0 0 46px" },
        sb_("arrow-up", "Move up", () => act(async () => { await api("/api/providers", { id: x.id, position: i - 1 }); await api("/api/providers", { id: prov[i - 1].id, position: i }); }), i === 0),
        sb_("plugs-connected", "Test", async () => { try { const r = await api("/api/providers/test", { id: x.id }); toast(r.ok ? "Working" : "Failed: " + r.error); await reload(); } catch (e) { toast(e.message); } }),
        sb_("trash", "Remove", () => act(() => api("/api/providers/delete", { id: x.id }), "Removed")))));
  });
  g.append(cell("plus-circle", "k", "Link an AI", "Sign in with OpenRouter, use a free Gemini key, or chat from ChatGPT or Claude", h("i", { class: "ph ph-caret-right muted" }), linkAI));
  prov.filter((x) => x.provider === "openrouter").forEach((x) => g.append(cell("list-magnifying-glass", "p", "Change OpenRouter model", x.model, h("i", { class: "ph ph-caret-right muted" }), () => modelPicker(x.id, x.model))));
  // connections
  g = $("g-connect"); clear(g);
  g.append(h("h3", { text: "Chat with your log from other apps" }), h("div", { class: "cell" }, h("div", { class: "grow sub", text: "Make a key for each app (Claude, ChatGPT, Gemini, the iPhone Shortcuts). They all share this account's log, so when one runs out you carry on in another." })));
  if (S.newToken) g.append(h("div", { class: "cell", style: "display:block" }, h("b", { text: "Copy now, it's only shown once" }), h("div", { class: "sub", style: "margin:8px 0 4px", text: "Connector address (Claude, ChatGPT, Gemini)" }), h("div", { class: "code", text: API() + "/mcp?key=" + S.newToken }), h("div", { class: "sub", style: "margin:8px 0 4px", text: "Key on its own (Shortcuts, custom GPT header x-api-key)" }), h("div", { class: "code", text: S.newToken }),
    h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;margin-top:10px" },
      h("button", { class: "btn k sm", onclick: async () => { try { await navigator.clipboard.writeText(S.newToken); toast("Key copied"); } catch { toast("Select the key to copy it"); } } }, icon("copy"), "Copy key (Shortcuts)"),
      h("button", { class: "btn ghost sm", onclick: async () => { try { await navigator.clipboard.writeText(API() + "/mcp?key=" + S.newToken); toast("Address copied"); } catch { toast("Select the text to copy it"); } } }, icon("copy"), "Copy address (Claude, ChatGPT)"))));
  (me.tokens || []).forEach((t) => g.append(cell("key", "f", t.name, `${t.prefix}… · ${t.last_used_at ? "used " + shortD(t.last_used_at) : "not used yet"}`, h("button", { class: "btn ghost sm", text: "Revoke", onclick: () => act(() => api("/api/tokens/delete", { id: t.id }), "Revoked") }))));
  g.append(cell("plus-circle", "k", "New connection key", null, h("i", { class: "ph ph-caret-right muted" }), () => {
    openSheet("New connection key", fld("t-name", "Which app is it for?", "", { placeholder: "Claude, ChatGPT, Gemini, iPhone Shortcuts" }),
      h("button", { class: "btn k", style: "margin-top:12px;width:100%", text: "Create key", onclick: async (ev) => { if (ev.currentTarget.disabled) return; ev.currentTarget.disabled = true; try { const r = await api("/api/tokens", { name: $("t-name").value.trim() || "Connector" }); S.newToken = r.token; closeSheet(); await reload(); } catch (e) { toast(e.message); } } }));
  }));
  // your data
  g = $("g-data"); clear(g);
  g.append(h("h3", { text: "Your data" }), cell("download-simple", "p", "Export your log", "Every day's food, weight, steps and workouts, as Excel or PDF", h("i", { class: "ph ph-caret-right muted" }), exportSheet));
  // appearance + help
  g = $("g-look"); clear(g);
  const th = store.get("chop_theme", "system");
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Appearance" }, ...[["system", "Auto"], ["light", "Light"], ["dark", "Dark"]].map(([v, l]) => h("button", { "aria-pressed": String(v === th), text: l, onclick: () => { applyTheme(v); renderYou(); } })));
  g.append(h("h3", { text: "Appearance and help" }), cell("circle-half", "c", "Appearance", "Auto follows your phone", seg),
    cell("signpost", "k", "Show me around", "Replay the quick tour", h("i", { class: "ph ph-caret-right muted" }), () => { store.set("chop_tour_done", 0); showWelcome(); }),
    ...(cycleInfo() ? [cell("drop", "f", "Cycle card on Today", "From Apple Health. Only you see it.", h("span", { class: "switch" }, (() => { const c = h("input", { type: "checkbox", "aria-label": "Cycle card" }); c.checked = !store.get("chop_cycle_off", 0); c.addEventListener("change", () => { store.set("chop_cycle_off", c.checked ? 0 : 1); render(); }); return c; })(), h("span")))] : []));
  // health
  g = $("g-health"); clear(g);
  if (IS_ANDROID) { g.append(h("h3", { text: "Health Connect" })); androidHealth(g, me); return; }
  g.append(h("h3", { text: "Apple Health" }));
  const hk = (me.tokens || []).find((t) => t.name === HKEY);
  const connected = hk && hk.last_used_at;
  if (!IS_IOS) {
    g.append(connected
      ? h("div", null, cell("heartbeat", "p", "Connected through your iPhone", "Last synced " + shortD(hk.last_used_at) + ". Your iPhone brings steps in and sends weight and finished days to Apple Health, so there's nothing to do here."), ...healthReadCells())
      : cell("device-mobile", "k", "Set up on your iPhone", "Apple Health only lives on iPhone. Open Chop there (same account): You → Apple Health → Add, then Connect. Anything you log here syncs to Health from the phone."));
    return;
  }
  if (connected) {
    g.append(cell("heartbeat", "p", "Connected", "Last synced " + shortD(hk.last_used_at) + ". Steps come in; weight and finished days go to Health.", h("a", { class: "btn ghost sm", style: "text-decoration:none", href: runShortcut(null, "you") }, "Sync now")),
      cell("clock-clockwise", "k", "Also sync at night (optional)", "Every in-app sync already runs both shortcuts. This adds a nightly run while Chop is closed", h("i", { class: "ph ph-caret-right muted" }), automationSheet),
      ...(CFG.healthExtrasUrl ? [extrasCell()] : []),
      ...healthReadCells(),
      ...(needsShortcutUpdate() ? [cell("arrow-circle-up", "f", "Update Chop Health", "The new version reads weight, other apps' food and your cycle, and never stops on missing data. About 30 seconds.", h("button", { class: "btn k sm", text: "Update", onclick: updateSheet }))] : []),
      cell("arrows-clockwise", "f", "Reconnect", "If syncing stops working", h("button", { class: "btn ghost sm", text: "Reconnect", onclick: connectHealth })));
  } else {
    g.append(h("div", { class: "cell", style: "display:block" }, h("div", { class: "sub", text: "Lets Chop read your daily steps (for the maintenance estimate) and save your weight and food to Apple Health. Two taps:" })),
      cell("download-simple", "k", "1. Add the Chop Health shortcut", "Opens the Shortcuts app. Tap Add Shortcut.", CFG.healthShortcutUrl ? h("a", { class: "btn ghost sm", style: "text-decoration:none", href: CFG.healthShortcutUrl, target: "_blank", onclick: () => store.set("chop_hs_ver", CFG.healthShortcutVersion || 1) }, "Add") : h("span", { class: "sub", text: "Coming soon" })),
      ...(CFG.healthExtrasUrl ? [cell("plus-circle", "c", "Optional: add Chop Health Extras", "Also reads weight from scales, food from other apps and your cycle. Add it before Connect.", h("a", { class: "btn ghost sm", style: "text-decoration:none", href: CFG.healthExtrasUrl, target: "_blank", onclick: () => store.set("chop_hx", true) }, "Add"))] : []),
      cell("link", "p", "2. Connect", hk ? "Not connected yet: the shortcut ran but didn't finish linking. Tap Connect to try again." : "Chop opens the shortcut once to link it. Tap Allow when iPhone asks about Health.", h("button", { class: "btn k sm", text: hk ? "Try again" : "Connect", onclick: connectHealth })));
  }
}
/* Manual steps (Android without the helper app yet, laptops, or a missed day) */
function stepsSheet() {
  const today = todayStr(), y = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  let day = today;
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Day" }, h("button", { "aria-pressed": "true", text: "Today", onclick: (e) => pick(e, today) }), h("button", { "aria-pressed": "false", text: "Yesterday", onclick: (e) => pick(e, y) }));
  function pick(e, d) { day = d; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); }
  const inp = h("input", { inputmode: "numeric", placeholder: "e.g. 8420", "aria-label": "Steps" });
  openSheet("Add steps", h("div", { style: "display:grid;gap:14px" },
    h("div", { class: "sub", text: IS_ANDROID ? "Copy the number from your phone's step counter (Google Fit, Samsung Health, Fitbit). The Chop Health app for Android will do this for you." : "Copy the number from your phone or watch. Steps above 5,000 count toward your maintenance estimate." }),
    seg, inp,
    h("button", { class: "btn k", text: "Save steps", onclick: async () => {
      const n = Math.round(num(inp.value.replace(/[^0-9.]/g, "")) || 0); if (n <= 0 || n > 120000) { toast("Enter your step count"); return; }
      closeSheet(); try { await withBusy("Saving steps…", () => tool("health_sync", { date: day, steps: n })); await reload(); toast(n.toLocaleString() + " steps saved"); } catch (e) { toast(e.message); }
    } })));
  setTimeout(() => inp.focus(), 250);
}
function androidHealth(g, me) {
  const ak = (me.tokens || []).find((t) => t.name === AKEY), linked = ak && ak.last_used_at;
  if (linked) {
    g.append(cell("heartbeat", "p", "Connected to Health Connect", "Last synced " + shortD(ak.last_used_at) + ". The Chop Health app brings steps in and sends weight and finished days to Health Connect every night."),
      cell("arrows-clockwise", "f", "Reconnect", "If syncing stops working", h("button", { class: "btn ghost sm", text: "Reconnect", onclick: connectAndroid })));
    return;
  }
  g.append(h("div", { class: "cell", style: "display:block" }, h("div", { class: "sub", text: "On Android, health data lives in Health Connect, which only installed apps can reach. A small Chop Health app does the syncing: steps in, weight and food out." })),
    cell("download-simple", "k", "1. Install Chop Health", CFG.androidHelperUrl ? "From the link, then open it once." : "Coming soon. Until then, add steps by hand below.", CFG.androidHelperUrl ? h("a", { class: "btn ghost sm", style: "text-decoration:none", href: CFG.androidHelperUrl, target: "_blank" }, "Get it") : h("span", { class: "sub", text: "Soon" })),
    cell("link", "p", "2. Connect", "Chop hands the app your private key. Allow Health Connect when asked.", h("button", { class: CFG.androidHelperUrl ? "btn k sm" : "btn ghost sm", text: "Connect", onclick: connectAndroid })),
    cell("sneaker-move", "c", "Add steps by hand", "Works on any phone or laptop", h("i", { class: "ph ph-caret-right muted" }), stepsSheet));
}
async function connectAndroid() {
  if (!CFG.androidHelperUrl) { toast("The Android app isn't out yet. Add steps by hand for now."); return; }
  try {
    for (const t of (S.me?.tokens || []).filter((t) => t.name === AKEY)) await api("/api/tokens/delete", { id: t.id });
    const r = await withBusy("Preparing Health Connect…", () => api("/api/tokens", { name: AKEY }), "Chop Health opens next");
    // Android intent: opens the Chop Health app with the key; falls back to the download page if it isn't installed.
    location.href = "intent://connect?key=" + encodeURIComponent(r.token) + "#Intent;scheme=chophealth;package=" + (CFG.androidHelperPackage || "online.chop.health") + ";S.browser_fallback_url=" + encodeURIComponent(CFG.androidHelperUrl) + ";end";
  } catch (e) { toast(e.message); }
}
/* ---------- One past day, in full (Trends -> Previous days, or the recap on Today) ---------- */
function daySheet(date) {
  const list = S.days, i = list.findIndex((x) => x.date === date), d = list[i]; if (!d) return;
  const t = totals(d), g = targetsOf(d), calm = !!P().calm_mode;
  const hd = (S.health || []).find((r) => r.date === date) || {}, wo = (S.acts || []).filter((a) => a.date === date);
  let prevW = null; for (let j = i - 1; j >= 0; j--) if (list[j].weight_start) { prevW = +list[j].weight_start; break; }
  const bal = d.est_out != null ? Math.round((t.k - d.est_out) / 10) * 10 : null;
  const go = (k) => { const x = list[i + k]; if (x) daySheet(x.date); };
  const nav = h("div", { class: "row between", style: "margin:-4px 0 14px" },
    h("button", { class: "btn ghost sm", disabled: i <= 0, onclick: () => go(-1) }, icon("caret-left", "bold"), "Earlier"),
    h("span", { class: "chip", style: "background:var(--card2);color:var(--ink2)", text: d.closed ? "Closed" : "Still open" }),
    h("button", { class: "btn ghost sm", disabled: i >= list.length - 1, onclick: () => go(1) }, "Later", icon("caret-right", "bold")));
  const ring = h("div", { class: "rings dayrings" }, rings(t, g), h("div", { class: "center" }, icon("fork-knife")));
  const bars = h("div", { class: "daybars" }, ...[["k", "Calories", t.k, g.k, ""], ["p", "Protein", t.p, g.p, " g"], ["c", "Carbs", t.c, g.c, " g"], ["f", "Fat", t.f, g.f, " g"]].map(([k, l, a, b, u]) =>
    h("div", null, h("div", { class: "row between" }, h("span", { text: l }), calm ? null : h("b", { class: "num", text: fmt(a) + " / " + fmt(b) + u })), h("div", { class: "bar" }, h("i", { style: `width:${Math.min(100, b ? (a / b) * 100 : 0)}%;background:var(--${k})` })))));
  const w = d.weight_start ? +d.weight_start : hd.weight_kg != null ? +hd.weight_kg : null;
  const tile = (ic, big, small) => h("div", { class: "dtile" }, icon(ic), h("b", { class: "num", text: big }), h("span", { text: small }));
  const tiles = h("div", { class: "dtiles" },
    tile("sneaker-move", hd.steps != null ? fmt(hd.steps) : "–", hd.steps != null ? "steps" : "no steps synced"),
    tile("scales", w != null ? fmt(w, 2) : "–", w == null ? "no weigh-in" : (d.weight_start ? "kg" : "kg, Apple Health") + (d.weight_start && prevW != null ? ` (${d.weight_start - prevW >= 0 ? "+" : ""}${fmt(d.weight_start - prevW, 2)})` : "")),
    tile("scales", bal == null || calm ? "–" : (bal > 0 ? "+" : "") + fmt(bal), bal == null ? "maintenance at close" : calm ? "vs maintenance" : "vs ~" + fmt(d.est_out) + " maintenance"));
  tiles.lastChild.firstChild.replaceWith(icon("flame"));
  const extra = [
    ...wo.map((a) => ["barbell", String(a.type).replace(/_/g, " ") + ", " + fmt(a.minutes) + " min" + (a.source === "manual" ? "" : " (Apple Health)")]),
    ...(hd.in_k ? [["devices", fmt(hd.in_k) + " kcal logged in other apps" + (t.k > 500 ? " (not counted: this day is logged in Chop)" : " (counted toward your maintenance)")]] : []),
    ...(hd.cycle_flow && hd.cycle_flow !== "none" && !store.get("chop_cycle_off", 0) ? [["drop", "Period, " + hd.cycle_flow]] : []),
  ];
  const food = (d.entries || []).length ? h("div", { class: "dfood" }, ...(d.entries || []).map((e) => h("div", { class: "drow" },
      h("div", { class: "row between" }, h("span", { class: "nm", text: String(e.name).split(" (")[0] }), calm ? null : h("b", { class: "num", text: fmt(e.k) })),
      calm ? null : h("div", { class: "sub num", text: `P ${fmt(e.p, 1)} · C ${fmt(e.c, 1)} · F ${fmt(e.f, 1)}` }))))
    : h("div", { class: "empty" }, icon("bowl-food"), "No food logged in Chop this day.");
  openSheet(longD(date), nav, h("div", { class: "dayhead" }, ring, bars), tiles,
    ...(extra.length ? [h("div", { class: "dfacts" }, ...extra.map(([ic, tx]) => h("span", { class: "chip" }, icon(ic), " " + tx)))] : []),
    h("h3", { style: "margin:16px 0 8px", text: "Food (" + (d.entries || []).length + ")" }), food);
}
/* ---------- Cycle (from Apple Health menstrual flow) ---------- */
// Sources: Tucker et al., Nutr Rev 2025 (energy intake ~168 kcal/day higher in the luteal phase, pooled);
// NIH Office of Dietary Supplements, Iron fact sheet (RDA 18 mg/day for women 19-50 vs 8 mg for men).
function cycleInfo() {
  const flow = (S.health || []).filter((r) => r.cycle_flow && r.cycle_flow !== "none").map((r) => r.date).sort();
  if (!flow.length) return null;
  const set = new Set(flow), prev = (d) => new Date(Date.parse(d) - 86400000).toISOString().slice(0, 10);
  const starts = flow.filter((d) => !set.has(prev(d)) && !set.has(prev(prev(d))));
  const last = starts[starts.length - 1], today = todayStr();
  const day = Math.floor((Date.parse(today) - Date.parse(last)) / 86400000) + 1;
  const gaps = starts.slice(1).map((d, i) => (Date.parse(d) - Date.parse(starts[i])) / 86400000).filter((g) => g >= 21 && g <= 45);
  const len = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 28;
  if (day > len + 10) return null; // data too old to say
  const ovu = len - 14, onPeriod = set.has(today) || set.has(prev(today)) || day <= 5;
  const phase = onPeriod ? "period" : day < ovu - 1 ? "follicular" : day <= ovu + 1 ? "ovulation" : "luteal";
  return { day, len, phase, known: gaps.length > 0 };
}
function renderCycle() {
  const box = $("cyclecard"); if (!box) return; clear(box);
  const c = cycleInfo(), calm = !!P().calm_mode; box.hidden = !c || store.get("chop_cycle_off", 0); if (box.hidden) return;
  const tips = {
    period: ["Period", "Periods use up iron. Beans, kontomire and other leafy greens, fish, meat and eggs help, with vitamin C (oranges, tomatoes) to absorb more."],
    follicular: ["Follicular phase", "Appetite tends to be lower in this half of the cycle than in the week or two before a period."],
    ovulation: ["Around ovulation", "Appetite is often at its lowest around now. Nothing to change; your usual plan is fine."],
    luteal: ["Luteal phase", calm ? "Hunger often runs a little higher in the week or two before a period. A filling, protein-rich snack can help; that's normal, not a slip." : "Hunger often runs a little higher before a period: in studies, about 170 kcal a day more on average. A filling, protein-rich snack can help; that's normal, not a slip."],
  }[c.phase];
  box.append(h("div", { class: "ic" }, icon("drop", "duotone")),
    h("div", null, h("div", { class: "sub", text: "Cycle day " + c.day + (c.known ? " of about " + c.len : "") + " \u00b7 from Apple Health" }), h("b", { text: tips[0] }), h("div", { class: "sub", style: "margin-top:4px", text: tips[1] })),
    h("button", { class: "icon-btn", "aria-label": "Hide cycle card", style: "width:34px;height:34px;font-size:15px", onclick: () => { store.set("chop_cycle_off", 1); renderCycle(); toast("Hidden. Turn it back on in You \u2192 Appearance and help"); } }, icon("x", "bold")));
}
/* ---------- Batch cooking: weigh what goes in, weigh the cooked pot ---------- */
function renderRecipe(pv, p) {
  const R = p.recipe, calm = !!P().calm_mode;
  const name = h("input", { value: R.name, "aria-label": "Dish name", placeholder: "Dish name" }); name.addEventListener("input", () => (R.name = name.value));
  pv.append(h("h3", { text: R.id ? "Cooked again: " + R.name : "Batch cooking" }),
    h("div", { class: "sub", style: "margin:-4px 0 10px", text: "Everything that went into the pot. Chop divides it by the cooked weight, so any portion you weigh later is exact." }), name);
  const tot = { k: 0, p: 0, c: 0, f: 0 };
  p.lines.forEach((l, idx) => {
    const c = calc(l.food, l); tot.k += c.k; tot.p += c.p; tot.c += c.c; tot.f += c.f;
    const isUnit = l.food.basis === "unit";
    const inp = h("input", { inputmode: "decimal", "aria-label": "Amount for " + l.food.name, value: String(isUnit ? (l.qty ?? 1) : (l.grams ?? "")) });
    inp.addEventListener("change", () => { const v = num(inp.value); if (isUnit) l.qty = v; else { l.grams = v; l.qty = null; } renderPending(); });
    const tag = l.isNew ? h("span", { class: "tag new", text: "New · estimate" }) : h("span", { class: "tag" + (l.food.confidence === "est" ? " est" : ""), text: l.food.confidence === "label" ? "Your label" : l.food.confidence === "est" ? "Saved estimate" : "Saved rate" });
    pv.append(h("div", { class: "pvrow" },
      h("div", null, h("div", { class: "nm", text: l.food.name }), h("div", { class: "src" }, tag, c.note ? h("span", { text: c.note }) : null)),
      h("div", { class: "amt" }, inp, h("span", { text: isUnit ? (l.food.unit || "unit") : "g" })),
      h("div", { class: "mac num" }, h("span", { class: "chip", style: "background:var(--kT);color:var(--k2)", text: fmt(c.k) + " kcal" }), h("span", { class: "chip", style: "background:var(--pT);color:var(--p2)", text: "P " + fmt(c.p, 1) }),
        h("button", { class: "btn ghost sm", style: "margin-left:auto;min-height:32px", text: "Remove", onclick: () => { p.lines.splice(idx, 1); if (!p.lines.length) hidePv(); else renderPending(); } }))));
  });
  const field = (label, val, ph) => { const i = h("input", { inputmode: "decimal", value: val == null ? "" : String(val), placeholder: ph, "aria-label": label }); return [i, h("div", null, h("label", { class: "f", text: label }), i)]; };
  const [cooked, cookedF] = field("Cooked weight, food only (g)", R.cooked ?? (R.gross != null && R.tare != null ? R.gross - R.tare : null), "e.g. 1500");
  const [gross, grossF] = field("Pot with food (g)", R.gross, "optional");
  const [tare, tareF] = field("Empty pot (g)", R.tare, "remembered");
  const [portion, portionF] = field("Eating some now? (g)", R.portion, "optional");
  const out = h("div", { class: "pvtot num" });
  const upd = () => {
    R.gross = num(gross.value); R.tare = num(tare.value); R.portion = num(portion.value);
    if (R.gross != null && R.tare != null && document.activeElement !== cooked) cooked.value = String(Math.round(R.gross - R.tare));
    R.cooked = num(cooked.value); clear(out);
    if (!R.cooked || R.cooked <= 0) { out.append(h("b", { text: "Batch: " + fmt(tot.k) + " kcal" }), h("div", { class: "sub", text: "Add the cooked weight to get the rate per 100 g." })); return; }
    const per = (v) => (v / R.cooked) * 100, pk = R.portion ? (tot.k * R.portion) / R.cooked : null;
    out.append(h("b", { text: fmt(per(tot.k)) + " kcal per 100 g" }), h("div", { class: "sub", text: `P ${fmt(per(tot.p), 1)} · C ${fmt(per(tot.c), 1)} · F ${fmt(per(tot.f), 1)} per 100 g. Whole pot ${fmt(tot.k)} kcal in ${fmt(R.cooked)} g.` + (pk != null && !calm ? ` Your ${fmt(R.portion)} g: ${fmt(pk)} kcal.` : "") }));
  };
  [cooked, gross, tare, portion].forEach((i) => i.addEventListener("input", upd));
  pv.append(h("div", { class: "wgrid", style: "display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px" }, h("div", { style: "grid-column:1 / -1" }, cookedF), grossF, tareF, h("div", { style: "grid-column:1 / -1" }, portionF)), out);
  upd();
  if (p.lines.some((l) => l.isNew)) pv.append(h("div", { class: "flag", text: "New ingredients use the AI's estimate and are saved to your foods." }));
  if (p.ai) pv.append(h("div", { class: "sub", style: "margin-top:8px", text: "Read by " + p.ai.provider + " · " + p.ai.model }));
  pv.append(h("div", { class: "sub", style: "margin-top:8px", text: "Skip water and salt. Log bone-in meat on its own, not in the pot." }),
    h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "btn k", text: R.id ? "Update recipe" : "Save recipe", onclick: () => commitRecipe(p) }), h("button", { class: "btn ghost", text: "Discard", onclick: hidePv })));
}
async function commitRecipe(p) {
  const R = p.recipe, cooked = num(R.cooked);
  if (!cooked || cooked <= 0) { toast("Add the cooked weight of the whole pot"); return; }
  if (R.portion && !openDay()) { toast("Log your morning weight first, or clear the portion"); return; }
  if (R.tare != null) store.set("chop_pot_tare", R.tare);
  try {
    const r = await withBusy("Saving your recipe…", async () => {
      const ingredients = [];
      for (const l of p.lines) {
        let id = l.food.id;
        if (!id) { const f = l.food; const s = await tool("save_food", { name: f.name, aliases: f.aliases, basis: f.basis, per: f.per, unit: f.unit, unit_grams: f.unit_grams, k: f.k, p: f.p, c: f.c, f: f.f, bone_in: f.bone_in, source: f.source, conf: f.conf || "est" }); id = s.created; }
        ingredients.push({ foodId: id, grams: l.grams, qty: l.qty, bone: l.bone });
      }
      const res = await tool("build_recipe", { name: (R.name || "").trim() || "My dish", id: R.id || undefined, ingredients, cooked_g: cooked, pot_gross_g: R.gross ?? undefined, pot_tare_g: R.tare ?? undefined });
      if (R.portion) await tool("log_food", { items: [{ foodId: res.saved, grams: R.portion }] });
      return res;
    });
    hidePv(); $("msg").value = ""; await reload();
    toast(R.portion ? `Saved ${r.name} and logged ${fmt(R.portion)} g` : `Saved ${r.name}: ${fmt(r.per_100g.k)} kcal per 100 g`);
  } catch (e) { toast(e.message); }
}
function cookSheet() {
  const ta = h("textarea", { rows: 5, placeholder: "Rice and peas: 500g raw rice, 200g raw black-eyed peas, 40g oil. Pot with food 2350g, empty pot 850g" });
  openSheet("Cook a batch", h("div", { style: "display:grid;gap:12px" },
    h("ol", { class: "steps" },
      h("li", { text: "Weigh each ingredient as it goes into the pot, raw." }),
      h("li", { text: "When it's cooked, weigh the pot with the food, and the empty pot once. Chop remembers the empty pot." }),
      h("li", { text: "Write it below. Chop saves the dish, and every portion you weigh from it is exact." })),
    ta,
    h("div", { class: "sub", text: "Skip water and salt. Log bone-in meat on its own, not in the pot. Cooking the same dish again updates it." }),
    h("button", { class: "btn k", text: "Read it", onclick: async () => { const t = ta.value.trim(); if (!t) { toast("List what went into the pot"); return; } closeSheet(); go("today"); $("msg").value = "Batch cooking: " + t; await send(); } })));
}
/* ---------- Export: every day as Excel and PDF ---------- */
const LIB = {
  xlsx: "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js",
  jspdf: "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
  autotable: "https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js",
};
const libLoads = {};
function loadScript(u) {
  return (libLoads[u] ||= new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = u; s.async = true; s.onload = res;
    s.onerror = () => { delete libLoads[u]; s.remove(); rej(new Error("Couldn't load the export tools. Check your connection and try again.")); };
    document.head.append(s);
  }));
}
const xr0 = (v) => (v == null || v === "" ? null : Math.round(Number(v)));
const xr1 = (v) => (v == null || v === "" ? null : Math.round(Number(v) * 10) / 10);
const longD = (s) => parseD(s).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

// One tidy model for both files: a row per calendar day (food, weight, steps, workouts), plus the food items and workouts.
function exportModel(X, range) {
  const today = todayStr();
  const from = range === "all" ? "0000-00-00" : new Date(Date.parse(today) - (range - 1) * 86400000).toISOString().slice(0, 10);
  const inR = (d) => d >= from && d <= today;
  const days = (X.days || []).filter((d) => inR(d.date));
  const byDay = Object.fromEntries(days.map((d) => [d.date, d]));
  const steps = Object.fromEntries((X.steps || []).filter((r) => inR(r.date) && r.steps != null).map((r) => [r.date, Number(r.steps)]));
  const hd = Object.fromEntries((X.steps || []).filter((r) => inR(r.date)).map((r) => [String(r.date).slice(0, 10), r]));
  const acts = (X.activities || []).filter((a) => inR(a.date));
  const actMin = {}; acts.forEach((a) => (actMin[a.date] = (actMin[a.date] || 0) + Number(a.minutes || 0)));
  const dates = [...new Set([...Object.keys(byDay), ...Object.keys(hd).filter((d) => hd[d].steps != null || hd[d].weight_kg != null || hd[d].in_k != null || hd[d].cycle_flow), ...Object.keys(actMin)])].sort();
  const rows = dates.map((date) => {
    const d = byDay[date], has = d && (d.entries || []).length > 0;
    return {
      date, weight: d?.weight_start != null ? xr1(d.weight_start) : null, steps: steps[date] ?? null, workout: actMin[date] || null,
      k: has ? xr0(d.k) : null, p: has ? xr1(d.p) : null, c: has ? xr1(d.c) : null, f: has ? xr1(d.f) : null,
      goal: d?.tk != null ? xr0(d.tk) : null, vs: has && d?.tk != null ? xr0(d.k - d.tk) : null,
      maint: d?.est_out != null ? xr0(d.est_out) : null,
      hw: hd[date]?.weight_kg != null ? xr1(hd[date].weight_kg) : null, ok: hd[date]?.in_k != null ? xr0(hd[date].in_k) : null, flow: hd[date]?.cycle_flow || null,
      status: d ? (d.closed ? "Closed" : "Open") : "Apple Health only",
      entries: d?.entries || [],
    };
  });
  const food = rows.filter((r) => r.k != null), closedFood = food.filter((r) => r.status === "Closed");
  const avg = (a, key) => (a.length ? a.reduce((s, r) => s + (r[key] || 0), 0) / a.length : null);
  const wts = rows.filter((r) => r.weight != null), stp = rows.filter((r) => r.steps != null);
  return {
    rows, acts, from: dates[0] || null, to: dates[dates.length - 1] || null,
    sum: {
      days: rows.length, foodDays: food.length,
      kcal: xr0(avg(closedFood.length ? closedFood : food, "k")), protein: xr1(avg(closedFood.length ? closedFood : food, "p")),
      steps: xr0(avg(stp, "steps")),
      w0: wts[0]?.weight ?? null, w1: wts[wts.length - 1]?.weight ?? null, wFrom: wts[0]?.date, wTo: wts[wts.length - 1]?.date,
    },
  };
}
const fileStamp = () => todayStr();
const who = () => P().display_name || (session?.user?.email || "").split("@")[0] || "Me";

function buildXlsx(M) {
  const X = window.XLSX, wb = X.utils.book_new();
  const sheet = (aoa, widths) => { const ws = X.utils.aoa_to_sheet(aoa); ws["!cols"] = widths.map((w) => ({ wch: w })); if (aoa.length > 1) ws["!autofilter"] = { ref: ws["!ref"] }; return ws; };
  const s = M.sum;
  X.utils.book_append_sheet(wb, sheet([
    ["Chop export"], [],
    ["Name", who()], ["Exported", new Date().toLocaleString()], ["Range", M.from && M.to ? M.from + " to " + M.to : "No data"],
    ["Days in range", s.days], ["Days with food logged", s.foodDays],
    ["Average intake (kcal, closed days)", s.kcal], ["Average protein (g)", s.protein], ["Average steps", s.steps],
    ["First weigh-in (kg)", s.w0, s.wFrom || ""], ["Latest weigh-in (kg)", s.w1, s.wTo || ""], ["Change (kg)", s.w0 != null && s.w1 != null ? xr1(s.w1 - s.w0) : null],
    [], ["Goal", P().k + " kcal / " + P().p + "g protein / " + P().c + "g carbs / " + P().f + "g fat"], ["Ceiling (kcal)", P().ceiling ?? null],
  ], [34, 26, 14]), "Summary");
  X.utils.book_append_sheet(wb, sheet([
    ["Date", "Weigh-in (kg)", "Apple Health weight (kg)", "Steps", "Workouts (min)", "kcal", "Protein (g)", "Carbs (g)", "Fat (g)", "Goal (kcal)", "vs goal (kcal)", "Est. maintenance (kcal)", "Other apps (kcal)", "Period flow", "Status"],
    ...M.rows.map((r) => [r.date, r.weight, r.hw, r.steps, r.workout, r.k, r.p, r.c, r.f, r.goal, r.vs, r.maint, r.ok, r.flow, r.status]),
  ], [12, 14, 22, 9, 14, 8, 11, 10, 9, 11, 13, 21, 16, 12, 16]), "Days");
  X.utils.book_append_sheet(wb, sheet([
    ["Date", "Item", "kcal", "Protein (g)", "Carbs (g)", "Fat (g)"],
    ...M.rows.flatMap((r) => r.entries.map((e) => [r.date, e.name, xr0(e.k), xr1(e.p), xr1(e.c), xr1(e.f)])),
  ], [12, 46, 8, 11, 10, 9]), "Food log");
  X.utils.book_append_sheet(wb, sheet([
    ["Date", "Activity", "Minutes", "Intensity", "Source"],
    ...M.acts.map((a) => [a.date, a.type, a.minutes, a.intensity, a.source]),
  ], [12, 20, 9, 11, 14]), "Workouts");
  const out = X.write(wb, { bookType: "xlsx", type: "array" });
  return new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// jsPDF's built-in fonts only cover Latin-1, so accents are folded and other symbols dropped.
const lat1 = (v) => String(v ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[^\x00-\xFF]/g, "");
const pf = (v, d = 0) => (v == null ? "" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
function buildPdf(M) {
  const { jsPDF } = window.jspdf, doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), m = 40;
  const OLIVE = [47, 58, 43], CREAM = [244, 242, 234], LEAF = [94, 138, 44], PAPER = [243, 240, 231], INK = [38, 48, 34], MUT = [124, 133, 116];
  // header band
  doc.setFillColor(...OLIVE); doc.rect(0, 0, W, 104, "F");
  doc.setTextColor(...CREAM); doc.setFont("helvetica", "bold"); doc.setFontSize(24); doc.text("Chop", m, 50);
  doc.setFont("helvetica", "normal"); doc.setFontSize(11);
  doc.text(lat1(who() + "  |  " + (M.from && M.to ? longD(M.from) + " - " + longD(M.to) : "No data in this range")), m, 72);
  doc.setFontSize(9); doc.text("Food, weight, steps and workouts. * = weight from Apple Health. Exported " + lat1(new Date().toLocaleString()), m, 88);
  // summary tiles
  const s = M.sum, tiles = [
    ["Days", pf(s.days), s.foodDays + " with food"],
    ["Avg intake", s.kcal != null ? pf(s.kcal) + " kcal" : "-", "goal " + pf(P().k)],
    ["Avg protein", s.protein != null ? pf(s.protein, 1) + " g" : "-", "goal " + pf(P().p)],
    ["Avg steps", s.steps != null ? pf(s.steps) : "-", "per day"],
    ["Weight", s.w1 != null ? pf(s.w1, 2) + " kg" : "-", s.w0 != null && s.w1 != null ? (s.w1 - s.w0 >= 0 ? "+" : "") + pf(s.w1 - s.w0, 2) + " kg" : ""],
  ];
  const tw = (W - 2 * m - 4 * 8) / 5; let y = 124;
  tiles.forEach(([t, v, sub], i) => {
    const x = m + i * (tw + 8);
    doc.setFillColor(...PAPER); doc.roundedRect(x, y, tw, 58, 6, 6, "F");
    doc.setTextColor(...MUT); doc.setFontSize(8); doc.text(t.toUpperCase(), x + 9, y + 16);
    doc.setTextColor(...INK); doc.setFont("helvetica", "bold"); doc.setFontSize(12.5); doc.text(lat1(v), x + 9, y + 35);
    doc.setFont("helvetica", "normal"); doc.setTextColor(...MUT); doc.setFontSize(8); doc.text(lat1(sub), x + 9, y + 49);
  });
  y += 82;
  const tbl = (opts) => doc.autoTable({
    margin: { left: m, right: m, top: 48, bottom: 44 }, theme: "plain",
    styles: { font: "helvetica", fontSize: 8.5, textColor: INK, cellPadding: { top: 4, bottom: 4, left: 5, right: 5 }, lineColor: [226, 222, 211], lineWidth: { bottom: 0.5 } },
    headStyles: { fillColor: OLIVE, textColor: CREAM, fontStyle: "bold", lineWidth: 0 },
    alternateRowStyles: { fillColor: [249, 248, 243] },
    ...opts,
  });
  doc.setTextColor(...INK); doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.text("Day by day", m, y); y += 8;
  const days = [...M.rows].reverse();
  tbl({
    startY: y,
    head: [["Date", "Weight", "Steps", "Workout", "kcal", "P", "C", "F", "vs goal", "Maint.", ""]],
    body: days.map((r) => [lat1(shortD(r.date) + " " + r.date.slice(0, 4)), r.weight != null ? pf(r.weight, 2) : r.hw != null ? pf(r.hw, 2) + "*" : "", pf(r.steps), r.workout ? r.workout + " min" : "", pf(r.k), pf(r.p, 1), pf(r.c, 1), pf(r.f, 1), r.vs != null ? (r.vs > 0 ? "+" : "") + pf(r.vs) : "", pf(r.maint), r.status === "Open" ? "open" : r.status === "Apple Health only" ? "health" : ""]),
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right", fontStyle: "bold" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" }, 9: { halign: "right" }, 10: { textColor: MUT, fontSize: 7.5 } },
  });
  // food, one block per day (newest first)
  const fd = days.filter((r) => r.entries.length);
  if (fd.length) {
    doc.addPage(); y = 56;
    doc.setTextColor(...INK); doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.text("Food log", m, y); y += 14;
    fd.forEach((r) => {
      if (y > H - 130) { doc.addPage(); y = 56; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(10.5); doc.setTextColor(...LEAF); doc.text(lat1(longD(r.date)), m, y + 10);
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...MUT);
      const meta = [r.weight != null ? pf(r.weight, 2) + " kg" : null, r.steps != null ? pf(r.steps) + " steps" : null, r.workout ? r.workout + " min workout" : null, r.status === "Open" ? "still open" : null].filter(Boolean).join("  |  ");
      if (meta) doc.text(lat1(meta), W - m, y + 10, { align: "right" });
      tbl({
        startY: y + 16,
        head: [["Item", "kcal", "Protein", "Carbs", "Fat"]],
        body: [...r.entries.map((e) => [lat1(e.name), pf(e.k), pf(e.p, 1), pf(e.c, 1), pf(e.f, 1)]),
          [{ content: "Total" + (r.goal ? "  (goal " + pf(r.goal) + ")" : ""), styles: { fontStyle: "bold" } }, { content: pf(r.k), styles: { fontStyle: "bold" } }, { content: pf(r.p, 1), styles: { fontStyle: "bold" } }, { content: pf(r.c, 1), styles: { fontStyle: "bold" } }, { content: pf(r.f, 1), styles: { fontStyle: "bold" } }]],
        headStyles: { fillColor: PAPER, textColor: INK, fontStyle: "bold", lineWidth: 0 },
        columnStyles: { 0: { cellWidth: "auto" }, 1: { halign: "right", cellWidth: 52 }, 2: { halign: "right", cellWidth: 52 }, 3: { halign: "right", cellWidth: 52 }, 4: { halign: "right", cellWidth: 46 } },
      });
      y = doc.lastAutoTable.finalY + 22;
    });
  }
  // footer on every page
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...MUT);
    doc.text("Chop  |  " + lat1(who()), m, H - 22); doc.text(i + " / " + n, W - m, H - 22, { align: "right" });
  }
  return doc.output("blob");
}

// iPhone: the share sheet (Save to Files, AirDrop, Mail). Elsewhere: a normal download.
async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if ((IS_IOS || IS_ANDROID) && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e && e.name === "AbortError") return; }
  }
  const a = h("a", { href: URL.createObjectURL(blob), download: name, style: "display:none" }); document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
}

async function exportData() {
  const r = await fetch(String(CFG.supabaseUrl).replace(/\/$/, "") + "/functions/v1/chop-export", { headers: { authorization: "Bearer " + (session?.access_token || "") } });
  const j = await r.json().catch(() => ({ error: "Bad response (" + r.status + ")" }));
  if (!r.ok || j.error) throw new Error(j.error || "HTTP " + r.status);
  return j;
}
function exportSheet() {
  let range = "all", X = null;
  const info = h("div", { class: "sub", text: "Getting your log…" });
  const mk = (ic, label, kind) => h("button", { class: "btn " + (kind === "xlsx" ? "k" : "ghost"), disabled: true, style: "width:100%", onclick: () => run(kind) }, icon(ic), label);
  const bx = mk("file-xls", "Excel (.xlsx)", "xlsx"), bp = mk("file-pdf", "PDF", "pdf");
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Range" }, ...[["all", "Everything"], [90, "90 days"], [30, "30 days"]].map(([v, l]) =>
    h("button", { "aria-pressed": String(v === range), text: l, onclick: (e) => { range = v; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); describe(); } })));
  function describe() {
    if (!X) return; const M = exportModel(X, range);
    info.textContent = M.rows.length ? `${M.rows.length} days (${M.sum.foodDays} with food), ${shortD(M.from)} to ${shortD(M.to)}. Every day's weight, steps, workouts, totals and each food you logged.` : "Nothing logged in this range yet.";
    bx.disabled = bp.disabled = !M.rows.length;
  }
  function run(kind) {
    // Files are built synchronously inside the tap, so iPhone still allows the share sheet.
    try {
      const M = exportModel(X, range), base = "Chop export " + fileStamp() + (range === "all" ? "" : " last " + range + " days");
      if (kind === "xlsx") saveFile(buildXlsx(M), base + ".xlsx"); else saveFile(buildPdf(M), base + ".pdf");
    } catch (e) { toast("Export failed: " + e.message); }
  }
  openSheet("Export your log", h("div", { style: "display:grid;gap:14px" }, seg, info, bx, bp,
    h("div", { class: "sub", text: IS_IOS ? "On iPhone, choose Save to Files, or send it by Mail or AirDrop." : "The file downloads to this device." })));
  Promise.all([exportData(), loadScript(LIB.xlsx), loadScript(LIB.jspdf).then(() => loadScript(LIB.autotable))])
    .then(([data]) => { X = data; describe(); })
    .catch((e) => { info.textContent = e.message; });
}
/* ---------- Apple Health: prompt new iPhone users ---------- */
const healthOn = () => { const t = (S.me?.tokens || []).find((x) => x.name === HKEY); return !!(t && t.last_used_at); };
function healthPrompt(force) {
  if (!IS_IOS || healthOn() || !S.me) return;
  if (!force && store.get("chop_health_prompt", 0)) return;
  store.set("chop_health_prompt", 1);
  const tried = (S.me.tokens || []).some((t) => t.name === HKEY);
  openSheet("Bring in your steps", h("div", { style: "display:grid;gap:12px" },
    h("div", { class: "sub", text: "Chop reads your daily steps from Apple Health (they feed your maintenance estimate) and saves your weight and food back to it. One shortcut does it all, about a minute to set up." }),
    h("div", { class: "group", style: "margin:0" },
      cell("download-simple", "k", "1. Add the Chop Health shortcut", "Opens Shortcuts. Tap Add Shortcut, then come back here.",
        h("a", { class: "btn k sm", style: "text-decoration:none", href: CFG.healthShortcutUrl, target: "_blank", onclick: () => { store.set("chop_hs_added", 1); store.set("chop_hs_ver", CFG.healthShortcutVersion || 1); } }, "Add")),
      cell("link", "p", "2. Connect", "Chop runs it once to link your account. Tap Allow when iPhone asks about Health.",
        h("button", { class: "btn ghost sm", text: tried ? "Try again" : "Connect", onclick: () => { closeSheet(); connectHealth(); } })),
      ...(CFG.healthExtrasUrl ? [cell("plus-circle", "f", "Optional: Chop Health Extras", "Also reads weight from scales, food from other apps and your cycle. Add it before Connect.", h("a", { class: "btn ghost sm", style: "text-decoration:none", href: CFG.healthExtrasUrl, target: "_blank", onclick: () => store.set("chop_hx", true) }, "Add"))] : []),
      cell("clock-clockwise", "c", "3. Make it automatic", "Optional: a nightly automation keeps it in sync even when Chop is closed", h("button", { class: "btn ghost sm", text: "Show me", onclick: automationSheet }))),
    h("button", { class: "btn ghost", style: "width:100%", text: "Not now", onclick: closeSheet }),
    h("div", { class: "sub", style: "text-align:center", text: "It's always in You \u2192 Apple Health." })));
}
function renderHealthCard() {
  const c = $("healthcard"); clear(c);
  const show = IS_IOS && S.me && !healthOn() && !store.get("chop_health_card_off", 0);
  c.hidden = !show; if (!show) return;
  c.append(h("div", { class: "ic" }, icon("heartbeat", "duotone")),
    h("div", null, h("b", { text: "Connect Apple Health" }), h("div", { class: "sub", text: "Steps in, weight and food out. About a minute." })),
    h("button", { class: "icon-btn", "aria-label": "Hide", style: "width:34px;height:34px;font-size:15px", onclick: () => { store.set("chop_health_card_off", 1); renderHealthCard(); toast("It's in You \u2192 Apple Health whenever you want it"); } }, icon("x", "bold")),
    h("div", { class: "acts" }, h("button", { class: "btn k sm", text: "Set it up", onclick: () => healthPrompt(true) })));
}
function extrasCell() {
  const on = extrasOn(), at = S.me?.profile?.health_extras_at;
  const sw = h("input", { type: "checkbox", "aria-label": "Chop Health Extras" }); sw.checked = on;
  sw.addEventListener("change", () => { store.set("chop_hx", sw.checked); renderYou(); toast(sw.checked ? "Extras will run after each sync" : "Extras off"); });
  return h("div", null,
    cell("plus-circle", "c", "Extras: weight, other apps' food, cycle", on ? (at ? "On. Last read " + shortD(at) + ". Runs after each sync." : "On. Runs after each sync. Add the shortcut first if you haven't.") : "Off. Add Chop Health Extras, then turn this on.", h("span", { class: "switch" }, sw, h("span"))),
    !at ? cell("download-simple", "c", "Get Chop Health Extras", "Read-only. It never changes your Health data.", h("a", { class: "btn ghost sm", style: "text-decoration:none", href: CFG.healthExtrasUrl, target: "_blank", onclick: () => store.set("chop_hx", true) }, "Add")) : null);
}
// The version on this phone: what the shortcut last reported (v3+ sends it), else 2 if it ever sent extras, else 1.
const phoneShortcutV = () => S.me?.profile?.health_shortcut_v || (S.me?.profile?.health_extras_at ? 2 : 1);
const needsShortcutUpdate = () => IS_IOS && Math.max(phoneShortcutV(), store.get("chop_hs_ver", 1)) < (CFG.healthShortcutVersion || 1);
function updateSheet() {
  openSheet("Update Chop Health", h("div", { style: "display:grid;gap:14px" },
    h("ol", { class: "steps" },
      h("li", { text: "Open Shortcuts, press and hold Chop Health, and tap Delete." }),
      h("li", { text: "Come back here and tap Get the new version, then Add Shortcut." }),
      h("li", { text: "Tap Sync now. You don't need to reconnect: your key stays on this phone." })),
    h("a", { class: "btn k", style: "text-decoration:none", href: CFG.healthShortcutUrl, target: "_blank", onclick: () => store.set("chop_hs_ver", CFG.healthShortcutVersion || 1) }, icon("download-simple"), "Get the new version"),
    h("div", { class: "sub", text: "If you skip step 1, the new one is called \"Chop Health 2\". Delete the old one and rename it to Chop Health, because Chop runs it by that name." })));
}
// What the phone shortcut reads from Apple Health (Chop tells it on each sync; nothing to edit on the phone).
function healthReadCells() {
  const hr = S.me?.profile?.health_read || {};
  const sw = (key, on, ic, color, title, sub) => {
    const c = h("input", { type: "checkbox", "aria-label": title }); c.checked = on;
    c.addEventListener("change", () => act(() => tool("set_profile", { health_read: { [key]: c.checked } }), c.checked ? title + ": on" : title + ": off"));
    return cell(ic, color, title, sub, h("span", { class: "switch" }, c, h("span")));
  };
  return [
    h("div", { class: "cell", style: "display:block" }, h("div", { class: "sub", text: "Also read from Apple Health on each sync. Steps are always read." })),
    sw("weight", hr.weight !== false, "scales", "p", "Weight from scales and other apps", "Fills in days you didn't weigh in here"),
    sw("food", hr.food !== false, "devices", "c", "Food from other apps", "Counts toward maintenance only on days you didn't log in Chop"),
    sw("cycle", hr.cycle === true, "drop", "f", "Cycle", "Shows your cycle phase on Today. Only you see it."),
  ];
}
function automationSheet() {
  openSheet("Make it automatic", h("div", { style: "display:grid;gap:14px" },
    h("div", { class: "sub", text: "Optional. Chop already syncs whenever you tap Sync or log a weigh-in. This one-time setup also syncs every night when Chop is closed." }),
    h("ol", { class: "steps" },
      h("li", { text: "Open Shortcuts and tap Automation at the bottom." }),
      h("li", { text: "Tap + (or New Automation), then Time of Day." }),
      h("li", { text: "Set 23:55 and Daily. Choose Run Immediately and turn off Notify When Run. Tap Next." }),
      h("li", { text: "Pick Chop Health. If you use Chop Health Extras, add a second Run Shortcut for it. Then Done." }),
      h("li", { text: "Tap the new automation and run it once to check it works." })),
    h("div", { class: "sub", text: "If a night's run ever fails, iPhone may have been locked. Move the time to when you're usually still on your phone, like 22:00. Saving your weigh-in also syncs." }),
    h("a", { class: "btn k", href: "shortcuts://", style: "text-decoration:none" }, icon("arrow-square-out"), "Open Shortcuts")));
}
function targetsSheet() {
  const p = P();
  openSheet("Daily targets", h("div", { style: "display:grid;gap:12px" }, h("div", { class: "g2" }, fld("t-k", "Calorie goal", p.k, { inputmode: "decimal" }), fld("t-ce", "Ceiling (optional)", p.ceiling, { inputmode: "decimal" })),
    h("div", { class: "g2" }, fld("t-p", "Protein g", p.p, { inputmode: "decimal" }), fld("t-c", "Carbs g", p.c, { inputmode: "decimal" })), h("div", { class: "g2" }, fld("t-f", "Fat g", p.f, { inputmode: "decimal" }), fld("t-b", "Chicken bone share %", r1(p.bone_share * 100), { inputmode: "decimal" })),
    h("div", { class: "sub", text: "Changes apply to today too." }),
    h("button", { class: "btn k", text: "Save", onclick: () => { const v = { k: num($("t-k").value), p: num($("t-p").value), c: num($("t-c").value), f: num($("t-f").value), ceiling: num($("t-ce").value), bone_share: (num($("t-b").value) ?? 18.8) / 100 }; if ([v.k, v.p, v.c, v.f].some((x) => x == null)) return; closeSheet(); act(() => tool("set_targets", v), "Targets saved"); } })));
}
function profileSheet() {
  const p = P(); const sex = h("select", { id: "pr-sex" }, h("option", { value: "", text: "Choose" }), h("option", { value: "male", text: "Male" }), h("option", { value: "female", text: "Female" })); sex.value = p.sex || "";
  openSheet("About you", h("div", { style: "display:grid;gap:12px" }, fld("pr-name", "Name", p.display_name), h("div", { class: "g2" }, fld("pr-h", "Height (cm)", p.height_cm, { inputmode: "decimal" }), fld("pr-a", "Age", p.age, { inputmode: "numeric" })),
    h("div", { class: "g2" }, h("div", null, h("label", { class: "f", for: "pr-sex", text: "Sex (for the base estimate)" }), sex), fld("pr-bf", "Body fat % (optional)", p.body_fat_pct, { inputmode: "decimal", placeholder: "Estimated if blank" })),
    fld("pr-tz", "Time zone", p.tz || Intl.DateTimeFormat().resolvedOptions().timeZone),
    h("div", { class: "sub", text: "Used only for the starting maintenance estimate. Your logged days take over as they build up." }),
    h("button", { class: "btn k", text: "Save", onclick: () => { const v = { display_name: $("pr-name").value.trim(), height_cm: num($("pr-h").value), age: num($("pr-a").value), sex: sex.value || undefined, body_fat_pct: num($("pr-bf").value) ?? undefined, tz: $("pr-tz").value.trim() }; closeSheet(); act(() => tool("set_profile", v), "Saved"); } })));
}
function providerSheet() {
  const sel = h("select", { id: "pv-p" }, ...Object.keys(PNAME).map((k) => h("option", { value: k, text: PNAME[k] })));
  const model = h("input", { id: "pv-m", value: MODELS.gemini }); sel.addEventListener("change", () => { model.value = MODELS[sel.value]; });
  openSheet("Link an AI", h("div", { style: "display:grid;gap:12px" }, h("div", null, h("label", { class: "f", for: "pv-p", text: "Provider" }), sel), h("div", null, h("label", { class: "f", for: "pv-m", text: "Model" }), model), fld("pv-k", "API key", "", { type: "password", autocomplete: "off", placeholder: "Paste your key" }),
    h("div", { class: "sub", text: "Keys are encrypted on the server and never shown again. If an AI runs out or errors, Chop tries the next one in your list." }),
    h("button", { class: "btn k", text: "Link", onclick: () => { const v = { provider: sel.value, model: model.value.trim(), key: $("pv-k").value.trim() }; if (!v.model || !v.key) return; closeSheet(); act(() => api("/api/providers", v), "AI linked"); } })));
}

/* ---------- tabs + render ---------- */
function render() {
  document.querySelectorAll("[data-view]").forEach((s) => { s.hidden = s.dataset.view !== S.tab; });
  document.querySelectorAll("nav.tabbar button").forEach((b) => b.dataset.tab === S.tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  $("title").textContent = { today: "Today", foods: "Foods", trends: "Trends", you: "You" }[S.tab];
  if (S.tab !== "today") $("pre").textContent = { foods: "Your saved rates", trends: "Weight, maintenance and days", you: "Targets, AI and connections" }[S.tab];
  $("avatar").textContent = (P().display_name || session?.user?.email || "?").trim()[0].toUpperCase();
  $("range").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.r === S.range)));
  $("sort").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.s === "desc") === S.desc)));
  $("fseg").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.f === S.ff)));
  if (S.tab === "today") renderToday(); else if (S.tab === "foods") renderFoods(); else if (S.tab === "trends") renderTrends(); else renderYou();
}
function go(t) { S.tab = t; try { history.replaceState(null, "", "#" + t); } catch {} render(); window.scrollTo({ top: 0, behavior: "smooth" }); }

document.querySelectorAll("nav.tabbar button").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
window.addEventListener("hashchange", () => { const x = location.hash.slice(1); if (TABS.includes(x) && x !== S.tab) { S.tab = x; render(); } });
$("avatar").addEventListener("click", () => go("you"));
$("send").addEventListener("click", send);
$("msg").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
$("manual").addEventListener("click", manualSheet);
$("log-workout").addEventListener("click", workoutSheet);
$("add-steps").addEventListener("click", stepsSheet);
$("photo").addEventListener("change", (e) => onPhoto(e.target.files && e.target.files[0]));
$("fq").addEventListener("input", (e) => { S.fq = e.target.value; renderFoods(); });
$("cookbtn").addEventListener("click", cookSheet);
$("fseg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.ff = b.dataset.f; render(); });
$("fadd").addEventListener("click", () => foodSheet({ id: null, name: "", aliases: [], basis: "g", per: 100, confidence: "label" }));
$("range").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.range = b.dataset.r; render(); });
$("sort").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.desc = b.dataset.s === "desc"; S.page = 1; render(); });
$("btn-weigh").addEventListener("click", () => { const kg = num($("w-kg").value); if (kg == null || kg < 25 || kg > 300) { toast("Enter your weight in kg, like 76.14"); return; } weighIn(kg); });
$("scrim").addEventListener("click", closeSheet);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("sheet").classList.contains("on")) closeSheet(); }, true);
$("signout").addEventListener("click", async () => { await sb?.auth.signOut(); location.reload(); });

/* voice: the browser's speech recognition where it exists (Safari and Chrome) */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR) { const rec = new SR(); rec.lang = navigator.language || "en-GB"; rec.interimResults = true; let on = false; $("mic").hidden = false;
  rec.onresult = (e) => { let fin = "", part = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t; else part += t; } const p = $("partial"); p.hidden = !part; p.textContent = part; if (fin) { const m = $("msg"); m.value = (m.value ? m.value.replace(/\s+$/, "") + " " : "") + fin.trim(); } };
  rec.onend = () => { on = false; $("mic").setAttribute("aria-pressed", "false"); $("partial").hidden = true; };
  $("mic").addEventListener("click", () => { if (on) { rec.stop(); return; } try { rec.start(); on = true; $("mic").setAttribute("aria-pressed", "true"); } catch {} }); }

/* ---------- appearance ---------- */
const THEME_BG = { light: "#EFEBE1", dark: "#14100C" };
function applyTheme(t) {
  const root = document.documentElement;
  if (t === "light" || t === "dark") root.setAttribute("data-theme", t); else root.removeAttribute("data-theme");
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = THEME_BG[t] || ((m.media || "").includes("dark") ? THEME_BG.dark : THEME_BG.light); });
  store.set("chop_theme", t);
}
applyTheme(store.get("chop_theme", "system"));

/* ---------- loading ---------- */
function hideLoader() { const l = $("loader"); if (l && !l.classList.contains("out")) { l.classList.add("out"); setTimeout(() => l.remove(), 400); } }
let busyN = 0;
function busy(title, sub) { busyN++; $("busy-t").textContent = title || "Working…"; $("busy-s").textContent = sub || ""; $("busy").classList.add("on"); let done = false; return () => { if (done) return; done = true; busyN = Math.max(0, busyN - 1); if (!busyN) $("busy").classList.remove("on"); }; }
async function withBusy(title, fn, sub) { const end = busy(title, sub); try { return await fn(); } finally { end(); } }
const copy = async (text, ok = "Copied") => { try { await navigator.clipboard.writeText(text); toast(ok); } catch { toast("Couldn't copy. Press and hold the text to copy it."); } };

/* ---------- first-run welcome + guided tour ---------- */
const SLIDES = [
  ["chat-circle-text", "k", "Log food like you'd text a friend", "Type “284g cassava, 2 chicken patties”. Your AI reads it; Chop does every calculation from your saved labels."],
  ["scales", "p", "A fresh day every morning", "Chop starts a new day at 6 am. Weigh in whenever you like: each weigh-in, or a smart scale in Apple Health, sharpens your maintenance estimate."],
  ["sneaker-move", "c", "Steps and workouts count", "Apple Health sends your steps. Log anything your phone can't see, like swimming. Chop learns your real maintenance over time."],
  ["sparkle", "f", "Works with any AI", "Chop's free AI reads your messages from day one. Link your own any time, or keep chatting in ChatGPT or Claude. They all share one log."],
];
function showWelcome() {
  const w = $("welcome"); clear(w); w.hidden = false;
  const slides = h("div", { class: "slides" }, ...SLIDES.map(([ic, c, t, p]) => h("div", { class: "slide" }, h("div", { class: "art", style: `background:var(--${c}T);color:var(--${c}2)` }, icon(ic)), h("h1", { text: t }), h("p", { text: p }))));
  const dots = h("div", { class: "dots" }, ...SLIDES.map((_, i) => h("i", { class: i ? "" : "on" })));
  const next = h("button", { class: "btn k", text: "Next" });
  const at = () => Math.round(slides.scrollLeft / slides.clientWidth);
  const sync = () => { const i = at(); [...dots.children].forEach((d, j) => d.classList.toggle("on", j === i)); next.textContent = i === SLIDES.length - 1 ? "Show me around" : "Next"; };
  slides.addEventListener("scroll", () => requestAnimationFrame(sync));
  next.addEventListener("click", () => { const i = at(); if (i < SLIDES.length - 1) slides.scrollTo({ left: (i + 1) * slides.clientWidth, behavior: "smooth" }); else { w.hidden = true; startTour(); } });
  w.append(slides, dots, h("div", { class: "bar" }, h("button", { class: "btn ghost", text: "Skip", onclick: () => { w.hidden = true; store.set("chop_tour_done", 1); setTimeout(() => healthPrompt(), 300); } }), next));
}
const TOUR = [
  { tab: "today", el: () => (!$("weighcard").hidden ? $("weighcard") : $("hero")), t: "A new day at 6 am", p: "Each day starts on its own at 6 am, so late-night snacks count to the day before. Weigh in whenever you like; it's optional." },
  { tab: "today", el: () => $("hero"), t: "Your day at a glance", p: "The big number is what's left of your calorie goal. The rings are calories, protein, carbs and fat, filling as you log." },
  { tab: "today", el: () => $("composer"), t: "Tell Chop what you ate", p: "Type or dictate it, or snap a nutrition label. You'll see a preview with every number before anything is saved." },
  { tab: "today", el: () => $("movecard"), t: "Movement", p: "Steps arrive from Apple Health. Log a workout your phone missed and it counts toward your estimate." },
  { tab: "today", el: () => $("foodcard"), t: "Fix anything", p: "Tap any item to change the amount or remove it. The totals update straight away." },
  { tab: "foods", el: () => $("foodlib"), t: "Your foods and rates", p: "Every food you log is saved with its label rate. Send a new label photo and the rate updates from today; past days stay as they were." },
  { tab: "trends", el: () => $("weightcard"), t: "Trends, not single days", p: "The line is your 7-day average. Your maintenance estimate sits below it, hidden until you choose to see it." },
  { tab: "you", el: () => $("g-ai"), t: "Your AI (optional)", p: "Chop's free AI reads your messages from day one. For no daily limit, sign in with OpenRouter, add your own Gemini key, or chat from ChatGPT or Claude." },
];
let tourI = 0;
function startTour() { tourI = 0; $("tour").hidden = false; showStep(); }
function endTour() { $("tour").hidden = true; clear($("tour")); store.set("chop_tour_done", 1); go("today"); setTimeout(() => healthPrompt(), 500); }
function showStep() {
  const st = TOUR[tourI], box = $("tour"); if (!st) return endTour();
  if (S.tab !== st.tab) go(st.tab);
  setTimeout(() => {
    const el = st.el(); if (!el) { tourI++; return showStep(); }
    el.scrollIntoView({ block: "center", behavior: "instant" in window ? "instant" : "auto" });
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect(), pad = 8, vh = window.innerHeight;
      clear(box);
      const hole = h("div", { class: "hole", style: `top:${r.top - pad}px;left:${r.left - pad}px;width:${r.width + pad * 2}px;height:${Math.min(r.height, vh * 0.6) + pad * 2}px` });
      const last = tourI === TOUR.length - 1;
      const tip = h("div", { class: "tip", role: "dialog", "aria-label": st.t },
        h("div", { class: "sub", text: `${tourI + 1} of ${TOUR.length}` }), h("h3", { text: st.t }), h("p", { text: st.p }),
        h("div", { class: "row between" }, h("button", { class: "btn ghost sm", text: "Skip", onclick: endTour }),
          h("div", { class: "row", style: "gap:8px" }, tourI ? h("button", { class: "btn ghost sm", text: "Back", onclick: () => { tourI--; showStep(); } }) : "",
            last ? (S.me?.shared_ai ? h("button", { class: "btn k sm", text: "Done", onclick: endTour }) : h("button", { class: "btn k sm", text: "Link an AI", onclick: () => { endTour(); go("you"); linkAI(); } })) : h("button", { class: "btn k sm", text: "Next", onclick: () => { tourI++; showStep(); } }))));
      box.append(hole, tip);
      const below = r.bottom + pad + 16, th = tip.offsetHeight;
      tip.style.top = (below + th < vh - 20 ? below : Math.max(16, r.top - pad - 16 - th)) + "px";
    });
  }, S.tab === st.tab ? 30 : 260);
}
window.addEventListener("resize", () => { if (!$("tour").hidden) showStep(); });

/* ---------- Link an AI ---------- */
const LOG_RULES = `How to log my food (follow these every time):
1. Before logging anything, look the food up in my saved foods and use that exact rate. If it isn't saved, ask me for the nutrition label, or use a reputable source (USDA FoodData Central, or the FAO/INFOODS West African food table for Ghanaian dishes), tell me it's an estimate, and offer to save it.
2. Never do the maths yourself. Give Chop the food and the amount (grams, or a count) and let it calculate.
3. Chicken with bone: use the raw weight I give; Chop takes off the usual bone share unless I tell you the bone weight. If I air-fried it and mention drip, log the drip grams too.
4. "Can I fit X?" or "How much X can I have?" means plan only. Don't log it.
5. A number on its own, like 76.4, is my morning weigh-in. It closes yesterday: show yesterday's totals against my goal, the change in weight, and how the day compared with my estimated maintenance, in plain neutral words.
6. If I send a new label for a food I've saved, update that food's rate (it applies from today; past days keep their numbers).
7. After every log, reply with a short table (item, kcal, protein, carbs, fat), then what's left of my calorie goal. Only mention my ceiling once I'm past the goal. No extra commentary unless I ask.
8. Workouts my phone can't see (swimming, football) get logged as activities. Talk about movement in steps and minutes, not calories burned.
9. Only give my maintenance estimate when I ask, or when a day closes.
10. Keep it neutral about food: no warnings, guilt or praise.
11. If an amount is unclear (raw or cooked, how many grams), ask me one short question before logging.`;
const CONNECT_PROMPT = (app) => `I use an app called Chop to track my food, weight and steps. I want to log my meals by chatting with you here in ${app}, and have them save to Chop.

Chop gave me a private connector link. I'll paste it into the connector settings myself, so don't ask me to share it here.

Please:
1. Walk me through adding a custom connector in ${app}, one step at a time. Ask me which device I'm on and what I can see if anything doesn't match. Wait for me to say "done" before the next step. Authentication: none (the link already has my key in it). Name it "Chop".
2. When it's added, check it works by reading my day from Chop and telling me what you see.
3. Then help me save the rules below as custom instructions (or project instructions) so they apply in every chat. From now on, follow them whenever I tell you what I ate.

${LOG_RULES}`;
const KEY_STEPS = {
  gemini: { name: "Google Gemini", site: "Google AI Studio", note: "Free allowance, enough for personal logging.", url: "https://aistudio.google.com/apikey", steps: ["Open Google AI Studio and sign in with your Google account.", "Tap “Create API key” (pick any project if asked).", "Copy the key (it starts with AIza) and paste it below."] },
  openai: { name: "OpenAI (ChatGPT)", site: "OpenAI API keys", note: "Pay as you go. Separate from a ChatGPT Plus subscription; needs a little prepaid credit.", url: "https://platform.openai.com/api-keys", steps: ["Open the OpenAI API keys page and sign in.", "Add a small amount of credit under Billing if you haven't.", "Tap “Create new secret key”, copy it, and paste it below."] },
  anthropic: { name: "Anthropic (Claude)", site: "Claude Console", note: "Pay as you go. Separate from a Claude Pro plan; needs a little prepaid credit.", url: "https://console.anthropic.com/settings/keys", steps: ["Open the Claude Console and sign in.", "Add a small amount of credit under Billing if you haven't.", "Tap “Create Key”, copy it, and paste it below."] },
};
const KEY_PROMPT = (name, url) => `I'm setting up an app called Chop and it needs an API key from ${name}. Walk me through getting one, step by step, on my phone. Start at ${url}. Wait for me after each step, and if I get stuck ask me what I can see on the screen. Don't ask me to share the key with you; I'll paste it into Chop myself. Keep each step short.`;
const OR_PROMPT = `I'm setting up an app called Chop. It lets me sign in with OpenRouter so it can use an AI (like GPT, Gemini or Claude) to read what I eat. Explain briefly what OpenRouter is, then walk me through creating a free OpenRouter account, and tell me which free models are good for reading short text. Wait for me after each step. Don't ask me for any keys or passwords.`;

function linkAI() {
  const opt = (ic, c, title, sub, badge, fn) => h("button", { class: "opt", onclick: fn }, h("div", { class: "ic", style: `background:var(--${c}T);color:var(--${c}2)` }, icon(ic)), h("div", null, h("b", null, title, badge ? h("span", { class: "badge", text: badge }) : ""), h("div", { class: "t2", text: sub })), h("i", { class: "ph ph-caret-right muted" }));
  openSheet("Link an AI", h("div", { style: "display:grid;gap:10px" },
    h("div", { class: "sub", style: "margin-bottom:4px", text: (S.me?.shared_ai ? "Optional: Chop's free AI already reads your messages, with a daily limit. Linking your own removes the limit. " : "Your AI reads what you type and your label photos. ") + "Chop does all the maths, so switching AI never changes your numbers." }),
    opt("sign-in", "k", "Sign in with OpenRouter", "One login, then pick GPT, Gemini, Claude or a free model. No keys to copy.", "Easiest", openRouterSheet),
    opt("key", "p", "Use my own key", "Step-by-step for a free Gemini key, or OpenAI or Anthropic.", null, ownKeySheet),
    opt("chats-circle", "c", "Keep chatting in ChatGPT or Claude", "Log from the AI app you already pay for. Chop shows up inside it.", null, inChatSheet)));
}
const back = () => h("button", { class: "backlink", onclick: linkAI }, icon("caret-left", "bold"), "All options");

/* OpenRouter: OAuth with PKCE (openrouter.ai/docs/use-cases/oauth-pkce) */
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function startOpenRouter() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48))), state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  store.set("chop_or", { verifier, state, at: Date.now() });
  const cb = location.origin + location.pathname + "?or=1";
  location.href = "https://openrouter.ai/auth?" + new URLSearchParams({ callback_url: cb, code_challenge: challenge, code_challenge_method: "S256", state, key_label: "Chop" });
}
async function finishOpenRouter() {
  const q = new URLSearchParams(location.search); if (!q.get("or")) { if (location.search) try { history.replaceState(null, "", location.pathname + (location.hash || "#today")); } catch {} return; }
  history.replaceState(null, "", location.pathname + "#you"); S.tab = "you";
  const saved = store.get("chop_or", null); store.set("chop_or", null);
  const code = q.get("code");
  if (!code) { toast("OpenRouter sign-in was cancelled."); return; }
  if (!saved || (q.get("state") && q.get("state") !== saved.state)) { toast("That sign-in didn't match. Please try again."); return; }
  try {
    const r = await withBusy("Connecting OpenRouter…", () => api("/api/openrouter", { code, code_verifier: saved.verifier }), "This takes a few seconds");
    await reload(); toast("OpenRouter connected"); modelPicker(r.id, r.model);
  } catch (e) { showProblem("OpenRouter didn't connect", e.message); }
}
function openRouterSheet() {
  openSheet("Sign in with OpenRouter", back(), h("div", { style: "display:grid;gap:14px" },
    h("ol", { class: "steps" }, h("li", { text: "Tap Continue. OpenRouter opens; sign in or create a free account." }), h("li", { text: "Tap Authorize to let Chop use it." }), h("li", { text: "You come straight back here. Pick which AI you want (free ones are marked)." })),
    h("div", { class: "sub", text: "Usage is billed to your own OpenRouter account. Free models cost nothing; you can add credit there later for the paid ones." }),
    h("button", { class: "btn k", onclick: startOpenRouter }, icon("sign-in", "bold"), "Continue with OpenRouter"),
    h("details", null, h("summary", { class: "sub", style: "cursor:pointer", text: "New to this? Let your AI explain it" }),
      h("div", { class: "prompt", style: "margin-top:8px", text: OR_PROMPT }), h("button", { class: "btn ghost sm", style: "margin-top:8px", onclick: () => copy(OR_PROMPT, "Prompt copied. Paste it into ChatGPT, Claude or Gemini") }, icon("copy"), "Copy prompt"))));
}
let MODEL_CACHE = null;
async function modelPicker(id, current) {
  let free = true, q = "";
  const list = h("div", { class: "mlist" }, h("div", { class: "row", style: "gap:10px;padding:16px" }, h("div", { class: "spin" }), h("span", { class: "sub", text: "Loading models…" })));
  const draw = () => {
    clear(list);
    const rows = (MODEL_CACHE || []).filter((m) => (!free || m.free) && (!q || (m.name + " " + m.id).toLowerCase().includes(q))).slice(0, 120);
    if (!rows.length) list.append(h("div", { class: "sub", style: "padding:14px", text: "No models match." }));
    rows.forEach((m) => list.append(h("button", { class: "mrow", "aria-pressed": String(m.id === current), onclick: async () => { closeSheet(); await withBusy("Saving…", () => api("/api/providers", { id, model: m.id })); await reload(); toast(m.name + " selected"); } },
      h("div", null, h("b", { text: m.name }), h("div", { class: "t2", text: m.id + (m.vision ? " · reads photos" : "") })), m.free ? h("span", { class: "badge", text: "Free" }) : h("span", { class: "t2", text: m.price }))));
  };
  const search = h("input", { placeholder: "Search GPT, Gemini, Claude…", "aria-label": "Search models" }); search.addEventListener("input", () => { q = search.value.trim().toLowerCase(); draw(); });
  const tog = h("input", { type: "checkbox", checked: true, "aria-label": "Free only" }); tog.addEventListener("change", () => { free = tog.checked; draw(); });
  openSheet("Pick your AI", h("div", { class: "sub", text: "Chop sends it your short food messages. A fast model is plenty; pick one that reads photos if you want label scanning." }),
    h("div", { class: "row", style: "margin-top:10px;gap:10px" }, search, h("label", { class: "row", style: "gap:8px;flex:none;font-size:14px" }, h("span", { class: "switch" }, tog, h("span")), "Free")), list);
  if (!MODEL_CACHE) {
    try {
      const j = await (await fetch("https://openrouter.ai/api/v1/models")).json();
      MODEL_CACHE = (j.data || []).map((m) => { const p = +(m.pricing?.prompt || 0), c = +(m.pricing?.completion || 0); return { id: m.id, name: m.name || m.id, free: m.id.endsWith(":free") || (p === 0 && c === 0), vision: (m.architecture?.input_modalities || []).includes("image"), price: "$" + ((p * 400 + c * 150) * 1000).toFixed(2) + "/1k msgs" }; })
        .sort((a, b) => { const top = (x) => /^(openai\/gpt|google\/gemini|anthropic\/claude)/.test(x.id) ? 0 : 1; return top(a) - top(b) || a.name.localeCompare(b.name); });
    } catch { MODEL_CACHE = [{ id: "openrouter/auto", name: "Auto (OpenRouter picks)", free: false, vision: true, price: "varies" }]; }
  }
  draw();
}

/* Own key: step by step, or let an AI walk you through it */
function ownKeySheet() {
  let prov = "gemini";
  const body = h("div", { style: "display:grid;gap:14px" });
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Provider" }, ...Object.keys(KEY_STEPS).map((k) => h("button", { "aria-pressed": String(k === prov), "data-k": k, text: k === "gemini" ? "Gemini (free)" : k === "openai" ? "OpenAI" : "Anthropic" })));
  const draw = () => {
    const k = KEY_STEPS[prov]; clear(body);
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.k === prov)));
    const key = h("input", { type: "password", autocomplete: "off", placeholder: "Paste your key", "aria-label": "API key" });
    body.append(h("div", { class: "sub", text: k.note }),
      h("ol", { class: "steps" }, ...k.steps.map((t) => h("li", { text: t }))),
      h("a", { class: "btn ghost sm", href: k.url, target: "_blank", rel: "noopener", style: "text-decoration:none;justify-self:start" }, icon("arrow-square-out"), "Open " + k.site),
      key,
      h("button", { class: "btn k", onclick: async () => {
        const v = key.value.trim(); if (v.length < 12) { toast("Paste the whole key"); return; }
        closeSheet();
        try { await withBusy("Linking " + k.name + "…", async () => { await api("/api/providers", { provider: prov, model: MODELS[prov], key: v }); await reload(); const p = (S.me?.providers || []).filter((x) => x.provider === prov).pop(); if (p) { const t = await api("/api/providers/test", { id: p.id }); if (!t.ok) throw new Error("Linked, but the test failed: " + t.error); } await reload(); }, "Checking it works"); toast(k.name + " linked and working"); }
        catch (e) { showProblem("Almost there", e.message); }
      } }, icon("link", "bold"), "Link and test"),
      h("details", null, h("summary", { class: "sub", style: "cursor:pointer", text: "Prefer a guide? Let your AI walk you through it" }),
        h("div", { class: "prompt", style: "margin-top:8px", text: KEY_PROMPT(k.name, k.url) }), h("button", { class: "btn ghost sm", style: "margin-top:8px", onclick: () => copy(KEY_PROMPT(k.name, k.url), "Prompt copied. Paste it into your AI") }, icon("copy"), "Copy prompt")));
  };
  seg.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { prov = b.dataset.k; draw(); } });
  openSheet("Use my own key", back(), seg, h("div", { style: "height:12px" }), body); draw();
}

/* Use Chop inside ChatGPT or Claude: one-tap link + a setup prompt the AI follows */
function inChatSheet() {
  let app = "Claude";
  const body = h("div", { style: "display:grid;gap:14px" });
  const seg = h("div", { class: "seg", role: "group", "aria-label": "App" }, h("button", { "aria-pressed": "true", "data-a": "Claude", text: "Claude" }), h("button", { "aria-pressed": "false", "data-a": "ChatGPT", text: "ChatGPT" }));
  const steps = { Claude: ["On claude.ai or the desktop app: Settings → Connectors → Add custom connector.", "Name: Chop. URL: paste your link. Leave authentication off (or OAuth fields blank). Add.", "Turn Chop on in a chat (the tools or connectors menu), then say “76.4” or “2 eggs and 150g rice”."],
                  ChatGPT: ["On chatgpt.com: Settings → Apps & Connectors → Advanced settings, and turn on Developer mode.", "Back in Apps & Connectors, tap Create. Name: Chop. URL: paste your link. Authentication: none. Create.", "In a new chat, add Chop from the + menu, then tell it what you ate."] };
  const draw = (link) => {
    clear(body);
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.a === app)));
    body.append(h("div", { class: "sub", text: `Uses the ${app} plan you already have; no API key. Custom connectors need a plan that allows them.` }));
    if (!link) body.append(h("button", { class: "btn k", onclick: async () => { try { const r = await withBusy("Making your private link…", () => api("/api/tokens", { name: app })); await reload(); draw(API() + "/mcp?key=" + r.token); } catch (e) { toast(e.message); } } }, icon("link", "bold"), "Make my " + app + " link"));
    else body.append(h("div", { class: "code", text: link }), h("div", { class: "row", style: "gap:8px;flex-wrap:wrap" }, h("button", { class: "btn k sm", onclick: () => copy(link, "Link copied") }, icon("copy"), "Copy link")), h("div", { class: "flag", text: "Keep this link private. It logs straight into your account. You can revoke it under You → Connections." }));
    body.append(h("div", { class: "sub", style: "font-weight:650;color:var(--ink);margin-top:4px", text: "Step by step" }), h("ol", { class: "steps" }, ...steps[app].map((t) => h("li", { text: t }))),
      h("div", { class: "sub", style: "font-weight:650;color:var(--ink);margin-top:4px", text: "Or let " + app + " set it up with you" }),
      h("div", { class: "sub", text: "Paste this prompt into " + app + ". It walks you through connecting, then saves Chop's logging rules so every chat logs the same way." }),
      h("div", { class: "prompt", text: CONNECT_PROMPT(app) }), h("button", { class: "btn ghost sm", style: "justify-self:start", onclick: () => copy(CONNECT_PROMPT(app), "Prompt copied. Paste it into " + app) }, icon("copy"), "Copy setup prompt"));
  };
  seg.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { app = b.dataset.a; draw(); } });
  openSheet("Chat in ChatGPT or Claude", back(), seg, h("div", { style: "height:12px" }), body); draw();
}
function showProblem(title, msg) {
  const m = String(msg || "");
  const hint = /PROVIDER_SECRET/.test(m) ? "The app owner still needs to add the encryption secret on the server. Your key wasn't saved." : /401|invalid|incorrect|API key/i.test(m) ? "The key looks wrong. Copy it again and paste the whole thing." : /402|credit|quota|billing/i.test(m) ? "That account has no credit left. Add credit there, or pick a free model." : "";
  openSheet(title, h("div", { style: "display:grid;gap:12px" }, hint ? h("div", { text: hint }) : "", h("div", { class: "flag", text: m }), h("button", { class: "btn k", text: "OK", onclick: closeSheet })));
}

/* ---------- auth screen ---------- */
let signup = false, recoveryUser = null, authStarted = false, authVersion = 0;
const recoveryKey = "chop_password_recovery";
const initialHash = new URLSearchParams(location.hash.slice(1));
const initialQuery = new URLSearchParams(location.search);
let awaitingRecovery = initialHash.get("type") === "recovery";
let callbackError = initialHash.has("error") || initialHash.has("error_code") ||
  initialQuery.has("error") || initialQuery.has("error_code");
function rememberRecovery(id) {
  try { if (id) sessionStorage.setItem(recoveryKey, id); else sessionStorage.removeItem(recoveryKey); } catch {}
}
function rememberedRecovery() { try { return sessionStorage.getItem(recoveryKey); } catch { return null; } }
function showAuth() { hideLoader(); $("auth").hidden = false; $("app").hidden = true; $("tabbar").hidden = true; }
function showApp() { $("auth").hidden = true; $("app").hidden = false; $("tabbar").hidden = false; }
function setSignup(value) {
  signup = value;
  $("a-go").textContent = signup ? "Create account" : "Sign in";
  $("a-mode").textContent = signup ? "Have an account? Sign in" : "New here? Create an account";
  $("a-pass").autocomplete = signup ? "new-password" : "current-password";
  $("a-forgot").hidden = signup;
}
function showSignIn(note = "") {
  setSignup(false);
  $("auth-form").hidden = false; $("recovery-form").hidden = true;
  $("a-note").textContent = note; $("r-note").textContent = "";
  $("r-pass").value = $("r-confirm").value = "";
  showAuth();
}
function clearRecovery() { recoveryUser = null; rememberRecovery(null); }
function beginRecovery(sess) {
  ++authVersion; // cancel any queued normal startup
  session = sess; recoveryUser = sess.user.id; rememberRecovery(recoveryUser);
  $("auth-form").hidden = true; $("recovery-form").hidden = false;
  $("a-pass").value = $("r-pass").value = $("r-confirm").value = "";
  $("r-note").textContent = "";
  showAuth(); $("r-pass").focus();
}
function routeSession(sess, force = false) {
  const changed = (sess?.access_token || null) !== (session?.access_token || null);
  session = sess;
  if (!force && authStarted && !changed) return;
  authStarted = true;
  const version = ++authVersion;
  // Run outside Supabase's auth callback lock, and skip stale scheduled work.
  setTimeout(() => { if (version === authVersion && !recoveryUser && !awaitingRecovery) start(sess); }, 0);
}
function failedLink() {
  awaitingRecovery = callbackError = false;
  ++authVersion; clearRecovery(); session = null; authStarted = false;
  try { history.replaceState(null, "", location.pathname); } catch {}
  showSignIn("This email link is invalid or has expired. Request a new one below.");
}
$("a-mode").addEventListener("click", () => { setSignup(!signup); $("a-note").textContent = ""; });
$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) { $("a-note").textContent = "The app can't reach its server right now. Try again in a moment."; return; }
  const email = $("a-email").value.trim(), password = $("a-pass").value; $("a-note").textContent = "…";
  const r = signup ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split("#")[0] } }) : await sb.auth.signInWithPassword({ email, password });
  if (r.error) { $("a-note").textContent = r.error.message; return; }
  if (signup && !r.data.session) { $("a-note").textContent = "Check your email to confirm, then sign in."; return; }
  $("a-note").textContent = "";
});
$("a-magic").addEventListener("click", async () => { if (!sb) return; const email = $("a-email").value.trim(); if (!email) { $("a-note").textContent = "Enter your email first."; return; } const r = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.href.split("#")[0] } }); $("a-note").textContent = r.error ? r.error.message : "Sign-in link sent. Open it on this device."; });
$("a-forgot").addEventListener("click", async () => {
  const emailField = $("a-email"), button = $("a-forgot"), note = $("a-note");
  if (!emailField.reportValidity()) { emailField.focus(); return; }
  if (!sb) { note.textContent = "Can't reach the server right now. Try again."; return; }
  if (button.disabled) return;
  button.disabled = true; note.textContent = "Sending reset link…";
  try {
    // Use the app's registered URL, without tabs, tokens or other query parameters.
    const { error } = await sb.auth.resetPasswordForEmail(emailField.value.trim(), {
      redirectTo: location.origin + location.pathname
    });
    if (error) throw error;
    note.textContent = "If an account exists for that email, a reset link will arrive shortly. Open it to choose a new password.";
  } catch {
    note.textContent = "Couldn't send the reset link. Check your email address and try again in a moment.";
  } finally { button.disabled = false; }
});
$("recovery-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = $("r-go"), note = $("r-note"), password = $("r-pass").value;
  if (button.disabled) return;
  if (!sb || !recoveryUser || session?.user?.id !== recoveryUser) { note.textContent = "Your reset session has expired. Request a new link."; return; }
  if (password.length < 6) { note.textContent = "Use at least 6 characters."; return; }
  if (password !== $("r-confirm").value) { note.textContent = "The passwords don't match."; return; }
  button.disabled = $("r-cancel").disabled = true; note.textContent = "Updating your password…";
  try {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    $("r-pass").value = $("r-confirm").value = $("a-pass").value = "";
    clearRecovery(); $("recovery-form").hidden = true; $("auth-form").hidden = false;
    note.textContent = ""; routeSession(session, true);
    toast("Password updated. You're signed in.");
  } catch (error) {
    note.textContent = error.message || "Couldn't update your password. Try again, or request a new link.";
  } finally { button.disabled = $("r-cancel").disabled = false; }
});
$("r-cancel").addEventListener("click", async () => {
  if ($("r-cancel").disabled) return;
  $("r-go").disabled = $("r-cancel").disabled = true;
  try {
    // Discard the recovery session on this device, not other devices.
    const { error } = await sb.auth.signOut({ scope: "local" });
    if (error) throw error;
    clearRecovery(); routeSession(null, true);
    showSignIn("You can request another reset link.");
  } catch (error) { $("r-note").textContent = error.message || "Couldn't cancel. Try again."; }
  finally { $("r-go").disabled = $("r-cancel").disabled = false; }
});

async function start(sess) {
  session = sess; if (!session) { $("auth-form").hidden = false; $("recovery-form").hidden = true; showAuth(); return; }
  showApp(); render();
  try { await reload(); } catch (e) { toast("Couldn't load your log: " + e.message); }
  hideLoader();
  await finishOpenRouter();
  if (!store.get("chop_tour_done", 0)) showWelcome(); else healthPrompt();
}
setTimeout(hideLoader, 9000);
if (!initClient()) showSignIn();
else {
  // Supabase emits PASSWORD_RECOVERY after validating the email link.
  // INITIAL_SESSION can arrive first; don't route that link into the app.
  sb.auth.onAuthStateChange((event, sess) => {
    if (event === "PASSWORD_RECOVERY" && sess?.user?.id) {
      awaitingRecovery = callbackError = false; beginRecovery(sess); return;
    }
    if (awaitingRecovery || callbackError) {
      if (event === "INITIAL_SESSION") setTimeout(() => {
        if (awaitingRecovery || callbackError) failedLink();
      }, 1000);
      return;
    }
    if (recoveryUser) {
      if (sess?.user?.id === recoveryUser) { session = sess; return; }
      clearRecovery(); showSignIn("Your reset session ended. Request a new link if needed.");
    } else if (sess?.user?.id && rememberedRecovery() === sess.user.id) {
      beginRecovery(sess); return;
    } else if (rememberedRecovery()) clearRecovery();
    routeSession(sess);
  });
}
}
