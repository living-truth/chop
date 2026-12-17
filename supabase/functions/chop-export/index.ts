// chop-export: everything a signed-in person has logged, for the Excel and PDF export in the app.
// Auth: the app's Supabase session (Bearer JWT). Only the caller's own rows are returned.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, authorization, apikey", "Access-Control-Allow-Methods": "GET, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "Sign in to export." }, 401);
  const { data: who, error } = await sb.auth.getUser(jwt);
  if (error || !who?.user) return json({ error: "Your session expired. Sign in again." }, 401);
  const uid = who.user.id;
  const [days, steps, activities] = await Promise.all([
    sb.from("days").select("date,weight_start,closed,entries,k,p,c,f,tk,tp,tc,tf,est_out").eq("user_id", uid).order("date"),
    sb.from("health_days").select("date,steps,weight_kg,in_k,in_p,in_c,in_f,cycle_flow").eq("user_id", uid).order("date"),
    sb.from("activities").select("date,type,minutes,intensity,source").eq("user_id", uid).order("date"),
  ]);
  const bad = days.error || steps.error || activities.error;
  if (bad) return json({ error: bad.message }, 500);
  return json({ days: days.data, steps: steps.data, activities: activities.data, exported_at: new Date().toISOString() });
});
