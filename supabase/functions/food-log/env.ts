// Server settings (environment), the database client and the encryption used for stored AI keys.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

export const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
export const PROVIDER_SECRET = Deno.env.get("PROVIDER_SECRET") ?? "";
export const DEFAULT_GEMINI_KEY = Deno.env.get("DEFAULT_GEMINI_KEY") ?? ""; // optional shared fallback, paid by the app owner
// Shared free AI: Google Gemini free tier. Models are tried in order (the next one when the first hits its quota).
// Gemini 2.5 is closed to new projects, so the defaults are the current free-tier Flash models.
export const DEFAULT_GEMINI_MODELS = (Deno.env.get("DEFAULT_GEMINI_MODELS") ?? Deno.env.get("DEFAULT_GEMINI_MODEL") ?? "gemini-3.8-flash,gemini-3.5-flash-lite").split(",").map((m) => m.trim()).filter(Boolean);
export const SHARED_AI_DAILY = Number(Deno.env.get("SHARED_AI_DAILY") ?? 40); // messages per person per day on the shared key

export const enc = new TextEncoder();
export const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function aesKey() {
  if (!PROVIDER_SECRET) throw new Error("PROVIDER_SECRET is not set on the server.");
  return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode(PROVIDER_SECRET)), "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function seal(plain: string) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), enc.encode(plain))); const out = new Uint8Array(iv.length + ct.length); out.set(iv); out.set(ct, iv.length); return b64(out); }
export async function unseal(s: string) { const u = unb64(s); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: u.slice(0, 12) }, await aesKey(), u.slice(12))); }
