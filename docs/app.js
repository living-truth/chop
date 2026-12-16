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
const weights = () => S.days.filter((r) => r.weight_start).map((r) => ({ date: String(r.date).slice(0, 10), kg: +r.weight_start }));
const foodById = (id) => S.foods.find((f) => f.id === id) || null;
const rateText = (f) => (f.basis === "unit" ? "per " + (f.unit || "unit") : "per " + fmt(f.per || 100) + "g") + " · " + fmt(f.k) + " kcal · P " + fmt(f.p, 1) + " · C " + fmt(f.c, 1) + " · F " + fmt(f.f, 1);

/* ---------- Apple Health (one shortcut: "Chop Health") ---------- */
const HS = "Chop Health", HKEY = "iPhone Health";
const runShortcut = (text, back = "today") => "shortcuts://x-callback-url/run-shortcut?name=" + encodeURIComponent(HS) + "&input=text&text=" + encodeURIComponent(text || "{}") + "&x-success=" + encodeURIComponent(location.href.split("#")[0] + "#" + back);
async function connectHealth() {
  try {
    for (const t of (S.me?.tokens || []).filter((t) => t.name === HKEY)) await api("/api/tokens/delete", { id: t.id });
    const r = await api("/api/tokens", { name: HKEY });
    location.href = runShortcut(JSON.stringify({ setup_key: r.token }), "you");
  } catch (e) { toast(e.message); }
}
async function reload() {
  const [days, foods, today, me] = await Promise.all([tool("get_history", { days: 400, entries: true }), tool("search_foods", {}), tool("get_today", {}), api("/api/me")]);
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
  const m = S.move || {}; $("steps").textContent = m.steps == null ? "–" : fmt(m.steps); $("steps-l").textContent = m.steps == null ? "Sync Apple Health to see steps" : "steps";
  const w = $("workouts"); clear(w);
  (m.workouts || []).forEach((x) => w.append(h("span", { class: "chip" }, icon("barbell"), `${String(x.type).replace("_", " ")} · ${fmt(x.minutes)} min`, x.source === "manual" ? h("button", { "aria-label": "Remove " + x.type, style: "border:0;background:none;padding:0 0 0 4px;color:var(--mut);cursor:pointer", onclick: () => act(() => tool("delete_activity", { id: x.id }), "Removed") }, icon("x", "bold")) : null)));
  $("sync-health").href = runShortcut(null, "today");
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
  const today = todayStr();
  if (d && d.date === today) { box.hidden = true; return; }
  box.hidden = false;
  const inp = h("input", { id: "wc-kg", type: "text", inputmode: "decimal", placeholder: "e.g. 76.40", "aria-label": "Morning weight in kg", autocomplete: "off" });
  const go = () => { const kg = num(inp.value); if (kg == null || kg < 25 || kg > 300) { toast("Enter your weight in kg"); return; } weighIn(kg); };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  box.append(h("div", { class: "sub", text: "Good morning" }), h("h2", { text: "Start today with your weigh\u2011in" }),
    h("div", { class: "sub", text: d ? "Logging it closes " + wk(d.date) + " " + shortD(d.date) + " and opens today." : "Logging it opens today." }),
    h("div", { class: "wrow" }, inp, h("button", { class: "btn k", text: "Log", onclick: go })));
}
function renderRecap() {
  const box = $("recap"); clear(box);
  const closed = S.days.filter((d) => d.closed); const last = closed[closed.length - 1];
  const od = openDay();
  if (!last || !od || od.date !== todayStr() || store.get("chop_recap_seen", "") === last.date || last.date < shortAgo(2)) { box.hidden = true; return; }
  const t = totals(last), g = targetsOf(last), est = last.est_out != null ? +last.est_out : null, diff = est != null ? Math.round((t.k - est) / 10) * 10 : null;
  const wch = last.weight_start && od.weight_start ? r1((od.weight_start - last.weight_start) * 100) / 100 : null;
  box.hidden = false;
  box.append(h("div", { class: "row between" }, h("div", null, h("div", { class: "sub", text: "Yesterday · " + wk(last.date) + " " + shortD(last.date) }), h("h2", { style: "margin-top:2px", text: "How the day closed" })),
    h("button", { class: "icon-btn", "aria-label": "Dismiss", style: "width:36px;height:36px;font-size:17px", onclick: () => { store.set("chop_recap_seen", last.date); renderRecap(); } }, icon("x", "bold"))),
    h("div", { class: "kpi" },
      h("div", null, h("b", { class: "num", text: fmt(t.k) }), h("span", { text: "eaten, goal " + fmt(g.k) })),
      h("div", null, h("b", { class: "num", text: diff == null ? "–" : (diff > 0 ? "+" : "") + fmt(diff) }), h("span", { text: diff == null ? "no estimate yet" : diff >= 0 ? "above est. maintenance" : "below est. maintenance" })),
      h("div", null, h("b", { class: "num", text: wch == null ? "–" : (wch > 0 ? "+" : "") + wch.toFixed(2) }), h("span", { text: "kg overnight" }))),
    est != null ? h("div", { class: "sub", style: "margin-top:10px" }, "Estimated maintenance that day: ", h("b", { class: "num", text: "~" + fmt(est) }), " kcal. One day is noise; the trend is what counts.") : "");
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
    food = { id: null, name: String(n.name || "New food"), aliases: Array.isArray(n.aliases) ? n.aliases.map(String) : [], basis: n.basis === "unit" ? "unit" : "g", per: num(n.per) || (n.basis === "unit" ? 1 : 100), unit: n.unit || null, unit_grams: num(n.unit_grams), k: num(n.k) || 0, p: num(n.p) || 0, c: num(n.c) || 0, f: num(n.f) || 0, bone_in: !!n.bone_in, source: String(n.source || "estimate"), confidence: "est" }; }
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
  const lines = (Array.isArray(o.items) ? o.items : []).map(lineFrom).filter(Boolean);
  if (intent === "plan") lines.forEach((l) => { if (l.grams == null && l.qty == null) l.solve = true; });
  const drip = num(o.drip_g);
  if (!lines.length && !drip) return showMessage("I couldn't find a food in that. Try adding the amount.");
  if (intent !== "plan" && !d) return showMessage("Log your morning weight first to open the day.");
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
  const isPlan = p.type === "plan"; pv.append(h("h3", { text: isPlan ? "Just planning, nothing logged yet" : "Check before logging" }));
  const tot = { k: 0, p: 0, c: 0, f: 0 };
  p.lines.forEach((l, idx) => {
    if (l.solve) { if (l.food.basis === "unit") l.qty = solveAmount(l, d); else l.grams = solveAmount(l, d); l.solved = true; l.solve = false; }
    const c = calc(l.food, l); tot.k += c.k; tot.p += c.p; tot.c += c.c; tot.f += c.f;
    const isUnit = l.food.basis === "unit";
    const inp = h("input", { inputmode: "decimal", "aria-label": "Amount for " + l.food.name, value: String(isUnit ? (l.qty ?? 1) : (l.grams ?? "")) });
    inp.addEventListener("change", () => { const v = num(inp.value); if (isUnit) l.qty = v; else { l.grams = v; l.qty = null; } renderPending(); });
    const tag = l.isNew ? h("span", { class: "tag new", text: "New · estimate" }) : h("span", { class: "tag" + (l.food.confidence === "est" ? " est" : ""), text: l.food.confidence === "label" ? "Your label" : l.food.confidence === "est" ? "Saved estimate" : "Saved rate" });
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
        if (l.isNew && l.saveNew) { const f = l.food; const r = await tool("save_food", { name: f.name, aliases: f.aliases, basis: f.basis, per: f.per, unit: f.unit, unit_grams: f.unit_grams, k: f.k, p: f.p, c: f.c, f: f.f, bone_in: f.bone_in, source: f.source, conf: "est" }); items.push({ foodId: r.created, grams: l.grams, qty: l.qty, bone: l.bone }); }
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
    const r = await tool("weigh_in", { kg }); hidePv(); $("msg").value = ""; $("w-kg").value = ""; await reload();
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
  const list = S.foods.filter((f) => (S.ff === "all" || (S.ff === "label" ? f.confidence === "label" : f.confidence === "est")) && (!q || f.name.toLowerCase().includes(q) || (f.aliases || []).some((a) => a.toLowerCase().includes(q)))).sort((a, b) => a.name.localeCompare(b.name));
  if (!list.length) { box.append(h("div", { class: "empty" }, icon("bowl-food"), S.foods.length ? "No match." : "No saved foods yet.")); return; }
  list.forEach((f) => box.append(h("button", { class: "list-row", onclick: () => foodSheet(f) }, foodTile(f.name), h("div", null, h("div", { class: "t1", text: f.name }), h("div", { class: "t2 num", text: rateText(f) })), h("span", { class: "tag" + (f.confidence === "est" ? " est" : ""), text: f.confidence === "label" ? "Label" : f.confidence === "est" ? "Est." : "Data" }))));
}
function foodSheet(f, msg) {
  const isNew = !f.id;
  const basis = h("select", { id: "e-basis" }, h("option", { value: "g", text: "Per grams" }), h("option", { value: "unit", text: "Per unit (piece, bag, patty)" })); basis.value = f.basis || "g";
  const bone = h("input", { type: "checkbox", id: "e-bone" }); bone.checked = !!f.bone_in;
  openSheet(isNew ? "New food" : "Edit food", msg ? h("div", { class: "flag", style: "margin:0 0 12px", text: msg }) : null,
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
    const el = h("div", { class: "day" }, h("button", { "aria-expanded": open ? "true" : "false", onclick: () => { S.open[d.date] = !open; renderDays(); } },
      h("div", { class: "dt" }, wk(d.date) + " " + shortD(d.date).split(" ").pop(), h("small", { text: d.closed ? (d.weight_start ? fmt(d.weight_start, 2) + " kg" : "no weigh-in") : "open" })),
      h("div", null, h("div", { class: "num", style: "font-weight:650", text: fmt(t.k) + " kcal" }), mini),
      bal == null ? h("span") : h("span", { class: "chip num", style: bal >= 0 ? "background:var(--cT);color:var(--c2)" : "background:var(--pT);color:var(--p2)", title: "vs estimated maintenance", text: (bal > 0 ? "+" : "") + fmt(bal) })));
    if (open) el.append(h("div", { class: "detail" }, h("div", null, "P ", h("b", { class: "num", text: fmt(t.p) + "/" + fmt(g.p) + "g" }), "  C ", h("b", { class: "num", text: fmt(t.c) + "/" + fmt(g.c) + "g" }), "  F ", h("b", { class: "num", text: fmt(t.f) + "/" + fmt(g.f) + "g" })),
      bal != null ? h("div", null, "Estimated maintenance ", h("b", { class: "num", text: "~" + fmt(d.est_out) }), bal >= 0 ? " · " + fmt(bal) + " above" : " · " + fmt(-bal) + " below") : null,
      ...(d.entries || []).map((e) => h("div", null, h("b", { class: "num", text: fmt(e.k) }), "  " + String(e.name).split(" (")[0]))));
    box.append(el);
  });
  if (pages > 1) pg.append(h("button", { class: "btn ghost sm", text: "Newer", disabled: S.page <= 1, onclick: () => { S.page--; renderDays(); } }), h("span", { class: "sub num", text: S.page + " / " + pages }), h("button", { class: "btn ghost sm", text: "Older", disabled: S.page >= pages, onclick: () => { S.page++; renderDays(); } }));
}

