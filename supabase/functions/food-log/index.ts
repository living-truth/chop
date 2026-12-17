// Food log server (multi-user).
//   /mcp              Model Context Protocol, for Claude, ChatGPT and Gemini connectors   (personal key)
//   /api/tool/<name>  the same tools as JSON, for the app, a ChatGPT custom GPT, Shortcuts (account login or personal key)
//   /api/parse        reads a food message with the person's AI chain, falling over to the next AI on failure
//   /api/label        reads a nutrition-label photo with the same chain
//   /api/me, /api/tokens, /api/providers   account settings (account login only)
// The AI never does arithmetic: it names foods and amounts; this file calculates.

import { callOne } from "./providers.ts";
import { oddMatches, pastMeals } from "./match.ts";
import { sb, DEFAULT_GEMINI_KEY, DEFAULT_GEMINI_MODELS, SHARED_AI_DAILY, enc, hex, sha256, b64, unb64, seal, unseal } from "./env.ts";


const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-api-key, authorization, mcp-session-id, mcp-protocol-version",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

// ---------- small helpers ----------
type Num = number | null | undefined;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r10 = (n: number) => Math.round(n / 10) * 10;
// Shortcuts sends dates and durations as text in the phone's locale; accept the common shapes.
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function isoDay(v: unknown): string | null {
  const s = String(v ?? "").trim(); if (!s) return null;
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/); if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/); if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; // d/m/y (Ghana, UK)
  const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}
