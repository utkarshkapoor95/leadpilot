// analyze: step 1 of LeadPilot. Reads the visitor's website (or their own description) and asks Groq
// what the business sells and which kinds of customers it should go after.
// Secrets used: GROQ_API_KEY, optional ANALYZE_DAILY_LIMIT (default 60).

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

// Fetches a web page and keeps only its readable text (no scripts, styles or tags).
async function readWebsite(raw: string): Promise<{ url: string; text: string }> {
  let url = raw.trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const u = new URL(url);
  if (!/\./.test(u.hostname) || /^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) throw new Error("Please give a public website address.");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(u.toString(), {
      signal: ctrl.signal,
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (LeadPilot demo; reads one page)", Accept: "text/html" },
    });
    const html = (await r.text()).slice(0, 400_000);
    const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim();
    const desc = (html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ?? "").trim();
    const body = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&amp;|&#\d+;|&[a-z]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { url: u.toString(), text: `${title}. ${desc}. ${body}`.slice(0, 4500) };
  } finally {
    clearTimeout(t);
  }
}

const SYSTEM = `You help a small business find customers. Read what you are given about the business and reply with JSON only, in this shape:
{"business_name": "short name", "summary": "two plain sentences on what they sell and to whom", "location": "City, Country, or empty when no city is known (never a country alone)",
 "customers": [{"label": "short customer type", "why": "one plain sentence on why they would buy", "mode": "b2c or b2b",
   "search": "2-4 word Google Maps search for this kind of place, for b2c", "titles": "2-3 job titles, comma separated, for b2b"}]}
Give exactly 6 customers: 3 with mode "b2c" and 3 with mode "b2b", best first in each group. Tag each one with the right mode:
- mode "b2c" ONLY for a kind of local business or place that shows up on Google Maps. The label names the place, not a person's job,
  like "Wedding planners", "Gyms", "Clothing stores", "Housing societies", "Dental clinics". Fill "search" with just that customer type, like "wedding planners".
- mode "b2b" for a role or job title inside a company, found by job title, like "Marketing managers", "Head of marketing",
  "HR managers", "Retail store managers", "Office managers", "Founders of SaaS startups". Fill "titles" with 2-3 real job titles.
Never suggest businesses of the same kind as this business (its rivals), only people or places that would buy from it or send it customers.
A label that is a job title or role (manager, head, director, officer, executive, founder, owner of a company) is always "b2b".
Base everything on this business only. Plain English, no hype.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON" }, 400); }

  const website = clean(body.website, 200);
  const description = clean(body.description, 1200);
  const location = clean(body.location, 80);
  if (!website && description.length < 15) return json({ error: "Add your website, or describe your business in a sentence or two." }, 400);

  if (await usedToday("analyze") >= Number(Deno.env.get("ANALYZE_DAILY_LIMIT") ?? 60)) {
    return json({ ok: false, limited: true, error: "Today's free demo limit is used up. Please try again tomorrow." }, 429);
  }
  await logUse("analyze");

  let siteText = "";
  let siteUrl = "";
  if (website) {
    try {
      const s = await readWebsite(website);
      siteText = s.text;
      siteUrl = s.url;
    } catch (e) {
      if (!description) return json({ error: `Couldn't read that website (${(e as Error).message || "no answer"}). Try describing the business instead.` }, 422);
    }
  }

  const user = [
    siteText ? `Website ${siteUrl} says:\n${siteText}` : "",
    description ? `The owner describes the business as:\n${description}` : "",
    location ? `The business is in: ${location}` : "",
  ].filter(Boolean).join("\n\n");

  try {
    const out = await groqJSON(SYSTEM, user, 1800);
    const ROLE = /\b(manager|managers|head|heads|director|directors|officer|officers|executive|executives|vp|chief|ceo|cto|cmo|cfo|coo|founder|founders|co-founder|recruiter|recruiters|marketer|marketers|lead|leads|administrator|administrators|coordinator|coordinators|specialist|specialists|consultant|consultants|engineer|engineers|hr)\b/i;
    const all = (Array.isArray(out.customers) ? out.customers : []).slice(0, 8).map((c: Record<string, unknown>) => {
      const label = clean(c.label, 60);
      const mode = c.mode === "b2b" || ROLE.test(label) ? "b2b" : "b2c";
      return {
        label,
        why: clean(c.why, 200),
        mode,
        // The Google Maps search is the customer type itself, so Apify finds those places and not the business's rivals.
        search: mode === "b2c" ? label.toLowerCase() : clean(c.search, 60),
        titles: clean(c.titles, 120) || (mode === "b2b" ? label : ""),
      };
    }).filter((c) => c.label);
    // Always show exactly 2 B2C (Apify) and 2 B2B (Apollo) customer types.
    const b2c = all.filter((c) => c.mode === "b2c").slice(0, 2);
    const b2b = all.filter((c) => c.mode === "b2b").slice(0, 2);
    const customers = [...b2c, ...b2b];
    return json({
      ok: true,
      read_website: Boolean(siteText),
      business_name: clean(out.business_name, 80) || "Your business",
      summary: clean(out.summary, 400),
      location: clean(out.location, 80) || location,
      customers,
    });
  } catch (e) {
    return json({ ok: false, error: (e as Error).message }, 502);
  }
});