/* ---------- YOU ---------- */
const MODELS = { gemini: "gemini-2.5-flash", openai: "gpt-4.1-mini", anthropic: "claude-haiku-4-5", openrouter: "openrouter/auto" };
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
  if (!prov.length) g.append(h("div", { class: "cell" }, h("div", { class: "grow sub", text: me.server_default_ai ? "Using the app's shared AI for now. Link your own so you're never stuck." : "Link at least one AI to read what you type and your label photos." })));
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
  g.append(cell("plus-circle", "k", "Link an AI", "Gemini, ChatGPT, Claude or OpenRouter with your own API key", h("i", { class: "ph ph-caret-right muted" }), providerSheet));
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
  // health
  g = $("g-health"); clear(g);
  g.append(h("h3", { text: "Apple Health" }));
  const hk = (me.tokens || []).find((t) => t.name === HKEY);
  if (hk && hk.last_used_at) {
    g.append(cell("heartbeat", "p", "Connected", "Last synced " + shortD(hk.last_used_at) + ". Steps come in; weight and finished days go to Health.", h("a", { class: "btn ghost sm", style: "text-decoration:none", href: runShortcut(null, "you") }, "Sync now")),
      cell("arrows-clockwise", "f", "Reconnect", "If syncing stops working", h("button", { class: "btn ghost sm", text: "Reconnect", onclick: connectHealth })));
  } else {
    g.append(h("div", { class: "cell", style: "display:block" }, h("div", { class: "sub", text: "Lets Chop read your daily steps (for the maintenance estimate) and save your weight and food to Apple Health. Two taps:" })),
      cell("download-simple", "k", "1. Add the Chop Health shortcut", "Opens the Shortcuts app. Tap Add Shortcut.", CFG.healthShortcutUrl ? h("a", { class: "btn ghost sm", style: "text-decoration:none", href: CFG.healthShortcutUrl, target: "_blank" }, "Add") : h("span", { class: "sub", text: "Coming soon" })),
      cell("link", "p", "2. Connect", hk ? "Not connected yet: the shortcut ran but didn't finish linking. Tap Connect to try again." : "Chop opens the shortcut once to link it. Tap Allow when iPhone asks about Health.", h("button", { class: "btn k sm", text: hk ? "Try again" : "Connect", onclick: connectHealth })));
  }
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
$("photo").addEventListener("change", (e) => onPhoto(e.target.files && e.target.files[0]));
$("fq").addEventListener("input", (e) => { S.fq = e.target.value; renderFoods(); });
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