function toMinutes(v: unknown): number | null {
  if (typeof v === "number") return v; const s = String(v ?? "").trim(); if (!s) return null;
  let m = s.match(/^(\d+):(\d{2}):(\d{2})$/); if (m) return +m[1] * 60 + +m[2] + +m[3] / 60;
  m = s.match(/^(\d+):(\d{2})$/); if (m) return +m[1] + +m[2] / 60;
  let t = 0, hit = false;
  for (const [, n, u] of s.matchAll(/([\d.]+)\s*(h|hr|hour|m|min|minute|s|sec|second)/gi)) { hit = true; const k = u[0].toLowerCase(); t += k === "h" ? +n * 60 : k === "s" ? +n / 60 : +n; }
  return hit ? t : num(s);
}
const num = (v: unknown): number | null => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "food";
const dayIn = (tz: string, d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: tz || "Africa/Accra", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
function must<T>(r: { data: T; error: { message: string } | null }): T { if (r.error) throw new Error(r.error.message); return r.data; }

// ---------- types ----------
interface Profile { user_id: string; display_name: string | null; k: number; p: number; c: number; f: number; ceiling: number | null; height_cm: number | null; age: number | null; sex: string | null; bone_share: number; calm_mode: boolean; tz?: string; body_fat_pct?: number | null }
interface Food { id: string; name: string; aliases: string[]; basis: "g" | "unit"; per: number; unit: string | null; unit_grams: number | null; k: number; p: number; c: number; f: number; bone_in: boolean; source: string | null; conf: string; history: unknown[]; updated?: string; recipe?: Record<string, unknown> | null }
interface Entry { name: string; k: number; p: number; c: number; f: number; foodId?: string; grams?: Num; qty?: Num; src?: string }
interface Day { user_id: string; date: string; weight_start: Num; closed: boolean; entries: Entry[]; tk: Num; tp: Num; tc: Num; tf: Num; k: number; p: number; c: number; f: number; est_out?: Num }
interface Ctx { uid: string; profile: Profile; tz: string; via: "token" | "account" }

// ---------- account bootstrap ----------
async function ensureProfile(uid: string, email?: string): Promise<Profile> {
  const { data } = await sb.from("profiles").select("*").eq("user_id", uid).maybeSingle();
  if (data) return data as Profile;
  must(await sb.from("profiles").insert({ user_id: uid, display_name: email ? email.split("@")[0] : null }));
  const starters = (must(await sb.from("starter_foods").select("*")) ?? []) as Record<string, unknown>[];
  for (const s of starters) await sb.from("foods").insert({ ...s, user_id: uid, history: [] });
  return must(await sb.from("profiles").select("*").eq("user_id", uid).single()) as Profile;
}
async function authenticate(req: Request, url: URL): Promise<Ctx | null> {
  const key = url.searchParams.get("key") ?? req.headers.get("x-api-key") ?? "";
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const token = key || (bearer.startsWith("fl_") ? bearer : "");
  if (token) {
    const { data } = await sb.from("api_tokens").select("id,user_id").eq("token_hash", await sha256(token)).maybeSingle();
    if (!data) return null;
    await sb.from("api_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", (data as { id: number }).id);
    const profile = await ensureProfile((data as { user_id: string }).user_id);
    return { uid: profile.user_id, profile, tz: profile.tz ?? "Africa/Accra", via: "token" };
  }
  if (bearer) {
    const { data, error } = await sb.auth.getUser(bearer);
    if (error || !data?.user) return null;
    const profile = await ensureProfile(data.user.id, data.user.email ?? undefined);
    return { uid: profile.user_id, profile, tz: profile.tz ?? "Africa/Accra", via: "account" };
  }
  return null;
}

// ---------- data access (always scoped to the caller) ----------
const getFoods = async (x: Ctx) => (must(await sb.from("foods").select("*").eq("user_id", x.uid).order("name")) ?? []) as Food[];
// A log day runs from 06:00 to 06:00 local time, so late-night snacks count to the day before.
// A weigh-in before 06:00 starts the new day early. Weigh-ins are optional.
const DAY_START_HOUR = Number(Deno.env.get("DAY_START_HOUR") ?? 6);
const logDay = (tz: string) => dayIn(tz, new Date(Date.now() - DAY_START_HOUR * 3600000));
async function openDay(x: Ctx): Promise<Day | null> {
  const d = (must(await sb.from("days").select("*").eq("user_id", x.uid).eq("closed", false).order("date", { ascending: false }).limit(1)) as Day[])?.[0] ?? null;
  const ld = logDay(x.tz);
  if (d && d.date >= ld) return d;
  if (d) await closeDay(x, d); // the 06:00 rollover
  const ex = (await sb.from("days").select("*").eq("user_id", x.uid).eq("date", ld).maybeSingle()).data as Day | null;
  if (ex && !ex.closed) return ex;
  const p = x.profile;
  const nd: Day = ex ? { ...ex, closed: false } : { user_id: x.uid, date: ld, weight_start: null, closed: false, entries: [], tk: p.k, tp: p.p, tc: p.c, tf: p.f, k: 0, p: 0, c: 0, f: 0 };
  await saveDay(nd);
  return nd;
}
async function closeDay(x: Ctx, od: Day) {
  const em = await energyModel(x, od.date), ft = totals(od.entries), p = x.profile;
  od.closed = true; od.est_out = em.estimate_for_date.kcal; await saveDay(od);
  return {
    date: od.date, eaten: { k: r1(ft.k), p: r1(ft.p), c: r1(ft.c), f: r1(ft.f) }, goal: Number(od.tk ?? p.k),
    estimated_maintenance: em.estimate_for_date.kcal, vs_maintenance: r10(ft.k - em.estimate_for_date.kcal), confidence: em.confidence,
  };
}
const totals = (es: Entry[]) => es.reduce((t, e) => ({ k: t.k + (+e.k || 0), p: t.p + (+e.p || 0), c: t.c + (+e.c || 0), f: t.f + (+e.f || 0) }), { k: 0, p: 0, c: 0, f: 0 });
async function saveDay(d: Day) {
  const t = totals(d.entries);
  Object.assign(d, { k: r1(t.k), p: r1(t.p), c: r1(t.c), f: r1(t.f) });
  must(await sb.from("days").upsert({ ...d, updated_at: new Date().toISOString() }, { onConflict: "user_id,date" }));
}
function rateText(f: Pick<Food, "basis" | "per" | "unit" | "k" | "p" | "c" | "f">) {
  return `${f.basis === "unit" ? `per ${f.unit ?? "unit"}` : `per ${f.per}g`}: ${f.k} kcal / ${f.p}P / ${f.c}C / ${f.f}F`;
}

// ---------- the calculator ----------
interface Item { foodId: string; grams?: Num; qty?: Num; bone?: "default" | "none" | number | string }
function calc(food: Food, it: Item, boneShare: number): Entry {
  let factor: number, amount: string, note = "";
  let grams = num(it.grams), qty = num(it.qty);
  if (food.basis === "unit") {
    if (qty == null && grams != null && food.unit_grams) qty = grams / Number(food.unit_grams);
    if (qty == null) qty = 1;
    factor = qty; amount = `${r1(qty)} ${food.unit ?? "unit"}${qty === 1 ? "" : "s"}`; grams = null;
  } else {
    if (grams == null && qty != null && food.unit_grams) grams = qty * Number(food.unit_grams);
    if (grams == null) throw new Error(`No amount for ${food.name}: give grams or a count`);
    let edible = grams;
    if (food.bone_in) {
      if (it.bone === "none") note = "no bone deducted";
      else if (num(it.bone) != null) { edible = grams - num(it.bone)!; note = `minus ${num(it.bone)}g bone`; }
      else { edible = grams * (1 - boneShare); note = `minus ${r1(boneShare * 100)}% bone`; }
    }
    factor = edible / (Number(food.per) || 100); amount = `${r1(grams)}g`; qty = null;
  }
  return {
    name: `${food.name} ${amount}`,
    k: r1(food.k * factor), p: r1(food.p * factor), c: r1(food.c * factor), f: r1(food.f * factor),
    foodId: food.id, grams, qty,
    src: rateText(food) + (note ? ` · ${note}` : "") + (food.conf === "est" ? " · est." : ""),
  };
}
const dripEntry = (g: number): Entry => ({ name: `Rendered drip ${r1(g)}g`, k: r1(-9 * g), p: 0, c: 0, f: r1(-g), src: "fat not eaten, 9 kcal/g" });

function summary(d: Day | null, p: Profile) {
  if (!d) return { open_day: null, note: "No open day. Log a morning weigh-in to start one." };
  const t = totals(d.entries), goal = Number(d.tk ?? p.k);
  return {
    date: d.date, weight_start: d.weight_start,
    entries: d.entries.map((e, i) => ({ index: i, name: e.name, k: e.k, p: e.p, c: e.c, f: e.f })),
    eaten: { k: r1(t.k), p: r1(t.p), c: r1(t.c), f: r1(t.f) },
    goal: { k: goal, p: Number(d.tp ?? p.p), c: Number(d.tc ?? p.c), f: Number(d.tf ?? p.f) },
    ceiling: p.ceiling, remaining_to_goal: r1(goal - t.k), remaining_to_ceiling: p.ceiling ? r1(Number(p.ceiling) - t.k) : null,
  };
}

// ---------- movement and the maintenance estimate ----------
// MET values from the 2024 Adult Compendium of Physical Activities (Herrmann et al., J Sport Health Sci 2024).
// 1 MET is roughly 1 kcal per kg per hour, so net activity kcal = (MET - 1) x kg x hours.
const MET: Record<string, Record<string, number>> = {
  strength: { light: 3.5, moderate: 5.0, vigorous: 6.0 }, circuit: { light: 3.5, moderate: 5.0, vigorous: 7.5 },
  bodyweight: { light: 3.0, moderate: 3.0, vigorous: 6.5 }, hiit: { light: 7.0, moderate: 7.0, vigorous: 11.0 },
  swimming: { light: 5.8, moderate: 8.0, vigorous: 9.8 }, running: { light: 8.5, moderate: 9.3, vigorous: 11.8 },
  walking: { light: 3.0, moderate: 4.8, vigorous: 5.5 }, hiking: { light: 3.8, moderate: 5.3, vigorous: 6.0 },
  cycling: { light: 4.3, moderate: 7.0, vigorous: 9.0 }, indoor_cycling: { light: 6.0, moderate: 6.0, vigorous: 9.0 },
  rowing: { light: 5.0, moderate: 5.0, vigorous: 7.3 }, elliptical: { light: 5.0, moderate: 5.0, vigorous: 9.0 },
  stairs: { light: 4.5, moderate: 6.8, vigorous: 9.3 }, football: { light: 7.0, moderate: 7.0, vigorous: 9.5 },
  basketball: { light: 7.5, moderate: 7.5, vigorous: 8.0 }, boxing: { light: 5.8, moderate: 7.0, vigorous: 8.5 },
  jump_rope: { light: 8.3, moderate: 11.0, vigorous: 11.8 }, yoga: { light: 2.3, moderate: 2.7, vigorous: 8.0 },
  dance: { light: 3.8, moderate: 4.5, vigorous: 4.5 }, other: { light: 3.5, moderate: 5.0, vigorous: 7.0 },
};
const ON_FEET = new Set(["walking", "running", "hiking", "stairs"]); // steps already counted for these
const ALIASES: Record<string, string> = {
  "traditional strength training": "strength", "functional strength training": "strength", weights: "strength", gym: "strength", lifting: "strength", "weight training": "strength",
  "high intensity interval training": "hiit", swim: "swimming", "pool swim": "swimming", run: "running", jog: "running", jogging: "running", walk: "walking",
  bike: "cycling", "outdoor cycle": "cycling", "indoor cycle": "indoor_cycling", spin: "indoor_cycling", soccer: "football", "jump rope": "jump_rope", skipping: "jump_rope",
  "stair climbing": "stairs", "stair stepper": "stairs", "core training": "bodyweight", calisthenics: "bodyweight", "cross training": "circuit", "mixed cardio": "circuit", dancing: "dance",
};
function normType(t: string) {
  const s = String(t ?? "").toLowerCase().replace(/^hkworkoutactivitytype/, "").replace(/[_-]+/g, " ").trim();
  if (MET[s.replace(/ /g, "_")]) return s.replace(/ /g, "_");
  return ALIASES[s] ?? Object.keys(MET).find((k) => s.includes(k.replace("_", " "))) ?? "other";
}
const metFor = (type: string, intensity?: string) => (MET[normType(type)] ?? MET.other)[["light", "moderate", "vigorous"].includes(String(intensity)) ? String(intensity) : "moderate"];
interface Activity { date: string; type: string; minutes: number; intensity: string | null; met: number; source: string }

// ===== Energy model. Every constant is from a peer-reviewed or expert-consultation source (see SCIENCE.md). =====
// Resting energy: Mifflin-St Jeor (Mifflin et al., Am J Clin Nutr 1990), the equation most often within 10% of measured RMR
// in non-obese and obese adults (Frankenfield et al., J Am Diet Assoc 2005).
const mifflin = (kg: number, p: Profile) => 10 * kg + 6.25 * Number(p.height_cm ?? 172) - 5 * Number(p.age ?? 30) + (p.sex === "female" ? -161 : 5);
// Baseline: PAL 1.40, the bottom of the "sedentary or light activity" range 1.40-1.69 (FAO/WHO/UNU, Human Energy Requirements, 2004),
// applied to a day of up to 5,000 steps, the step-defined sedentary threshold (Tudor-Locke et al., Appl Physiol Nutr Metab 2013).
const BASE_PAL = 1.4, SEDENTARY_STEPS = 5000;
// Step length = 0.415 x height (men) or 0.413 x height (women); stride/stature falls between ~0.41 and 0.45 in gait studies.
const stepLenM = (p: Profile) => (p.sex === "female" ? 0.413 : 0.415) * Number(p.height_cm ?? 172) / 100;
// Energy above rest for an activity, using the person's own resting rate instead of the fixed 1 MET = 3.5 ml/kg/min
// (Byrne et al., J Appl Physiol 2005; Kozey et al., J Phys Act Health 2010): gross = MET x 3.5 ml O2/kg/min x ~5 kcal/L
// = MET x 1.05 kcal/kg/h, minus this person's resting kcal/h from Mifflin-St Jeor.
const netKcal = (met: number, kg: number, hours: number, bmr: number) => Math.max(0, met * 1.05 * kg - bmr / 24) * hours;
const WALK_MET = 3.8, WALK_KMH = 4.8; // 2024 Compendium 17190: walking 2.8-3.4 mph, level, moderate pace (Herrmann et al., J Sport Health Sci 2024)
function stepsNet(steps: number, kg: number, p: Profile, bmr: number) {
  const km = (Math.max(0, steps - SEDENTARY_STEPS) * stepLenM(p)) / 1000;
  return netKcal(WALK_MET, kg, km / WALK_KMH, bmr);
}
// Workouts: MET from the 2024 Compendium. For on-feet activities the phone already counted the steps as walking,
// so only the part above walking is added.
function workoutNet(a: Activity, kg: number, bmr: number) {
  const h = Number(a.minutes) / 60, met = Number(a.met);
  if (ON_FEET.has(normType(a.type))) return Math.max(0, netKcal(met, kg, h, bmr) - netKcal(WALK_MET, kg, h, bmr));
  return netKcal(met, kg, h, bmr);
}
// Energy in 1 kg of weight change. Not a fixed 7,700 kcal (Hall & Chow, Int J Obes 2013): the lean share of a change is
// 10.4/(10.4 + fat mass kg) (Forbes 1987; Hall, Br J Nutr 2007), and fat and lean changes hold 39.5 and 7.6 MJ/kg
// (Hall, Int J Obes 2008; Hall et al., Lancet 2011). Fat mass comes from the person's body-fat % if given, otherwise from
// BMI, age and sex (Deurenberg et al., Br J Nutr 1991: BF% = 1.20 BMI + 0.23 age - 10.8 sex - 5.4).
function kcalPerKg(kg: number, p: Profile) {
  const hM = Number(p.height_cm ?? 172) / 100;
  const bf = p.body_fat_pct ?? (1.2 * (kg / (hM * hM)) + 0.23 * Number(p.age ?? 30) - 10.8 * (p.sex === "female" ? 0 : 1) - 5.4);
  const fat = Math.max(3, kg * Math.max(3, bf) / 100);
  const leanShare = 10.4 / (10.4 + fat);
  return { kcal: (1 - leanShare) * 9441 + leanShare * 1816, body_fat_pct: Math.round(bf * 10) / 10, estimated_bf: p.body_fat_pct == null };
}

// Maintenance: the intake-balance method (Hall & Chow, Am J Clin Nutr 2011; Sanghvi et al., Am J Clin Nutr 2015) -
// mean logged intake minus the energy implied by the weight trend - blended with the formula estimate while data is thin.
// Daily weights over more than 28 days are needed for a 95% CI under 300 kcal/d (Hall & Chow 2011), so the window is 35 days.
async function energyModel(x: Ctx, forDate?: string, window = 35) {
  const p = x.profile, t = dayIn(x.tz);
  const since = new Date(Date.parse(forDate ?? t) - window * 86400000).toISOString().slice(0, 10);
  const [D, H, A] = await Promise.all([
    sb.from("days").select("date,weight_start,k,closed").eq("user_id", x.uid).gte("date", since).order("date").then(must),
    sb.from("health_days").select("date,steps,weight_kg,in_k").eq("user_id", x.uid).gte("date", since).then(must),
    sb.from("activities").select("date,type,minutes,intensity,met,source").eq("user_id", x.uid).gte("date", since).then(must),
  ]) as [{ date: string; weight_start: Num; k: number; closed: boolean }[], { date: string; steps: number | null; weight_kg: Num; in_k: Num }[], Activity[]];
  // Weights: Chop weigh-ins, plus Apple Health weights (scales, other apps) on days without one.
  const chopW = new Set((D ?? []).filter((d) => d.weight_start).map((d) => d.date));
  const weighs = [...(D ?? []).filter((d) => d.weight_start).map((d) => ({ date: d.date, kg: Number(d.weight_start) })),
    ...(H ?? []).filter((h) => h.weight_kg != null && !chopW.has(h.date)).map((h) => ({ date: h.date, kg: Number(h.weight_kg) }))]
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  let ew: number | null = null; for (const w of weighs) ew = ew == null ? w.kg : ew + 0.1 * (w.kg - ew); // smoothed current weight
  const kg = ew ?? 75, bmr = mifflin(kg, p), rho = kcalPerKg(kg, p);
  const act = (date: string) => {
    const st = (H ?? []).find((r) => r.date === date)?.steps ?? null;
    const w = (A ?? []).filter((a) => a.date === date).reduce((s, a) => s + workoutNet(a, kg, bmr), 0);
    return { kcal: (st != null ? stepsNet(st, kg, p, bmr) : 0) + w, known: st != null || w > 0, stepsKnown: st != null, workouts: w };
  };
  const first = weighs[0]?.date, last = weighs[weighs.length - 1]?.date;
  // Intake: days logged in Chop, plus days where other apps saved food to Apple Health and Chop has none.
  const chopK = new Set((D ?? []).filter((d) => Number(d.k) > 500).map((d) => d.date)), today = logDay(x.tz);
  const intakeDays = [...(D ?? []).filter((d) => d.closed && Number(d.k) > 500).map((d) => ({ date: d.date, k: Number(d.k) })),
    ...(H ?? []).filter((h) => Number(h.in_k) > 500 && !chopK.has(h.date) && h.date < today).map((h) => ({ date: h.date, k: Number(h.in_k) }))];
  const logged = intakeDays.filter((d) => first && d.date >= first && d.date < last!);
  const meanAct = logged.length ? logged.reduce((s, d) => s + act(d.date).kcal, 0) / logged.length : 0;
  const prior = bmr * BASE_PAL + meanAct;
  let observed: number | null = null, slope: number | null = null, conf = "low", typical = prior;
  const spanDays = first && last ? (Date.parse(last) - Date.parse(first)) / 86400000 : 0;
  if (logged.length >= 7 && weighs.length >= 5) {
    const x0 = Date.parse(first!); const xs = weighs.map((w) => (Date.parse(w.date) - x0) / 86400000), ys = weighs.map((w) => w.kg);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    slope = xs.reduce((a, v, i) => a + (v - mx) * (ys[i] - my), 0) / xs.reduce((a, v) => a + (v - mx) ** 2, 0); // kg/day, least squares
    observed = logged.reduce((s, d) => s + Number(d.k), 0) / logged.length - slope * rho.kcal;
    const w = Math.min(0.85, logged.length / 28);
    typical = w * observed + (1 - w) * prior;
    conf = logged.length >= 28 && weighs.length >= 21 && spanDays >= 28 ? "high" : logged.length >= 14 ? "medium" : "low";
  }
  const forDay = (date: string) => { const a = act(date); return !a.known ? typical : a.stepsKnown ? typical + (a.kcal - meanAct) : typical + a.workouts; };
  const spread = conf === "high" ? 150 : conf === "medium" ? 250 : 350;
  const target = forDate ?? t;
  return {
    maintenance_typical_day: r10(typical), range: [r10(typical - spread), r10(typical + spread)],
    estimate_for_date: { date: target, kcal: r10(forDay(target)) },
    confidence: conf,
    based_on: { logged_days: logged.length, weigh_ins: weighs.length, span_days: Math.round(spanDays), current_weight_kg: Math.round(kg * 100) / 100, weight_trend_kg_per_week: slope == null ? null : Math.round(slope * 700) / 100, kcal_per_kg_change: Math.round(rho.kcal), body_fat_pct: rho.body_fat_pct, body_fat_estimated: rho.estimated_bf },
    parts: { from_intake_and_weight: observed == null ? null : r10(observed), from_formula_and_movement: r10(prior), bmr_mifflin: Math.round(bmr) },
    method: "Typical day = blend of (a) the intake-balance method (Hall & Chow 2011; Sanghvi et al. 2015): mean logged intake minus weight-trend slope x energy per kg (Forbes/Hall partition, not a fixed 7,700) and (b) Mifflin-St Jeor x PAL 1.40 (FAO/WHO/UNU 2004) for a day up to 5,000 steps (Tudor-Locke 2013), plus extra steps as walking (Compendium 17190) and workouts (2024 Compendium METs), each net of the person's own resting rate (Byrne 2005; Kozey 2010). (a) counts for more as days build up, to 85%. A given day = typical day adjusted for that day's movement. Wrist 'active calories' are not used (Shcherbina et al. 2017: no device under 20% error).",
    profile_missing: !p.height_cm || !p.age || !p.sex ? "Add height, age and sex in settings for a better starting estimate." : null,
  };
}
async function movement(x: Ctx, date: string) {
  const [h, a] = await Promise.all([
    sb.from("health_days").select("steps").eq("user_id", x.uid).eq("date", date).maybeSingle().then(must),
    sb.from("activities").select("id,type,minutes,intensity,source").eq("user_id", x.uid).eq("date", date).then(must),
  ]);
  return { date, steps: (h as { steps?: number } | null)?.steps ?? null, workouts: a ?? [] };
}

// ---------- tools ----------
const itemSchema = {
  type: "object",
  properties: {
    foodId: { type: "string", description: "id from search_foods" },
    grams: { type: "number", description: "weight eaten in grams (raw weight for bone-in chicken)" },
    qty: { type: "number", description: "count, for unit foods like patties, bags, eggs" },
    bone: { description: "bone-in foods only: grams of bone, \"none\" if weighed without bone, or \"default\"" },
  },
  required: ["foodId"],
};
type Tool = { description: string; inputSchema: Record<string, unknown>; readOnly?: boolean; run: (x: Ctx, a: Record<string, unknown>) => Promise<unknown> };

const TOOLS: Record<string, Tool> = {
  get_today: {
    description: "Today's open day: entries with index, totals eaten, goal, ceiling, remaining, plus steps and workouts. Call before answering anything about today.",
    inputSchema: { type: "object", properties: {} }, readOnly: true,
    run: async (x) => { const d = await openDay(x); return { ...summary(d, x.profile), movement: await movement(x, d?.date ?? dayIn(x.tz)) }; },
  },
  get_history: {
    description: "Daily totals, goal, morning weight and (for closed days) estimated maintenance for the last N days, newest first.",
    inputSchema: { type: "object", properties: { days: { type: "number" }, entries: { type: "boolean" } } }, readOnly: true,
    run: async (x, a) => {
      const cols = a.entries === true || a.entries === "true" ? "*" : "date,weight_start,closed,k,p,c,f,tk,tp,tc,tf,est_out";
      return must(await sb.from("days").select(cols).eq("user_id", x.uid).order("date", { ascending: false }).limit(Math.min(400, num(a.days) ?? 14)));
    },
  },
  get_day: {
    description: "One day's full entry list by date (YYYY-MM-DD).",
    inputSchema: { type: "object", properties: { date: { type: "string" } }, required: ["date"] }, readOnly: true,
    run: async (x, a) => (await sb.from("days").select("*").eq("user_id", x.uid).eq("date", String(a.date)).maybeSingle()).data ?? { note: "No log for that date." },
  },
  read_message: {
    description: "Troubleshooting only: what the in-app AI makes of a message, without logging anything.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, readOnly: true,
    run: async (x, a) => { const r = await parseText(x, String(a.text)); return { ...r.result, _ai: r.used }; },
  },
  past_meals: {
    description: "Foods the user ate before that are NOT in the saved library (custom entries and estimates never saved), newest first, with the figures used then (per 100 g when weighed). Call this when search_foods finds nothing, BEFORE any online estimate, and reuse those figures.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, days: { type: "number" } } }, readOnly: true,
    run: async (x, a) => pastMeals(await pastDays(x, Math.min(Number(a.days) || 365, 730)), await getFoods(x), String(a.query ?? ""), 30),
  },
  search_foods: {
    description: "The user's saved food library with exact rates. ALWAYS check here first and use these rates; only estimate a food that is not saved. Without a query, returns every food.",
    inputSchema: { type: "object", properties: { query: { type: "string" } } }, readOnly: true,
    run: async (x, a) => {
      const q = String(a.query ?? "").toLowerCase().trim(); const words = q.split(/\s+/).filter(Boolean);
      return (await getFoods(x)).filter((f) => !q || words.some((w) => f.name.toLowerCase().includes(w) || f.aliases.some((al) => al.toLowerCase().includes(w))))
        .map((f) => ({ id: f.id, name: f.name, aliases: f.aliases, rate: rateText(f), basis: f.basis, per: f.per, k: f.k, p: f.p, c: f.c, f: f.f, unit: f.unit, unit_grams: f.unit_grams, bone_in: f.bone_in, confidence: f.conf, source: f.source, history: f.history , recipe: f.recipe ? { cooked_g: (f.recipe as { cooked_g?: number }).cooked_g ?? null, made: (f.recipe as { made?: string }).made ?? null, ingredients: ((f.recipe as { ingredients?: { name: string }[] }).ingredients ?? []).map((g) => g.name) } : null}));
    },
  },
  log_food: {
    description: "Log library foods to today. Give foodId plus grams or qty per item; the server calculates. plan_only true returns numbers without saving (for 'can I fit' questions). drip_g logs rendered airfry fat as a negative entry.",
    inputSchema: { type: "object", properties: { items: { type: "array", items: itemSchema }, drip_g: { type: "number" }, plan_only: { type: "boolean" } }, required: ["items"] },
    run: async (x, a) => {
      const fs = await getFoods(x);
      const out = ((Array.isArray(a.items) ? a.items : []) as Item[]).map((it) => {
        const food = fs.find((f) => f.id === String(it.foodId));
        if (!food) throw new Error(`Unknown foodId "${it.foodId}". Call search_foods, or save_food first.`);
        return calc(food, it, Number(x.profile.bone_share));
      });
      const drip = num(a.drip_g); if (drip) out.push(dripEntry(drip));
      const d = await openDay(x), add = totals(out);
      if (a.plan_only) return { plan_only: true, items: out, adds: { k: r1(add.k), p: r1(add.p), c: r1(add.c), f: r1(add.f) }, day_would_be: r1((d ? totals(d.entries).k : 0) + add.k), goal: d?.tk ?? x.profile.k, ceiling: x.profile.ceiling };
      if (!d) throw new Error("Couldn't open today's log. Try again.");
      d.entries.push(...out); await saveDay(d);
      return { logged: out, ...summary(d, x.profile) };
    },
  },
  how_much_can_i_have: {
    description: "Grams (or count) of one library food that fills the calories left to the goal (or the ceiling). Logs nothing.",
    inputSchema: { type: "object", properties: { foodId: { type: "string" }, target: { type: "string", enum: ["goal", "ceiling"] } }, required: ["foodId"] }, readOnly: true,
    run: async (x, a) => {
      const food = (await getFoods(x)).find((f) => f.id === String(a.foodId)); if (!food) throw new Error("Unknown foodId");
      const d = await openDay(x); const cap = a.target === "ceiling" && x.profile.ceiling ? Number(x.profile.ceiling) : Number(d?.tk ?? x.profile.k);
      const left = cap - (d ? totals(d.entries).k : 0);
      const one = calc(food, food.basis === "unit" ? { foodId: food.id, qty: 1 } : { foodId: food.id, grams: 100 }, Number(x.profile.bone_share));
      const amt = left <= 0 ? 0 : food.basis === "unit" ? Math.floor(left / one.k) : Math.floor((left / one.k) * 100);
      return { food: food.name, kcal_left: r1(left), amount: amt, unit: food.basis === "unit" ? (food.unit ?? "unit") : "g" };
    },
  },
  add_custom_entry: {
    description: "Log a one-off food NOT in the library with your estimated totals for the amount eaten. Prefer save_food + log_food for anything eaten again.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, k: { type: "number" }, p: { type: "number" }, c: { type: "number" }, f: { type: "number" }, source: { type: "string" } }, required: ["name", "k"] },
    run: async (x, a) => {
      const d = await openDay(x); if (!d) throw new Error("No open day. Call weigh_in first.");
      const e: Entry = { name: String(a.name), k: r1(num(a.k) ?? 0), p: r1(num(a.p) ?? 0), c: r1(num(a.c) ?? 0), f: r1(num(a.f) ?? 0), src: String(a.source ?? "estimate") + " · est." };
      d.entries.push(e); await saveDay(d); return { logged: e, ...summary(d, x.profile) };
    },
  },
  edit_entry: {
    description: "Change or remove one of today's entries by index (from get_today). 'delete' removes it; 'set_amount' recalculates with new grams or qty (remove 20g from a 284g entry = grams 264).",
    inputSchema: { type: "object", properties: { index: { type: "number" }, action: { type: "string", enum: ["delete", "set_amount"] }, grams: { type: "number" }, qty: { type: "number" }, foodId: { type: "string" } }, required: ["index", "action"] },
    run: async (x, a) => {
      const d = await openDay(x); if (!d) throw new Error("No open day.");
      const i = num(a.index)!; const e = d.entries[i]; if (!e) throw new Error("No entry at that index.");
      if (a.action === "delete") d.entries.splice(i, 1);
      else {
        const fid = String(a.foodId ?? e.foodId ?? ""); const food = (await getFoods(x)).find((f) => f.id === fid);
        if (!food) throw new Error("That entry has no library food; pass foodId.");
        d.entries[i] = calc(food, { foodId: fid, grams: num(a.grams), qty: num(a.qty) }, Number(x.profile.bone_share));
      }
      await saveDay(d); return summary(d, x.profile);
    },
  },
  weigh_in: {
    description: "Weigh-in in kg (optional, whenever the user weighs). Sets today's weight. Days also start on their own at 06:00 local time; a weigh-in before then closes the previous day early (recording its estimated maintenance and how the day compared) and opens today.",
    inputSchema: { type: "object", properties: { kg: { type: "number" } }, required: ["kg"] },
    run: async (x, a) => {
      const kg = num(a.kg); if (kg == null || kg < 25 || kg > 300) throw new Error("Weight must be in kg.");
      const t = dayIn(x.tz), od = await openDay(x), p = x.profile; let closed = null;
      if (od && od.date < t) {
        closed = { ...(await closeDay(x, od)), weight_change_kg: od.weight_start ? Math.round((kg - Number(od.weight_start)) * 100) / 100 : null };
      }
      const ex = (await sb.from("days").select("*").eq("user_id", x.uid).eq("date", t).maybeSingle()).data as Day | null;
      const d: Day = ex ? { ...ex, weight_start: kg, closed: false, ...(Number(ex.weight_start) !== kg ? { health_weight_at: null } : {}) } as Day : { user_id: x.uid, date: t, weight_start: kg, closed: false, entries: [], tk: p.k, tp: p.p, tc: p.c, tf: p.f, k: 0, p: 0, c: 0, f: 0 };
      await saveDay(d);
      return { closed_day: closed, opened: d.date, weight_start: kg };
    },
  },
  build_recipe: {
    description: "Batch cooking: turn a pot's ingredients into one saved food. Give each ingredient as it went into the pot (foodId plus grams or qty; raw weights use raw rates) and the cooked weight of the whole batch: cooked_g, or pot_gross_g (pot with the food) and pot_tare_g (empty pot). The server totals the ingredients, divides by the cooked weight and saves a per-100 g food; pass id to update the same dish next time it's cooked (old rate kept in history). Water and other zero-calorie ingredients can be left out. Bone-in meat should be logged separately, not as an ingredient, because bones stay in the pot weight. Then log portions with log_food by their cooked grams. preview true returns the numbers without saving.",
    inputSchema: { type: "object", properties: {
      name: { type: "string" }, id: { type: "string" }, aliases: { type: "array", items: { type: "string" } },
      ingredients: { type: "array", items: itemSchema }, cooked_g: { type: "number" }, pot_gross_g: { type: "number" }, pot_tare_g: { type: "number" }, preview: { type: "boolean" } }, required: ["name", "ingredients"] },
    run: async (x, a) => {
      const fs = await getFoods(x), items = (Array.isArray(a.ingredients) ? a.ingredients : []) as Item[];
      if (!items.length) throw new Error("List the ingredients that went into the pot.");
      const parts = items.map((it) => {
        const food = fs.find((f) => f.id === String(it.foodId));
        if (!food) throw new Error(`Unknown foodId "${it.foodId}". Call search_foods, or save_food first.`);
        return { ...calc(food, it, Number(x.profile.bone_share)), foodId: food.id, grams: num(it.grams), qty: num(it.qty) };
      });
      const gross = num(a.pot_gross_g), tare = num(a.pot_tare_g);
      const cooked = num(a.cooked_g) ?? (gross != null && tare != null ? gross - tare : null);
      if (cooked == null || cooked <= 0) throw new Error("Give the cooked weight of the whole batch: cooked_g, or the pot with food (pot_gross_g) and the empty pot (pot_tare_g).");
      const tot = totals(parts), rawG = parts.reduce((s, p) => s + (p.grams ?? 0), 0);
      const per = (v: number) => Math.round((v / cooked) * 1000) / 10; // per 100 g, one decimal
      const rate = { k: per(tot.k), p: per(tot.p), c: per(tot.c), f: per(tot.f) };
      const warn = rawG && (cooked < rawG * 0.4 || cooked > rawG * 6) ? `The cooked weight (${Math.round(cooked)} g) is unusual for ${Math.round(rawG)} g of ingredients. Check the pot weights.` : null;
      const recipe = { cooked_g: Math.round(cooked), pot_gross_g: gross, pot_tare_g: tare, made: dayIn(x.tz),
        ingredients: parts.map((p) => ({ foodId: p.foodId, name: p.name, grams: p.grams, qty: p.qty, k: r1(p.k), p: r1(p.p), c: r1(p.c), f: r1(p.f) })),
        totals: { k: r1(tot.k), p: r1(tot.p), c: r1(tot.c), f: r1(tot.f) } };
      const out = { name: String(a.name), per_100g: rate, batch: recipe.totals, cooked_g: recipe.cooked_g, ingredients: recipe.ingredients, warning: warn };
      if (a.preview) return { preview: true, ...out };
      const existing = a.id ? fs.find((f) => f.id === String(a.id)) : fs.find((f) => f.recipe && f.name.toLowerCase() === String(a.name).toLowerCase());
      const saved = await TOOLS.save_food.run(x, { id: existing?.id, name: String(a.name), aliases: Array.isArray(a.aliases) ? a.aliases : existing?.aliases ?? [String(a.name).toLowerCase()],
        basis: "g", per: 100, ...rate, bone_in: false, conf: "recipe", source: `Your recipe: ${recipe.cooked_g} g cooked from ${recipe.ingredients.map((i) => i.name).join(", ")}` }) as { created?: string; updated?: string };
      const id = saved.created ?? saved.updated ?? existing?.id;
      must(await sb.from("foods").update({ recipe }).eq("user_id", x.uid).eq("id", id));
      return { saved: id, ...out, next: `Log portions by cooked weight: log_food with foodId "${id}".` };
    },
  },
  save_food: {
    description: "Add a food, or update a saved food's rate from a new label (pass its id). The old rate goes to history and the new one applies from today; past days keep their numbers.",
    inputSchema: { type: "object", properties: {
      id: { type: "string" }, name: { type: "string" }, aliases: { type: "array", items: { type: "string" } }, basis: { type: "string", enum: ["g", "unit"] }, per: { type: "number" },
      unit: { type: "string" }, unit_grams: { type: "number" }, k: { type: "number" }, p: { type: "number" }, c: { type: "number" }, f: { type: "number" },
      bone_in: { type: "boolean" }, source: { type: "string" }, conf: { type: "string", enum: ["label", "db", "est", "recipe"] } }, required: ["name", "k"] },
    run: async (x, a) => {
      const fs = await getFoods(x), t = dayIn(x.tz); const old = a.id ? fs.find((f) => f.id === String(a.id)) : undefined;
      const v: Partial<Food> = {
        name: String(a.name), basis: a.basis === "unit" ? "unit" : a.basis === "g" ? "g" : old?.basis ?? "g",
        per: num(a.per) ?? old?.per ?? (a.basis === "unit" ? 1 : 100), k: num(a.k) ?? 0, p: num(a.p) ?? old?.p ?? 0, c: num(a.c) ?? old?.c ?? 0, f: num(a.f) ?? old?.f ?? 0,
        source: a.source != null ? String(a.source) : old?.source ?? null, conf: String(a.conf ?? (old ? "label" : "est")), updated: t,
      };
      if (Array.isArray(a.aliases)) v.aliases = a.aliases.map(String);
      if (a.unit !== undefined) v.unit = a.unit ? String(a.unit) : null;
      if (a.unit_grams !== undefined) v.unit_grams = num(a.unit_grams);
      if (a.bone_in !== undefined) v.bone_in = !!a.bone_in;
      if (old) {
        const changed = (["basis", "per", "k", "p", "c", "f"] as const).some((k) => String(v[k]) !== String(old[k]));
        if (changed) v.history = [...(old.history ?? []).slice(-9), { until: t, basis: old.basis, per: old.per, unit: old.unit, k: old.k, p: old.p, c: old.c, f: old.f, source: old.source }];
        must(await sb.from("foods").update(v).eq("user_id", x.uid).eq("id", old.id));
        return { updated: old.id, was: rateText(old), now: rateText({ ...old, ...v } as Food), note: changed ? "Old rate kept in history. Applies from today." : "Details updated." };
      }
      let id = slug(v.name!); if (fs.some((f) => f.id === id)) id += "-" + Date.now().toString(36).slice(-4);
      must(await sb.from("foods").insert({ user_id: x.uid, id, aliases: [], history: [], bone_in: false, ...v }));
      return { created: id, rate: rateText(v as Food) };
    },
  },
  delete_food: {
    description: "Remove a food from the library by id. Only when the user asks.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run: async (x, a) => { must(await sb.from("foods").delete().eq("user_id", x.uid).eq("id", String(a.id))); return { deleted: a.id }; },
  },
  log_activity: {
    description: "Log a workout the phone can't see (swimming, football, a gym session without a watch): type, minutes, intensity (light, moderate, vigorous). Show it as movement, not calories.",
    inputSchema: { type: "object", properties: { type: { type: "string" }, minutes: { type: "number" }, intensity: { type: "string", enum: ["light", "moderate", "vigorous"] }, date: { type: "string" }, note: { type: "string" } }, required: ["type", "minutes"] },
    run: async (x, a) => {
      const date = String(a.date ?? dayIn(x.tz)), intensity = String(a.intensity ?? "moderate"), minutes = num(a.minutes);
      if (!minutes) throw new Error("Give the duration in minutes.");
      must(await sb.from("activities").insert({ user_id: x.uid, date, type: normType(String(a.type)), minutes, intensity, met: metFor(String(a.type), intensity), source: "manual", note: a.note ? String(a.note) : null }));
      return { logged: `${normType(String(a.type))} ${minutes} min (${intensity})`, movement: await movement(x, date) };
    },
  },
  delete_activity: {
    description: "Remove a logged activity by its id (from get_movement).",
    inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
    run: async (x, a) => { must(await sb.from("activities").delete().eq("user_id", x.uid).eq("id", num(a.id))); return { deleted: a.id }; },
  },
  get_movement: {
    description: "Steps and workouts for a date (default today). Movement only.",
    inputSchema: { type: "object", properties: { date: { type: "string" } } }, readOnly: true,
    run: async (x, a) => movement(x, String(a.date ?? dayIn(x.tz))),
  },
  health_sync: {
    description: "Used by the iPhone Shortcut: upserts a day's steps, Health weight and workouts from Apple Health. Safe to run many times a day. weigh_in true also logs the weight as the morning weigh-in.",
    inputSchema: { type: "object", properties: { date: { type: "string" }, steps: { type: "number" }, active_kcal: { type: "number" }, resting_kcal: { type: "number" }, weight_kg: { type: "number" }, workouts: { type: "array", items: { type: "object" } }, weigh_in: { type: "boolean" }, days: { type: "array", items: { type: "object" }, description: "history: [{date, steps}] daily totals, e.g. the last 90 days" } } },
    run: async (x, a) => {
      let backfilled = 0;
      for (const d of (Array.isArray(a.days) ? a.days : []) as Record<string, unknown>[]) {
        const dd = isoDay(d.date), st = num(d.steps); if (!dd || st == null) continue;
        const r = await sb.from("health_days").upsert({ user_id: x.uid, date: dd, steps: Math.round(st), source: "apple-health", updated_at: new Date().toISOString() }, { onConflict: "user_id,date" });
        if (!r.error) backfilled++;
      }
      if (a.steps == null && a.weight_kg == null && !Array.isArray(a.workouts)) return { ok: true, days_synced: backfilled };
      const date = isoDay(a.date) ?? dayIn(x.tz);
      const row: Record<string, unknown> = { user_id: x.uid, date, source: "apple-health", updated_at: new Date().toISOString() };
      for (const k of ["steps", "active_kcal", "resting_kcal", "weight_kg"]) { const v = num(a[k]); if (v != null) row[k] = k === "steps" ? Math.round(v) : v; }
      must(await sb.from("health_days").upsert(row, { onConflict: "user_id,date" }));
      let synced = 0;
      for (const w of (Array.isArray(a.workouts) ? a.workouts : []) as Record<string, unknown>[]) {
        const minutes = toMinutes(w.minutes) ?? (num(w.duration_s) != null ? num(w.duration_s)! / 60 : null); if (!minutes) continue;
        const type = normType(String(w.type ?? "other")), intensity = String(w.intensity ?? "moderate");
        const r = await sb.from("activities").upsert({ user_id: x.uid, date: isoDay(w.date ?? w.start) ?? date, type, minutes: Math.round(minutes), intensity, met: metFor(type, intensity), source: "health", ext_id: String(w.id ?? w.start ?? `${date}-${type}-${minutes}`) }, { onConflict: "user_id,ext_id" });
        if (!r.error) synced++;
      }
      const weigh = a.weigh_in && num(a.weight_kg) != null ? await TOOLS.weigh_in.run(x, { kg: num(a.weight_kg) }) : null;
      return { ok: true, date, steps: row.steps ?? null, workouts_synced: synced, days_synced: backfilled, weigh_in: weigh };
    },
  },
  get_maintenance: {
    description: "The user's estimated maintenance calories (typical day, range, a given day's estimate, confidence and method) from intake, weight trend, steps and workouts. Give it when the user asks about maintenance, TDEE, calories burned or how a day compared; it is also included in the weigh-in day-close recap. Don't volunteer it mid-day.",
    inputSchema: { type: "object", properties: { date: { type: "string", description: "a day to estimate, default today" }, window_days: { type: "number" } } }, readOnly: true,
    run: async (x, a) => energyModel(x, a.date ? String(a.date) : undefined, num(a.window_days) ?? 35),
  },
  set_targets: {
    description: "Change the calorie goal, macro targets (p, c, f grams), optional ceiling, or chicken bone share (0-1). Applies to the open day too.",
    inputSchema: { type: "object", properties: { k: { type: "number" }, p: { type: "number" }, c: { type: "number" }, f: { type: "number" }, ceiling: { type: "number" }, bone_share: { type: "number" } } },
    run: async (x, a) => {
      const patch: Record<string, unknown> = {}; for (const k of ["k", "p", "c", "f", "bone_share"]) if (num(a[k]) != null) patch[k] = num(a[k]);
      if (a.ceiling !== undefined) patch.ceiling = num(a.ceiling);
      must(await sb.from("profiles").update(patch).eq("user_id", x.uid));
      const d = await openDay(x);
      if (d) { if (patch.k) d.tk = patch.k as number; if (patch.p) d.tp = patch.p as number; if (patch.c) d.tc = patch.c as number; if (patch.f) d.tf = patch.f as number; await saveDay(d); }
      return must(await sb.from("profiles").select("*").eq("user_id", x.uid).single());
    },
  },
  set_profile: {
    description: "Name, height (cm), age, sex, optional body-fat % (improves the energy-per-kg estimate), time zone (IANA, e.g. Africa/Accra) and calm mode (hide numbers on Today).",
    inputSchema: { type: "object", properties: { display_name: { type: "string" }, height_cm: { type: "number" }, age: { type: "number" }, body_fat_pct: { type: "number" }, sex: { type: "string", enum: ["male", "female"] }, tz: { type: "string" }, calm_mode: { type: "boolean" }, health_read: { type: "object", description: "What the phone shortcut reads from Apple Health: {weight, food, cycle} booleans" } } },
    run: async (x, a) => {
      const patch: Record<string, unknown> = {};
      for (const k of ["height_cm", "age", "body_fat_pct"]) if (num(a[k]) != null) patch[k] = num(a[k]);
      for (const k of ["display_name", "sex", "tz"]) if (a[k]) patch[k] = String(a[k]);
      if (a.calm_mode !== undefined) patch.calm_mode = a.calm_mode === true || a.calm_mode === "true";
      if (a.health_read && typeof a.health_read === "object") {
        const cur = ((x.profile as unknown as { health_read?: Record<string, boolean> }).health_read) ?? {};
        const hr: Record<string, boolean> = { ...cur };
        for (const k of ["weight", "food", "cycle"]) if (k in (a.health_read as Record<string, unknown>)) hr[k] = (a.health_read as Record<string, unknown>)[k] === true;
        patch.health_read = hr;
      }
      must(await sb.from("profiles").update(patch).eq("user_id", x.uid));
      return must(await sb.from("profiles").select("*").eq("user_id", x.uid).single());
    },
  },
  get_activities: {
    description: "Workouts logged by hand or from Apple Health over the last N days (date, type, minutes, intensity, source).",
    inputSchema: { type: "object", properties: { days: { type: "number" } } }, readOnly: true,
    run: async (x, a) => must(await sb.from("activities").select("id,date,type,minutes,intensity,source").eq("user_id", x.uid)
      .gte("date", new Date(Date.now() - Math.min(400, num(a.days) ?? 60) * 86400000).toISOString().slice(0, 10)).order("date")),
  },
  get_health_days: {
    description: "What Apple Health (or Health Connect) sent per day: steps, weight from scales or other apps, food other apps logged (in_k etc., Chop's own excluded) and menstrual flow. For trends and cycle-aware answers; menstrual data only when the user raises it or asks.",
    inputSchema: { type: "object", properties: { days: { type: "number" } } }, readOnly: true,
    run: async (x, a) => must(await sb.from("health_days").select("date,steps,weight_kg,in_k,in_p,in_c,in_f,cycle_flow").eq("user_id", x.uid)
      .gte("date", new Date(Date.now() - Math.min(400, num(a.days) ?? 60) * 86400000).toISOString().slice(0, 10)).order("date")),
  },
  get_settings: {
    description: "Goal, macro targets, ceiling, profile and calm mode.",
    inputSchema: { type: "object", properties: {} }, readOnly: true,
    run: async (x) => must(await sb.from("profiles").select("*").eq("user_id", x.uid).single()),
  },
};

// ---------- AI chain: try each linked AI in order, fall over on any failure ----------
interface Provider { id: number; provider: string; model: string; key_enc: string; position: number; enabled: boolean }
async function sharedUse(x: Ctx) {
  const day = dayIn(x.tz);
  const r = await sb.from("ai_usage").select("n").eq("user_id", x.uid).eq("day", day).maybeSingle();
  return { day, used: Number((r.data as { n?: number } | null)?.n ?? 0) };
}
async function aiChain(x: Ctx, prompt: string, image?: { data: string; mime: string }) {
  const list = (must(await sb.from("ai_providers").select("*").eq("user_id", x.uid).eq("enabled", true).order("position")) ?? []) as Provider[];
  const tried: { provider: string; model: string; error?: string }[] = [];
  for (const p of list) {
    try {
      const out = await callOne(p.provider, p.model, await unseal(p.key_enc), prompt, image);
      await sb.from("ai_providers").update({ last_ok_at: new Date().toISOString(), last_error: null }).eq("id", p.id);
      return { result: out, used: { provider: p.provider, model: p.model }, tried };
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 200);
      tried.push({ provider: p.provider, model: p.model, error: msg });
      await sb.from("ai_providers").update({ last_error: msg }).eq("id", p.id);
    }
  }
  let capped = false;
  if (DEFAULT_GEMINI_KEY) {
    const use = await sharedUse(x);
    if (use.used >= SHARED_AI_DAILY) capped = true;
    else {
      await sb.from("ai_usage").upsert({ user_id: x.uid, day: use.day, n: use.used + 1 }, { onConflict: "user_id,day" });
      for (const model of DEFAULT_GEMINI_MODELS) {
        try { return { result: await callOne("gemini", model, DEFAULT_GEMINI_KEY, prompt, image), used: { provider: "Chop free AI", model }, tried }; }
        catch (e) { tried.push({ provider: "Chop free AI", model, error: String((e as Error).message).slice(0, 200) }); }
      }
    }
  }
  const msg = capped ? `You've used today's ${SHARED_AI_DAILY} free AI messages. Link your own AI in You, AI agents (OpenRouter has free models), or keep logging from Claude or ChatGPT.`
    : list.length ? "Every linked AI failed. Check their keys or limits in You, AI agents."
    : DEFAULT_GEMINI_KEY ? "Chop's free AI is busy right now. Try again in a minute, or link your own in You, AI agents."
    : "No AI linked yet. Add one in You, AI agents.";
  throw Object.assign(new Error(msg), { tried });
}
async function parseText(x: Ctx, text: string) {
        const prompt = await parsePrompt(x, text);
        let r = await aiChain(x, prompt);
        const odd = oddMatches(await getFoods(x), r.result);
        if (odd.length) { // a word the user said isn't in the matched food's name: ask the AI once more to check
          try { r = await aiChain(x, prompt + `\n\nCHECK: these matches look wrong because the user's words name something the library food's name does not: ${odd.join("; ")}. If the user's words are a different variety or food, set foodId null and give a newFood named with their words. Keep the id only if it truly is the same food.`); } catch { /* keep first answer */ }
        }
        const o = r.result as { intent?: string; ask?: string; items?: unknown[] }; console.log("parse", JSON.stringify({ intent: o?.intent, ask: o?.ask ?? null, items: o?.items?.length ?? 0, odd: odd.length }));
        return r;
}
async function pastDays(x: Ctx, n = 120) {
  const since = new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  return ((await sb.from("days").select("date,entries").eq("user_id", x.uid).gte("date", since)).data ?? []) as { date: string; entries: Entry[] }[];
}
async function parsePrompt(x: Ctx, text: string) {
  const [fs, d, pd] = await Promise.all([getFoods(x), openDay(x), pastDays(x)]);
  const past = pastMeals(pd, fs).map((m) => `${m.name} | ${m.date} | ${m.per100 ? `per 100g: ${m.per100.k} kcal / ${m.per100.p}P / ${m.per100.c}C / ${m.per100.f}F` : `as logged${m.qty ? ` (x${m.qty})` : ""}: ${m.k} kcal / ${m.p}P / ${m.c}C / ${m.f}F`}`).join("\n");
  const lib = fs.map((f) => `${f.id} | ${f.name}${f.aliases.length ? " | aka " + f.aliases.join(", ") : ""} | ${f.basis === "unit" ? "per " + (f.unit ?? "unit") : "per " + f.per + "g" + (f.unit ? ` (${f.unit} = ${f.unit_grams}g)` : "")}${f.bone_in ? " | bone-in" : ""}${f.recipe ? " | recipe" : ""}`).join("\n");
  const ents = d?.entries.length ? d.entries.map((e, i) => `${i} | ${e.name}${e.foodId ? " | foodId " + e.foodId : ""}`).join("\n") : "(none)";
  return `You turn one food-log message into JSON. The server does all arithmetic; you only identify foods, amounts and intent. Never invent a rate for a food in the library.

LIBRARY (id | name | aliases | basis | flags):
${lib || "(empty)"}

PAST MEALS (eaten before but not in the library; name | date | figures used then):
${past || "(none)"}

TODAY'S ENTRIES (index | name):
${ents}

DAY SO FAR: ${JSON.stringify(summary(d, x.profile))}

MESSAGE: ${JSON.stringify(text)}

Rules:
- Match each food to a library id only when it is the same food: same type, variety and flavour. Library wins for the same food.
- A word that names a different variety makes it a DIFFERENT food, even if the rest matches: "white chocolate sauce" and "milk chocolate sauce" are not "Chocolate sauce"; "dark chocolate" is not "Milk chocolate"; "strawberry yogurt" is not "Plain yogurt"; "chicken drumstick" is not "Chicken thigh"; "diet coke" is not "Coca-Cola". Use a newFood named with the user's words (or ask).
- Two items in one message that the user names differently are two different foods; never map both to the same id unless the user's words are the same food.
- Put the user's own words for each item in "said" (e.g. "white chocolate sauce").
- Grams go in "grams"; counts go in "qty". "50g protein powder" means 50 g of dry powder.
- Bone-in foods: stated bone weight in "bone" (grams); "boneless"/"meat only" means "bone":"none"; else "bone":"default".
- Airfry drip grams go in "drip_g" (midpoint of a range).
- Raw vs cooked: if the message says raw or cooked and the library food is the other state, it is NOT a match. Use a newFood in the right state, or ask.
- If the message doesn't say raw or cooked and the library has the food in one state only, use that one. Don't ask.
- Only ask when you truly can't log it (no amount at all, or two library foods fit equally). Never ask about something the library already settles.
- The LIBRARY always comes before PAST MEALS. A food not in the library but in PAST MEALS (same food, same variety): reuse those figures before any other estimate. newFood with the per-100 g rate from that line (or "basis":"unit","per":1 with its totals when it was logged without a weight), "conf":"est", "source":"your log on <date>".
- A food not in the library: foodId null and "newFood": {"name":s,"aliases":[s],"basis":"g"|"unit","per":100,"unit":null,"unit_grams":null,"k":n,"p":n,"c":n,"f":n,"bone_in":false,"conf":"label"|"db"|"est","source":s}. Rates are per 100 g (or per unit) of the food in the state it was weighed. Estimate them with ESTIMATING below.

ESTIMATING A NEW FOOD (follow in order):
1. Source, first that fits: the label in the message; the user's own PAST MEALS; USDA FoodData Central (Foundation/SR Legacy); for Ghanaian and West African foods the FAO/INFOODS West African Food Composition Table 2019; the brand's or restaurant's published nutrition; else a component build (step 4). If none fits, set "ask".
2. Match the state to the weight: raw weight uses a raw rate; cooked weight uses the cooked rate for that method (boiled, fried, grilled, stewed). Fried foods use a fried entry (it includes absorbed oil).
3. Bone-in meat: set bone_in true and give the rate for meat plus skin; the server removes the bone share.
4. Mixed dishes (stew, jollof, waakye, loaded fries, sandwich): split into components with weight shares, combine their rates into one per-100 g rate, and write the shares in "source" (e.g. "est.: fries 50% USDA, chicken 30%, cheese 8%, mayo/ketchup 12%").
5. Check: 4*p + 4*c + 9*f should be within about 10% of k; kcal per 100 g must be plausible for the food type (vegetables 20-60, cooked starches 100-180, lean meat/fish 110-200, fried foods 250-550, sweets 350-550, nuts/peanut butter 550-650, oil 884).
6. "conf": "label" for a label, "db" for a table entry, "est" for a component build or stand-in. "source" names the table or label, plus any assumption.
- New label values for a library food: intent "rate", "rates":[{"id":id,"basis":"g","per":100,"k":n,"p":n,"c":n,"f":n}].
- A workout ("swam 40 minutes", "football for an hour"): intent "activity", "activities":[{"type":s,"minutes":n,"intensity":"light"|"moderate"|"vigorous"}].
- Batch cooking (ingredients that went into a pot, plus the pot or cooked weight): intent "recipe", "recipe":{"name":s,"id":library recipe id if it's the same dish else null,"cooked_g":n|null,"pot_gross_g":n|null,"pot_tare_g":n|null,"portion_g":n|null} and the ingredients in "items" (same shape as log items, raw weights matched to raw foods). Leave out water and salt. Bone-in meat is not an ingredient: log it as a normal item instead. portion_g is a serving eaten now, if one is mentioned.
- intent: "plan" (can I fit / how much can I have / I'll have), "log", "edit", "rate", "activity", "recipe", "question" (short neutral answer in "reply").
- How much X can I have: item with grams and qty null.
- edit: "edits":[{"index":n,"action":"delete"} or {"index":n,"action":"set_amount","grams":n,"qty":null,"foodId":id}].
- If essential info is missing, set "ask" to one short question.

JSON shape: {"intent":"log","items":[{"said":"cassava","foodId":"cassava","grams":284,"qty":null,"bone":"default","newFood":null}],"drip_g":null,"edits":[],"rates":[],"activities":[],"recipe":null,"ask":null,"reply":null}`;
}
async function labelPrompt(x: Ctx, note: string) {
  const fs = await getFoods(x);
  return `This photo is a nutrition label. Match it to the user's food library if it is clearly one of these foods:
${fs.map((f) => `${f.id} | ${f.name} | ${f.aliases.join(", ")}`).join("\n")}
User's note: ${JSON.stringify(note)}
Read per 100 g if shown, else per serving with its grams. Reply JSON only:
{"id":"fries"|null,"name":"Product name","basis":"g","per":100,"k":n,"p":n,"c":n,"f":n,"readable":true,"note":"anything unclear"}`;
}

