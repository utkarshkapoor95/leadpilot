// public-data: read-only numbers and lists for the hero page.
// No emails or personal details leave this function: names are shortened.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
  });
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

function db(path: string) {
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = serviceKey();
  const headers: Record<string, string> = { apikey: key };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  return fetch(`${url}/rest/v1/${path}`, { headers }).then((r) => (r.ok ? r.json() : []));
}

export function shortName(full: string | null): string {
  const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Unknown";
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const [leads, latestWeek] = await Promise.all([
    db("leads?select=full_name,title,company,industry,fit_score,route,email_status,created_at,source&order=created_at.desc&limit=200"),
    db("hiring_companies?select=week_of&order=week_of.desc&limit=1"),
  ]);
  const week = latestWeek[0]?.week_of ?? null;
  const hiring = week
    ? await db(`hiring_companies?select=company,company_domain,job_title,location,job_url,clay_summary,clay_first_line,clay_researched,week_of&week_of=eq.${week}&order=company.asc&limit=100`)
    : [];

  const scores = leads.map((l: { fit_score: number | null }) => l.fit_score ?? 0);
  const stats = {
    total_leads: leads.length,
    hot_leads: leads.filter((l: { fit_score: number | null }) => (l.fit_score ?? 0) >= 70).length,
    sent_to_salesforce: leads.filter((l: { route: string | null }) => (l.route ?? "").includes("Salesforce")).length,
    sent_to_hubspot: leads.filter((l: { route: string | null }) => (l.route ?? "").includes("HubSpot")).length,
    average_score: scores.length ? Math.round(scores.reduce((a: number, b: number) => a + b, 0) / scores.length) : 0,
    hiring_companies_this_week: hiring.length,
  };

  const recent = leads.slice(0, 8).map((l: Record<string, unknown>) => ({
    name: shortName(l.full_name as string),
    title: l.title,
    company: l.company,
    score: l.fit_score,
    route: l.route,
    email_check: l.email_status,
    demo_data: l.source === "demo_seed",
    at: l.created_at,
  }));

  return json({ stats, recent, hiring, week_of: week });
});
