// submit: the front door for the live demo form.
// Checks the daily/monthly demo limits and duplicates, then hands the lead to the Make scenario.
// Secrets used: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (built in), MAKE_WEBHOOK_URL,
// optional DAILY_LIMIT (default 3) and MONTHLY_LIMIT (default 45).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

// Counts every run sent to Make (saved or not), so a failed run still uses up the daily limit.
async function countSince(iso: string): Promise<number> {
  const r = await db(`form_attempts?select=id&created_at=gte.${encodeURIComponent(iso)}`, {
    method: "HEAD",
    headers: { Prefer: "count=exact" },
  });
  const range = r.headers.get("content-range") ?? "*/0";
  return Number(range.split("/")[1] ?? 0) || 0;
}

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON" }, 400); }

  // Honeypot field: real people never fill it.
  if (body.website) return json({ ok: true, message: "Thanks!" });

  const name = String(body.name ?? "").trim().slice(0, 80);
  const email = String(body.email ?? "").trim().toLowerCase().slice(0, 120);
  if (!name || !EMAIL_RE.test(email)) return json({ error: "Please enter your name and a valid email." }, 400);

  // Same email again: show the saved result, spend no credits.
  const prev = await db(`leads?select=*&email=eq.${encodeURIComponent(email)}&order=created_at.desc&limit=1`);
  const prevRows = prev.ok ? await prev.json() : [];
  if (prevRows.length) return json({ ok: true, cached: true, lead: prevRows[0] });

  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const dailyLimit = Number(Deno.env.get("DAILY_LIMIT") ?? 3);
  const monthlyLimit = Number(Deno.env.get("MONTHLY_LIMIT") ?? 45);
  const [today, month] = await Promise.all([countSince(dayStart), countSince(monthStart)]);
  if (today >= dailyLimit || month >= monthlyLimit) {
    return json({
      ok: false,
      limited: true,
      error: "The live demo has used today's free credits. Try again tomorrow, or ask the chat about the leads already in the system.",
    }, 429);
  }

  const hook = Deno.env.get("MAKE_WEBHOOK_URL");
  if (!hook) return json({ error: "Demo is not switched on yet." }, 503);

  // Record the attempt before any credit is spent. If it can't be recorded, stop (fail safe).
  const logged = await db("form_attempts", { method: "POST", body: JSON.stringify({ email_domain: email.split("@")[1] }) });
  if (!logged.ok) return json({ ok: false, error: "The demo is busy. Please try again in a minute." }, 503);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const r = await fetch(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email }),
      signal: ctrl.signal,
    });
    const text = await r.text();
    let data: unknown;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (!r.ok) return json({ ok: false, error: "The router hit an error. Please try again later.", detail: data }, 502);
    // Make saved the full row in Supabase; read it back so the page gets every field.
    const saved = await db(`leads?select=*&email=eq.${encodeURIComponent(email)}&order=created_at.desc&limit=1`);
    const rows = saved.ok ? await saved.json() : [];
    // No saved row means a step in Make failed before the save: say so instead of showing an empty result.
    if (!rows[0]) return json({ ok: false, error: "The router hit an error. Please try again later." }, 502);
    return json({ ok: true, cached: false, lead: rows[0] });
  } catch (_e) {
    return json({ ok: false, error: "The router took too long. Refresh in a minute to see the result." }, 504);
  } finally {
    clearTimeout(timer);
  }
});