// ---------- MCP ----------
const MCP_INSTRUCTIONS = [
  "Chop: the user's personal food, weight and movement log. Follow these rules every time.",
  "1. Before logging, call search_foods and use the saved rate. If a food isn't saved, call past_meals and reuse the figures from when they ate it before (offer to save it). Only if it was never eaten before, ask for the nutrition label or use a reputable source (USDA FoodData Central; the FAO/INFOODS West African table for Ghanaian dishes), say it's an estimate, and offer to save it with save_food.",
  "2. Never compute macros yourself: pass foodId plus grams or qty to log_food and let the server calculate.",
  "3. Bone-in chicken: pass the raw weight; the server applies the user's bone share unless they give the bone weight (bone). Air-fried with drip: pass drip_g.",
  "4. 'Can I fit X' or 'how much X can I have': use plan_only or how_much_can_i_have and log nothing.",
  "5. Days start on their own at 06:00 local time, so snacks after midnight count to the day before. Weigh-ins are optional: a bare number like 76.4 is a weigh-in (weigh_in). When a response includes closed_day, show that day's totals vs goal, the weight change, and how it compared with estimated maintenance, in neutral words. Never ask for a weigh-in before logging food.",
  "6. A new label for a saved food goes to save_food with that food's id (old rate kept in history; applies from today).",
  "7. After every log, reply with a compact table (item, kcal, P, C, F) and what's left of the calorie goal; mention the ceiling only once the goal is passed. No extra commentary unless asked.",
  "8. Workouts the phone can't see go to log_activity. Describe movement in steps and minutes, never calories burned.",
  "9. Give maintenance (get_maintenance) only when asked or at day close.",
  "10. Be neutral about food: no warnings, guilt or praise.",
  "11. If an amount is ambiguous (raw or cooked, grams), ask one short question before logging.",
  "12. Estimating a food that isn't saved: (a) source order: the label, the user's earlier logs, USDA FoodData Central, FAO/INFOODS West African table 2019 for Ghanaian foods, the brand's published nutrition, else a component build; never invent a rate. (b) Match raw or cooked to how it was weighed; a raw-weighed food needs a raw rate. (c) Mixed dishes: split into components with weight shares and write the shares in the source. (d) Check 4P + 4C + 9F is within about 10% of kcal and that kcal per 100 g is plausible for the food type. (e) Save it with save_food (conf label, db or est) before log_food, so the next log uses the same rate. Mark estimates as est. in the reply.",
  "13. Batch cooking (he weighs what goes into a pot, then the cooked pot): call build_recipe with each ingredient as it went in (raw weights, raw rates) and the cooked weight (cooked_g, or pot with food minus the empty pot). Leave out water; log bone-in meat separately. It saves the dish as a per-100 g food; log servings with log_food by cooked grams. When he cooks the same dish again, pass its id so the rate updates.",
  "14. Apple Health data (get_health_days): weights from scales count as weigh-ins in the maintenance estimate; food other apps logged counts for days not logged in Chop. Menstrual cycle: only bring it up when the user asks or raises it; describe the phase and evidence-based points neutrally (appetite is often higher in the luteal phase; iron needs during the period), never as a rule to eat less.",
].join("\n");
async function handleRpc(x: Ctx, msg: { id?: unknown; method: string; params?: Record<string, unknown> }) {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize": return reply({ protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "food-log", version: "2.0.0" }, instructions: MCP_INSTRUCTIONS });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !!t.readOnly } })) });
    case "tools/call": {
      const name = String(msg.params?.name ?? ""), tool = TOOLS[name];
      if (!tool) return { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Unknown tool ${name}` } };
      try { const out = await tool.run(x, (msg.params?.arguments ?? {}) as Record<string, unknown>); return reply({ content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: Array.isArray(out) ? { items: out } : out }); }
      catch (e) { return reply({ content: [{ type: "text", text: "Error: " + (e as Error).message }], isError: true }); }
    }
    default:
      if (msg.method?.startsWith("notifications/")) return null;
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

// ---------- account endpoints (signed-in app only) ----------
async function accountRoute(x: Ctx, path: string, req: Request) {
  if (x.via !== "account") return json({ error: "Sign in to the app to manage this." }, 403);
  const body = (req.method === "POST" ? await req.json().catch(() => ({})) : {}) as Record<string, unknown>;
  if (path === "/api/me") {
    const [tokens, providers] = await Promise.all([
      sb.from("api_tokens").select("id,name,prefix,created_at,last_used_at").eq("user_id", x.uid).order("id").then(must),
      sb.from("ai_providers").select("id,provider,model,key_hint,position,enabled,last_error,last_ok_at").eq("user_id", x.uid).order("position").then(must),
    ]);
    const use = DEFAULT_GEMINI_KEY ? await sharedUse(x) : null;
    return json({ profile: x.profile, tokens, providers, server_default_ai: !!DEFAULT_GEMINI_KEY, shared_ai: use ? { used: use.used, daily: SHARED_AI_DAILY, models: DEFAULT_GEMINI_MODELS } : null });
  }
  if (path === "/api/tokens" && req.method === "POST") {
    const token = "fl_" + hex(crypto.getRandomValues(new Uint8Array(20)).buffer);
    must(await sb.from("api_tokens").insert({ user_id: x.uid, name: String(body.name ?? "Connector").slice(0, 60), token_hash: await sha256(token), prefix: token.slice(0, 9) }));
    return json({ token, note: "Shown once. Copy it now." });
  }
  if (path === "/api/tokens/delete" && req.method === "POST") { must(await sb.from("api_tokens").delete().eq("user_id", x.uid).eq("id", num(body.id))); return json({ ok: true }); }
  if (path === "/api/providers" && req.method === "POST") {
    if (!body.id) {
      if (!body.provider || !body.model || !body.key) return json({ error: "Provider, model and key are required." }, 400);
      const count = (must(await sb.from("ai_providers").select("id").eq("user_id", x.uid)) ?? []).length;
      must(await sb.from("ai_providers").insert({ user_id: x.uid, provider: String(body.provider), model: String(body.model), key_enc: await seal(String(body.key)), key_hint: "…" + String(body.key).slice(-4), position: count, enabled: true }));
    } else {
      const patch: Record<string, unknown> = {};
      if (body.model) patch.model = String(body.model);
      if (body.enabled !== undefined) patch.enabled = !!body.enabled;
      if (body.position !== undefined) patch.position = num(body.position);
      if (body.key) { patch.key_enc = await seal(String(body.key)); patch.key_hint = "…" + String(body.key).slice(-4); }
      must(await sb.from("ai_providers").update(patch).eq("user_id", x.uid).eq("id", num(body.id)));
    }
    return json({ ok: true });
  }
  if (path === "/api/openrouter" && req.method === "POST") {
    // OpenRouter OAuth (PKCE): swap the one-time code for the user's key, server-side, and put it first in their AI list.
    if (!body.code || !body.code_verifier) return json({ error: "Missing code." }, 400);
    const r = await fetch("https://openrouter.ai/api/v1/auth/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: String(body.code), code_verifier: String(body.code_verifier), code_challenge_method: "S256" }) });
    if (!r.ok) { const t = (await r.text()).slice(0, 200); return json({ error: r.status === 403 ? "OpenRouter said the sign-in code expired or didn't match. Please try again." : `OpenRouter error ${r.status}: ${t}` }, 400); }
    const key = String((await r.json())?.key ?? ""); if (!key) return json({ error: "OpenRouter didn't return a key." }, 400);
    const model = "google/gemini-3.8-flash";
    const list = (must(await sb.from("ai_providers").select("id,position").eq("user_id", x.uid).order("position")) ?? []) as { id: number; position: number }[];
    for (const [i, p] of list.entries()) await sb.from("ai_providers").update({ position: i + 1 }).eq("id", p.id);
    must(await sb.from("ai_providers").insert({ user_id: x.uid, provider: "openrouter", model, key_enc: await seal(key), key_hint: "…" + key.slice(-4), position: 0, enabled: true }));
    const mine = (must(await sb.from("ai_providers").select("id,provider,position").eq("user_id", x.uid).order("position")) ?? []) as { id: number; provider: string; position: number }[];
    return json({ ok: true, id: mine.find((p) => p.provider === "openrouter" && p.position === 0)?.id ?? null, model });
  }
  if (path === "/api/providers/delete" && req.method === "POST") { must(await sb.from("ai_providers").delete().eq("user_id", x.uid).eq("id", num(body.id))); return json({ ok: true }); }
  if (path === "/api/providers/test" && req.method === "POST") {
    const p = (await sb.from("ai_providers").select("*").eq("user_id", x.uid).eq("id", num(body.id)).maybeSingle()).data as Provider | null;
    if (!p) return json({ error: "Not found" }, 404);
    try { await callOne(p.provider, p.model, await unseal(p.key_enc), 'Reply with JSON only: {"ok":true}'); await sb.from("ai_providers").update({ last_ok_at: new Date().toISOString(), last_error: null }).eq("id", p.id); return json({ ok: true }); }
    catch (e) { const m = String((e as Error).message).slice(0, 200); await sb.from("ai_providers").update({ last_error: m }).eq("id", p.id); return json({ ok: false, error: m }); }
  }
  return json({ error: "not found" }, 404);
}

// ---------- router ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*?\/food-log/, "") || "/";
  if (path === "/api/health") return json({ ok: true });
  const x = await authenticate(req, url).catch(() => null);
  if (!x) return json({ error: "unauthorized" }, 401);
  try {
    if (path === "/mcp" || path === "/mcp/") {
      if (req.method === "GET") return new Response("Use POST for MCP.", { status: 405, headers: CORS });
      const body = await req.json();
      if (Array.isArray(body)) { const out = (await Promise.all(body.map((m) => handleRpc(x, m)))).filter(Boolean); return out.length ? json(out) : new Response(null, { status: 202, headers: CORS }); }
      const out = await handleRpc(x, body); return out ? json(out) : new Response(null, { status: 202, headers: CORS });
    }
    if (path === "/api/refresh-days" && req.method === "POST") {
      // Steps that arrive after the weigh-in closed a day (no nightly sync): recompute that day's maintenance comparison.
      const body = (await req.json().catch(() => ({}))) as { dates?: unknown };
      const today = dayIn(x.tz), since = new Date(Date.parse(today) - 7 * 86400000).toISOString().slice(0, 10);
      const want = [...new Set((Array.isArray(body.dates) ? body.dates : []).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= since && d < today))].slice(0, 8);
      const days = (want.length ? must(await sb.from("days").select("*").eq("user_id", x.uid).eq("closed", true).in("date", want)) : []) as Day[];
      const updated: { date: string; est_out: number }[] = [];
      for (const d of days) {
        const v = (await energyModel(x, d.date)).estimate_for_date.kcal;
        if (v !== Number(d.est_out)) { d.est_out = v; await saveDay(d); updated.push({ date: d.date, est_out: v }); }
      }
      return json({ ok: true, updated });
    }
    if (path.startsWith("/api/tool/")) {
      const tool = TOOLS[path.slice(10)]; if (!tool) return json({ error: "unknown tool" }, 404);
      const args = req.method === "POST" ? await req.json().catch(() => ({})) : Object.fromEntries(url.searchParams);
      delete (args as Record<string, unknown>).key;
      return json(await tool.run(x, args as Record<string, unknown>));
    }
    if (path === "/api/parse" && req.method === "POST") {
      const { text } = await req.json();
      try {
        const r = await parseText(x, String(text ?? ""));
        return json({ ...r.result, _ai: r.used, _tried: r.tried });
      }
      catch (e) { return json({ error: (e as Error).message, tried: (e as { tried?: unknown }).tried ?? [] }, 502); }
    }
    if (path === "/api/label" && req.method === "POST") {
      const { image, mime, note } = await req.json();
      try { const r = await aiChain(x, await labelPrompt(x, String(note ?? "")), { data: String(image), mime: String(mime ?? "image/jpeg") }); return json({ ...r.result, _ai: r.used, _tried: r.tried }); }
      catch (e) { return json({ error: (e as Error).message, tried: (e as { tried?: unknown }).tried ?? [] }, 502); }
    }
    if (path.startsWith("/api/")) return await accountRoute(x, path, req);
    return json({ error: "not found", path }, 404);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
