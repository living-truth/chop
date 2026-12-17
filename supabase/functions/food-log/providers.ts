// Calls to each AI provider. Every reply must be one JSON object.
export function looseJson(text: string) {
  const t = text.replace(/```(?:json)?/g, "").trim();
  try { return JSON.parse(t); } catch { const a = t.indexOf("{"), b = t.lastIndexOf("}"); if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1)); throw new Error("No JSON in reply"); }
}
export async function callOne(provider: string, model: string, key: string, prompt: string, image?: { data: string; mime: string }) {
  const signal = AbortSignal.timeout(45000);
  if (provider === "gemini") {
    const parts: unknown[] = [{ text: prompt }]; if (image) parts.push({ inline_data: { mime_type: image.mime, data: image.data } });
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: "POST", signal, headers: { "content-type": "application/json", "x-goog-api-key": key }, body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: 0.1 } }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const j = await r.json(); return looseJson(j?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "");
  }
  if (provider === "openai" || provider === "openrouter") {
    const url = provider === "openai" ? "https://api.openai.com/v1/chat/completions" : "https://openrouter.ai/api/v1/chat/completions";
    const content: unknown[] = [{ type: "text", text: prompt }]; if (image) content.push({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.data}` } });
    const body: Record<string, unknown> = { model, messages: [{ role: "user", content }] };
    if (provider === "openai") body.response_format = { type: "json_object" };
    const r = await fetch(url, { method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const j = await r.json(); return looseJson(j?.choices?.[0]?.message?.content ?? "");
  }
  if (provider === "anthropic") {
    const content: unknown[] = []; if (image) content.push({ type: "image", source: { type: "base64", media_type: image.mime, data: image.data } });
    content.push({ type: "text", text: prompt + "\n\nReply with the JSON object only." });
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal, headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model, max_tokens: 2048, messages: [{ role: "user", content }] }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const j = await r.json(); return looseJson((j?.content ?? []).map((c: { text?: string }) => c.text ?? "").join(""));
  }
  throw new Error("Unknown provider");
}
