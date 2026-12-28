// progress: Make calls this after each stage, so the page can show which tool is working right now.
// No secrets. A run can only move forward while it is still running.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function serviceKey(): string {
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (k) return k;
  const s = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (s) {
    try {
      const o = JSON.parse(s);
      return o.default ?? Object.values(o)[0] ?? "";
    } catch { /* not JSON */ }
  }
  return "";
}

function db(path: string, init: RequestInit = {}) {
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = serviceKey();
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json", ...(init.headers as Record<string, string> ?? {}) };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  return fetch(`${url}/rest/v1/${path}`, { ...init, headers });
}

// Counts how many times a feature was used today (UTC), so the free plans are not used up by one visitor.
async function usedToday(kind: string): Promise<number> {
  const now = new Date();
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const r = await db(`usage_log?select=id&kind=eq.${kind}&created_at=gte.${encodeURIComponent(day)}`, {
    method: "HEAD",
    headers: { Prefer: "count=exact" },
  });
  return Number((r.headers.get("content-range") ?? "*/0").split("/")[1] ?? 0) || 0;
}

async function logUse(kind: string) {
  await db("usage_log", { method: "POST", body: JSON.stringify({ kind }) });
}

// One Groq call that must answer with a JSON object.
async function groqJSON(system: string, user: string, maxTokens = 1500): Promise<Record<string, unknown>> {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) throw new Error("AI is not switched on yet.");
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("GROQ_MODEL") ?? "openai/gpt-oss-20b",
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      max_completion_tokens: maxTokens,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  });
  if (r.status === 429) throw new Error("The free AI limit is busy. Try again in a minute.");
  if (!r.ok) throw new Error("The AI service had an error. Try again.");
  const data = await r.json();
  const text = data?.choices?.[0]?.message?.content ?? "{}";
  try { return JSON.parse(text); } catch { throw new Error("The AI answer could not be read. Try again."); }
}

const clean = (v: unknown, max = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

const STEPS = ["finding", "checking", "scoring", "saving", "done", "failed"];
const UUID = /^[0-9a-f-]{36}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON" }, 400); }
  const id = String(body.run_id ?? "");
  const step = String(body.step ?? "");
  if (!UUID.test(id) || !STEPS.includes(step)) return json({ error: "Bad run or step" }, 400);

  const patch: Record<string, unknown> = { step, message: clean(body.message, 200) || null };
  const found = Number(body.found);
  if (Number.isFinite(found) && found >= 0) patch.found = Math.min(found, 50);
  if (step === "done" || step === "failed") {
    patch.status = step;
    patch.finished_at = new Date().toISOString();
  }
  const r = await db(`runs?id=eq.${id}&status=eq.running`, { method: "PATCH", body: JSON.stringify(patch) });
  return json({ ok: r.ok });
});
