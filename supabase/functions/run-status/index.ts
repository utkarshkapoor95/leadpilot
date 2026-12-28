// run-status: the page asks this every two seconds while a run is going, and shows each tool lighting up.
// GET ?id=<run id> returns the run and its leads. GET ?stats=1 returns totals for the page header.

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

const UUID = /^[0-9a-f-]{36}$/i;
const LEAD_COLS = "position,source,name,title,company,email,email_status,phone,website,address,rating,linkedin_url,score,reason,draft_email,salesforce_id";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);

  if (u.searchParams.get("stats")) {
    const runs = await (await db("runs?select=id,created_at,customer,location,mode,found,status&status=eq.done&order=created_at.desc&limit=6")).json();
    const totals = await db("runs?select=id&status=eq.done", { method: "HEAD", headers: { Prefer: "count=exact" } });
    const leads = await db("found_leads?select=id", { method: "HEAD", headers: { Prefer: "count=exact" } });
    const n = (r: Response) => Number((r.headers.get("content-range") ?? "*/0").split("/")[1] ?? 0) || 0;
    return json({ ok: true, runs_done: n(totals), leads_found: n(leads), recent: runs });
  }

  const id = u.searchParams.get("id") ?? "";
  if (!UUID.test(id)) return json({ error: "Missing run id" }, 400);
  const rows = await (await db(`runs?id=eq.${id}&select=*`)).json();
  let run = rows[0];
  if (!run) return json({ error: "Run not found" }, 404);

  // A run that has been quiet for 6 minutes is marked as failed, so the page never waits forever.
  const age = Date.now() - new Date(run.created_at).getTime();
  if (run.status === "running" && age > 6 * 60 * 1000) {
    const msg = run.step === "finding" || run.step === "make" ? "No results came back for this search. Try a wider customer type or a bigger city." : "The run stopped before finishing.";
    await db(`runs?id=eq.${id}&status=eq.running`, { method: "PATCH", body: JSON.stringify({ status: "failed", step: "failed", message: msg, finished_at: new Date().toISOString() }) });
    run = { ...run, status: "failed", step: "failed", message: msg };
  }
  const leads = await (await db(`found_leads?run_id=eq.${id}&email=not.is.null&email=neq.&select=${LEAD_COLS}&order=score.desc.nullslast,position.asc`)).json();
  return json({ ok: true, run, leads });
});
