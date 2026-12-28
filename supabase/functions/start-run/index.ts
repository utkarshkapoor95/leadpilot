// start-run: step 2 of LeadPilot. Saves the visitor's choices as a "run" in Supabase and hands it to Make,
// which finds the leads (Apify for B2C, Apollo for B2B), checks emails (Hunter), scores them (Groq),
// saves them (Supabase) and sends them to Salesforce. The page then follows the run with run-status.
// Secrets used: MAKE_WEBHOOK_URL, GROQ_API_KEY, optional RUN_DAILY_LIMIT (default 10).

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

const COUNTS = [5, 10];

const CUSTOM_SYSTEM = `Turn a customer description into search inputs. Reply with JSON only:
{"label": "short customer type", "search": "2-4 word Google Maps search for this kind of place", "titles": "2-3 job titles, comma separated"}`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON" }, 400); }

  const mode = body.mode === "b2b" ? "b2b" : "b2c";
  let count = Number(body.count ?? 10);
  if (!COUNTS.includes(count)) count = 5;
  if (mode === "b2b") count = 5; // Apollo free plan: each email costs a credit
  const businessName = clean(body.business_name, 80) || "My business";
  const summary = clean(body.business_summary, 400);
  const location = clean(body.location, 80);
  const c = (body.customer ?? {}) as Record<string, unknown>;
  let label = clean(c.label, 60);
  let search = clean(c.search, 60);
  let titles = clean(c.titles, 120);
  const custom = clean(body.custom_customer, 300);

  if (!summary) return json({ error: "Start with step 1 so the AI knows your business." }, 400);
  if (mode === "b2c" && !location) return json({ error: "Add a city so Google Maps knows where to look." }, 400);
  // A country alone (like "India") makes Google Maps search the whole country, so ask for a city.
  const COUNTRIES = ["india", "usa", "us", "united states", "uk", "united kingdom", "canada", "australia", "uae", "united arab emirates", "germany", "france", "singapore", "nepal", "bangladesh", "pakistan", "sri lanka"];
  if (mode === "b2c" && COUNTRIES.includes(location.toLowerCase().trim())) {
    return json({ error: "Add a city, like Gwalior, India, so Google Maps searches one place." }, 400);
  }
  if (!label && !custom) return json({ error: "Pick a customer type or describe one." }, 400);

  if (await usedToday("run") >= Number(Deno.env.get("RUN_DAILY_LIMIT") ?? 10)) {
    return json({ ok: false, limited: true, error: "Today's free lead searches are used up. Try again tomorrow, or watch the sample run below." }, 429);
  }

  if (custom) {
    try {
      const out = await groqJSON(CUSTOM_SYSTEM, `Business: ${businessName}. ${summary}\nThe customer they want: ${custom}`, 600);
      label = clean(out.label, 60) || custom.slice(0, 60);
      search = clean(out.search, 60) || custom.slice(0, 60);
      titles = clean(out.titles, 120);
    } catch (e) {
      return json({ ok: false, error: (e as Error).message }, 502);
    }
  }
  if (mode === "b2c" && !search) search = label;
  if (mode === "b2b" && !titles) return json({ error: "Describe the job titles you want to reach." }, 400);

  const hook = Deno.env.get("MAKE_WEBHOOK_URL");
  if (!hook) return json({ error: "The lead finder is not switched on yet." }, 503);

  await logUse("run");
  const ins = await db("runs", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      business_name: businessName, business_summary: summary, customer: label, search_query: search,
      titles, location, mode, lead_count: count, status: "running", step: "make", message: "Make received the job",
    }),
  });
  if (!ins.ok) return json({ ok: false, error: "Couldn't save the run. Try again." }, 500);
  const run = (await ins.json())[0];

  const titleList = titles.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 4);
  // Ready-made JSON for the Make modules, so Make only passes it on.
  const apifyInput = {
    searchStringsArray: [search],
    locationQuery: location,
    maxCrawledPlacesPerSearch: count === 5 ? 15 : 20, // look at more places, Make keeps the ones with an email
    language: "en",
    website: "withWebsite", // only places with a website, so there is a site to read an email from
    scrapeContacts: true, // reads each website's contact details (emails)
    skipClosedPlaces: true,
  };
  const apolloSearch = {
    person_titles: titleList,
    ...(location ? { person_locations: [location] } : {}),
    per_page: count,
    page: 1,
  };

  try {
    const r = await fetch(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        run_id: run.id,
        mode,
        count,
        business_name: businessName,
        business_summary: summary,
        customer: label,
        location,
        apify_input: JSON.stringify(apifyInput),
        apollo_search: JSON.stringify(apolloSearch),
      }),
    });
    if (!r.ok) throw new Error(String(r.status));
  } catch (_e) {
    await db(`runs?id=eq.${run.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed", step: "failed", message: "Make did not accept the job." }) });
    return json({ ok: false, error: "Make did not accept the job. Try again in a minute." }, 502);
  }

  return json({ ok: true, run_id: run.id, mode, count, customer: label });
});