/* ---------- auth screen ---------- */
let signup = false;
function showAuth() { $("auth").hidden = false; $("app").hidden = true; $("tabbar").hidden = true; }
function showApp() { $("auth").hidden = true; $("app").hidden = false; $("tabbar").hidden = false; }
$("a-mode").addEventListener("click", () => { signup = !signup; $("a-go").textContent = signup ? "Create account" : "Sign in"; $("a-mode").textContent = signup ? "Have an account? Sign in" : "New here? Create an account"; $("a-pass").autocomplete = signup ? "new-password" : "current-password"; });
$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) { $("a-note").textContent = "The app can't reach its server right now. Try again in a moment."; return; }
  const email = $("a-email").value.trim(), password = $("a-pass").value; $("a-note").textContent = "…";
  const r = signup ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split("#")[0] } }) : await sb.auth.signInWithPassword({ email, password });
  if (r.error) { $("a-note").textContent = r.error.message; return; }
  if (signup && !r.data.session) { $("a-note").textContent = "Check your email to confirm, then sign in."; return; }
  $("a-note").textContent = "";
});
$("a-magic").addEventListener("click", async () => { if (!sb) return; const email = $("a-email").value.trim(); if (!email) { $("a-note").textContent = "Enter your email first."; return; } const r = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.href.split("#")[0] } }); $("a-note").textContent = r.error ? r.error.message : "Sign-in link sent. Open it on this device."; });

async function start(sess) {
  session = sess; if (!session) { showAuth(); return; }
  showApp(); render();
  try { await reload(); } catch (e) { toast("Couldn't load your log: " + e.message); }
}
if (!initClient()) showAuth();
else { sb.auth.onAuthStateChange((_ev, s) => { if ((s?.access_token || null) !== (session?.access_token || null)) start(s); }); sb.auth.getSession().then(({ data }) => start(data.session)); }
}
