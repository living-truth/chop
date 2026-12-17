// Matching helpers for the AI parse: wrong-variety checks and meals logged before but never saved.
type F = { id: string; name: string; aliases: string[] };
type E = { name?: string; foodId?: string | null; grams?: number | null; qty?: number | null; k?: number; p?: number; c?: number; f?: number };
const SKIP = new Set("a an and of the with my some raw cooked boiled fried grilled baked roasted fresh plain g gm gms gram grams kg ml l piece pieces slice slices cup cups tbsp tsp spoon spoons pack packs bowl plate serving servings small medium large big half whole x in on for about around".split(" "));
const words = (s: string) => s.toLowerCase().replace(/[^a-z\s-]+/g, " ").split(/[\s-]+/).filter((w) => w.length > 1 && !SKIP.has(w));
// Words the user said that the matched food's name doesn't cover ("white" in "white chocolate sauce" vs "Chocolate sauce").
export function extraWords(said: string, f: F) {
  const known = [f.name, f.id, ...f.aliases].join(" ").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return words(said).filter((w) => { const st = w.replace(/(es|s)$/, ""); return !known.includes(w) && !(st.length > 2 && known.includes(st)); });
}
export function oddMatches(foods: F[], res: { items?: { said?: string; foodId?: string | null }[] }) {
  const byId = new Map(foods.map((f) => [f.id, f])); const out: string[] = [];
  for (const i of res?.items ?? []) {
    const f = i?.foodId && i?.said ? byId.get(String(i.foodId)) : undefined; if (!f) continue;
    const miss = extraWords(String(i.said), f);
    if (miss.length) out.push(`"${i.said}" matched to "${f.name}" (extra: ${miss.join(", ")})`);
  }
  return out;
}
// Entries from past days whose food isn't in the library (custom entries, or new foods that were never saved).
// Newest first, one per name. Per 100 g when the weight was logged, else the totals as logged.
export function pastMeals(days: { date: string; entries: E[] }[], foods: F[], query = "", limit = 60) {
  const lib = new Set(foods.map((f) => f.id)); const seen = new Set<string>(); const q = words(query);
  const out: { name: string; date: string; grams: number | null; qty: number | null; k: number; p: number; c: number; f: number; per100: { k: number; p: number; c: number; f: number } | null }[] = [];
  for (const d of [...days].sort((a, b) => b.date.localeCompare(a.date))) for (const e of d.entries ?? []) {
    if (!e?.name || (e.foodId && lib.has(e.foodId)) || !(Number(e.k) > 0)) continue;
    const head = e.name.split("(")[0], base = head.toLowerCase().split(/[,:+~]|\d/)[0].replace(/\bx\s*$/, "").trim();
    const key = head.toLowerCase().replace(/\b\d+(\.\d+)?\s*(g|kg|ml)\b|\bx\s*\d+\b/g, "").replace(/\s+/g, " ").trim();
    if (!base || seen.has(key)) continue;
    if (foods.some((f) => !extraWords(base, f).length)) continue; // the library already has this food: the library wins
    if (q.length && !q.some((w) => key.includes(w.replace(/(es|s)$/, "")))) continue;
    // weight: the logged grams, else a single "123g" in the name (not for counts, "each" or combined items)
    const gs = [...head.matchAll(/(\d+(?:\.\d+)?)\s*g\b/gi)], plain = gs.length === 1 && !/\bx\s*\d|each|\+|=/i.test(head) && /\dg\b/i.test(head.split(",")[0].replace(/\s+g\b/gi, "g"));
    seen.add(key); const g = Number(e.grams) > 0 ? Number(e.grams) : plain ? Number(gs[0][1]) : null; const r = (v?: number) => Math.round((Number(v) || 0) * 10) / 10;
    out.push({ name: e.name, date: d.date, grams: g, qty: e.qty ?? null, k: r(e.k), p: r(e.p), c: r(e.c), f: r(e.f), per100: g ? { k: r(e.k! * 100 / g), p: r(e.p! * 100 / g), c: r(e.c! * 100 / g), f: r(e.f! * 100 / g) } : null });
    if (out.length >= limit) return out;
  }
  return out;
}
