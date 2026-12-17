// Chop Health: the one endpoint the iPhone shortcuts (and the Android helper) call.
//   POST /functions/v1/chop-health?key=fl_...   body: {"days":[{"date":"2026-12-15","steps":"8420"}, ...]}
//   Optional, from Chop Health Extras: weights, energy/protein/carbs/fat (daily totals), flow, workouts.
// 1) saves daily step totals from Apple Health;
// 2) returns what Apple Health is still missing from Chop (each day's morning weight, and each finished day's
//    calories and macros); 3) on ?ack=1, marks what the shortcut confirms it wrote, so nothing is written twice or lost.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-api-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const r1 = (n: number) => Math.round(n * 10) / 10;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function isoDay(v: unknown): string | null {
  const s = String(v ?? "").trim(); if (!s) return null;
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/); if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/); if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}

// "77.1 kg", "77,1", "2,100 kcal" and "2100" all read correctly.
const numv = (v: unknown) => {
  let s = String(v ?? "").replace(/[^0-9.,\-]/g, "");
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, ""); else if (/^-?\d+,\d+$/.test(s)) s = s.replace(",", "."); else s = s.replace(/,/g, "");
  const n = parseFloat(s); return Number.isFinite(n) ? n : null;
};
type Pt = { date?: unknown; value?: unknown; kg?: unknown };
// Per-day values from a list of {date, value}: grouped samples sum; for weight the first reading of the day wins.
function perDay(arr: unknown, first = false) {
  const m = new Map<string, number>();
  for (const r of (Array.isArray(arr) ? arr : []) as Pt[]) {
    const d = isoDay(r.date), v = numv(r.value ?? r.kg); if (!d || v == null) continue;
    if (first) { if (!m.has(d)) m.set(d, v); } else m.set(d, (m.get(d) ?? 0) + v);
  }
  return m;
}
const ACT: Record<string, string> = { run: "running", walk: "walking", cycl: "cycling", bik: "cycling", swim: "swimming", strength: "strength", weight: "strength", functional: "strength", hiit: "hiit", interval: "hiit", soccer: "football", football: "football", basketball: "basketball", yoga: "yoga", danc: "dance" };
const actType = (t: string) => { const l = t.toLowerCase(); for (const k in ACT) if (l.includes(k)) return ACT[k]; return "other"; };
const MET: Record<string, number> = { running: 9.8, walking: 3.8, cycling: 7.5, swimming: 7, strength: 5, hiit: 8, football: 7, basketball: 6.5, yoga: 2.5, dance: 5, other: 5 };
async function saveExtras(uid: string, b: Record<string, unknown>, now: string) {
  const W = perDay(b.weights, true), K = perDay(b.energy), P = perDay(b.protein), C = perDay(b.carbs), F = perDay(b.fat);
  const flow = new Map<string, string>();
  for (const r of (Array.isArray(b.flow) ? b.flow : []) as Pt[]) { const d = isoDay(r.date); if (d) flow.set(d, String(r.value ?? "unspecified").toLowerCase().replace(/[^a-z ]/g, "").trim() || "unspecified"); }
  const dates = [...new Set([...W.keys(), ...K.keys(), ...flow.keys()])];
  const out = { any: false, weights: 0, intake_days: 0, cycle_days: 0, workouts: 0 };
  if (dates.length) {
    out.any = true;
    const { data: ds } = await sb.from("days").select("date,weight_start,k,p,c,f,health_weight_at,health_food_at").eq("user_id", uid).in("date", dates);
    const chop = new Map(((ds ?? []) as { date: string; weight_start: number | null; k: number; p: number; c: number; f: number; health_weight_at: string | null; health_food_at: string | null }[]).map((d) => [String(d.date).slice(0, 10), d]));
    // weight: skip readings that are Chop's own weigh-in written back to Health
    const wRows = [...W].filter(([d, kg]) => { const c = chop.get(d); return kg >= 25 && kg <= 300 && !(c && c.weight_start != null && c.health_weight_at && Math.abs(Number(c.weight_start) - kg) < 0.05); })
      .map(([date, kg]) => ({ user_id: uid, date, weight_kg: Math.round(kg * 100) / 100, updated_at: now }));
    if (wRows.length && !(await sb.from("health_days").upsert(wRows, { onConflict: "user_id,date" })).error) out.weights = wRows.length;
    // food: Health's daily total minus what Chop itself wrote that day = what other apps logged
    const iRows = [...K].map(([date, k]) => {
      const c = chop.get(date), own = c && c.health_food_at ? c : null;
      const other = (tot: number | undefined, mine: number | undefined) => Math.max(0, r1((tot ?? 0) - Number(mine ?? 0)));
      const ok = other(k, own?.k);
      return ok < 30 ? { user_id: uid, date, in_k: null, in_p: null, in_c: null, in_f: null, updated_at: now }
        : { user_id: uid, date, in_k: ok, in_p: other(P.get(date), own?.p), in_c: other(C.get(date), own?.c), in_f: other(F.get(date), own?.f), updated_at: now };
    });
    if (iRows.length && !(await sb.from("health_days").upsert(iRows, { onConflict: "user_id,date" })).error) out.intake_days = iRows.filter((r) => r.in_k != null).length;
    const fRows = [...flow].map(([date, f]) => ({ user_id: uid, date, cycle_flow: f, updated_at: now }));
    if (fRows.length && !(await sb.from("health_days").upsert(fRows, { onConflict: "user_id,date" })).error) out.cycle_days = fRows.length;
  }
  // workouts from a watch or other apps; a workout already logged by hand (same day and kind) is not added again
  const ws = (Array.isArray(b.workouts) ? b.workouts : []) as { start?: unknown; type?: unknown; minutes?: unknown }[];
  if (ws.length) {
    out.any = true;
    const { data: mine } = await sb.from("activities").select("date,type,source").eq("user_id", uid).gte("date", new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10));
    const manual = new Set(((mine ?? []) as { date: string; type: string; source: string }[]).filter((a) => a.source === "manual").map((a) => `${String(a.date).slice(0, 10)}|${a.type}`));
    for (const w of ws) {
      const date = isoDay(w.start), mins = numv(w.minutes); if (!date || !mins || mins < 5) continue;
      const type = actType(String(w.type ?? "other")); if (manual.has(`${date}|${type}`)) continue;
      const r = await sb.from("activities").upsert({ user_id: uid, date, type, minutes: Math.round(mins), intensity: "moderate", met: MET[type], source: "apple-health", ext_id: `ah-${String(w.start)}-${type}` }, { onConflict: "user_id,ext_id" });
      if (!r.error) out.workouts++;
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (new URL(req.url).pathname.endsWith("/health")) return json({ ok: true });
  const url = new URL(req.url);
  const raw = url.searchParams.get("key") ?? req.headers.get("x-api-key") ?? "";
  const key = raw.match(/fl_[0-9a-f]{40}/i)?.[0];
  if (!key) return json({ error: "unauthorized" }, 401);
  const { data: tok } = await sb.from("api_tokens").select("id,user_id").eq("token_hash", await sha256(key)).maybeSingle();
  if (!tok) return json({ error: "unauthorized" }, 401);
  const uid = (tok as { user_id: string }).user_id;
  await sb.from("api_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", (tok as { id: number }).id);

  const body = (await req.json().catch(() => ({}))) as { days?: { date?: unknown; steps?: unknown }[]; health?: { date?: string; weight_kg?: number; kcal?: number }[] };
  const now = new Date().toISOString();

  // 0) confirmation: after writing to Apple Health the shortcut calls ?ack=1&dates=2026-12-15,2026-12-16.
  //    Only then are those days marked as sent, so a failed or half-finished run never loses anything.
  if (url.searchParams.get("ack")) {
    const dates = [...new Set(String(url.searchParams.get("dates") ?? "").split(/[,;\s]+/).map(isoDay).filter(Boolean))] as string[];
    if (!dates.length) return json({ ok: true, confirmed: [] });
    const { data: ds } = await sb.from("days").select("date,weight_start,closed,k").eq("user_id", uid).in("date", dates);
    const rowsD = (ds ?? []) as { date: string; weight_start: number | null; closed: boolean; k: number }[];
    const wD = rowsD.filter((d) => d.weight_start != null).map((d) => String(d.date).slice(0, 10));
    const fD = rowsD.filter((d) => d.closed && Number(d.k) > 0).map((d) => String(d.date).slice(0, 10));
    if (wD.length) await sb.from("days").update({ health_weight_at: now }).eq("user_id", uid).in("date", wD).is("health_weight_at", null);
    if (fD.length) await sb.from("days").update({ health_food_at: now }).eq("user_id", uid).in("date", fD).is("health_food_at", null);
    return json({ ok: true, confirmed: { weight: wD, food: fD } });
  }

  // 1) steps
  const rows = (Array.isArray(body.days) ? body.days : [])
    .map((d) => ({ date: isoDay(d.date), steps: parseFloat(String(d.steps ?? "").replace(/[^0-9.]/g, "")) }))
    .filter((r) => r.date && Number.isFinite(r.steps))
    .map((r) => ({ user_id: uid, date: r.date, steps: Math.round(r.steps), source: "apple-health", updated_at: now }));
  // Which recent days' step counts actually change (to refresh closed days below).
  const since = new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10);
  const recent = rows.filter((r) => String(r.date) >= since) as { date: string; steps: number }[];
  const { data: before } = recent.length ? await sb.from("health_days").select("date,steps").eq("user_id", uid).in("date", recent.map((r) => r.date)) : { data: [] };
  const old = new Map(((before ?? []) as { date: string; steps: number | null }[]).map((b) => [String(b.date).slice(0, 10), b.steps]));
  const changed = recent.filter((r) => old.get(r.date) !== r.steps).map((r) => r.date);
  let days_synced = 0;
  if (rows.length) { const r = await sb.from("health_days").upsert(rows, { onConflict: "user_id,date" }); if (!r.error) days_synced = rows.length; }
  // A day closed by the weigh-in before its evening steps arrived gets its maintenance comparison redone.
  if (changed.length) {
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/food-log/api/refresh-days`, { method: "POST", signal: AbortSignal.timeout(8000), headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify({ dates: changed }) }).catch(() => null);
  }

  // 1b) everything else Apple Health holds, all optional: weight (scales, other apps), food other apps saved,
  //     workouts and menstrual flow. Chop's own writes are recognised and left out, so nothing counts twice.
  const extras = await saveExtras(uid, body as Record<string, unknown>, now);
  // Any extras key, even an empty list, means this phone runs the newer shortcut (used for the app's "Update" prompt).
  const isExtras = ["weights", "energy", "protein", "carbs", "fat", "flow", "workouts"].some((k) => k in (body as Record<string, unknown>));
  const ver = Number(url.searchParams.get("v")) || null;
  if (isExtras || ver) await sb.from("profiles").update({ ...(isExtras ? { health_extras_at: now } : {}), ...(ver ? { health_shortcut_v: ver } : {}) }).eq("user_id", uid);

  // 2) what Apple Health is still missing
  const { data: pend } = await sb.from("days").select("date,weight_start,closed,k,p,c,f,health_weight_at,health_food_at")
    .eq("user_id", uid).or("health_weight_at.is.null,health_food_at.is.null").order("date").limit(60);
  const health: Record<string, unknown>[] = [], wDates: string[] = [], fDates: string[] = [];
  for (const d of (pend ?? []) as { date: string; weight_start: number | null; closed: boolean; k: number; p: number; c: number; f: number; health_weight_at: string | null; health_food_at: string | null }[]) {
    const date = String(d.date).slice(0, 10), item: Record<string, unknown> = { date };
    if (d.weight_start != null && !d.health_weight_at) { item.weight_kg = Number(d.weight_start); item.weight_date = `${date} 07:00`; wDates.push(date); }
    if (d.closed && Number(d.k) > 0 && !d.health_food_at) { Object.assign(item, { kcal: r1(+d.k), protein: r1(+d.p), carbs: r1(+d.c), fat: r1(+d.f), food_date: `${date} 12:00` }); fDates.push(date); }
    if (item.weight_kg != null || item.kcal != null) health.push(item);
  }
  // Not marked here: the shortcut confirms with ?ack=1 after writing, so a failed run never loses anything.
  // 3) Which Apple Health types the shortcut should read this time. A Find step that finds nothing stops the
  //    shortcut, so a type is only offered once Chop knows Health has some (Chop's own writes count), and the
  //    cycle is read only if the person turned it on. Each is a list: [1] = read, [] = skip.
  const since90 = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const [pr, wd, fd, hx] = await Promise.all([
    sb.from("profiles").select("health_read").eq("user_id", uid).maybeSingle(),
    sb.from("days").select("date").eq("user_id", uid).gte("date", since90).not("health_weight_at", "is", null).limit(1),
    sb.from("days").select("date").eq("user_id", uid).gte("date", since90).not("health_food_at", "is", null).limit(1),
    sb.from("health_days").select("weight_kg,in_k").eq("user_id", uid).gte("date", since90).or("weight_kg.not.is.null,in_k.not.is.null").limit(20),
  ]);
  const pref = ((pr.data as { health_read?: Record<string, boolean> } | null)?.health_read) ?? {};
  const hxr = (hx.data ?? []) as { weight_kg: number | null; in_k: number | null }[];
  const read = {
    weight: pref.weight !== false && ((wd.data ?? []).length > 0 || hxr.some((r) => r.weight_kg != null)) ? [1] : [],
    food: pref.food !== false && ((fd.data ?? []).length > 0 || hxr.some((r) => r.in_k != null)) ? [1] : [],
    cycle: pref.cycle === true ? [1] : [],
  };
  return json({ ok: true, days_synced, ...(extras.any ? { extras } : {}), health, read });
});
