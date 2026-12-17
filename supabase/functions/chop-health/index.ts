// Chop Health: the one endpoint the iPhone shortcut calls.
//   POST /functions/v1/chop-health?key=fl_...   body: {"days":[{"date":"2026-12-15","steps":"8420"}, ...]}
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
  return json({ ok: true, days_synced, health });
});
