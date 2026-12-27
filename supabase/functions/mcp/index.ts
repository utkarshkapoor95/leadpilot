// mcp: a small MCP server (Streamable HTTP, stateless JSON replies) over the lead data.
// Groq's remote MCP support calls this URL as a tool server. Read-only, no emails returned.

const SERVER = { name: "lead-router-mcp", version: "1.0.0" };

type Lead = Record<string, unknown>;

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

function db(path: string): Promise<Lead[]> {
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = serviceKey();
  const headers: Record<string, string> = { apikey: key };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  return fetch(`${url}/rest/v1/${path}`, { headers }).then((r) => (r.ok ? r.json() : []));
}

function shortName(full: unknown): string {
  const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Unknown";
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

const LEAD_COLS = "full_name,title,seniority,company,company_size,industry,country,fit_score,score_reason,route,email_status,created_at,source";

function publicLead(l: Lead) {
  return {
    name: shortName(l.full_name),
    title: l.title,
    seniority: l.seniority,
    company: l.company,
    company_size: l.company_size,
    industry: l.industry,
    country: l.country,
    fit_score: l.fit_score,
    why: l.score_reason,
    routed_to: l.route,
    email_check: l.email_status,
    added: l.created_at,
    demo_data: l.source === "demo_seed",
  };
}

const clean = (s: unknown) => String(s ?? "").replace(/[^\p{L}\p{N} .&-]/gu, "").slice(0, 60);
const clampInt = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Math.round(Number(v ?? d));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

const TOOLS = [
  {
    name: "get_hot_leads",
    description: "Returns the best-scoring leads (fit score 0-100, higher is better), newest first among equals. Use for questions like 'show my hottest leads'.",
    inputSchema: {
      type: "object",
      properties: {
        min_score: { type: "integer", description: "Lowest fit score to include. Default 70." },
        limit: { type: "integer", description: "How many leads, 1-10. Default 5." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "lead_stats",
    description: "Totals for the lead pipeline: how many leads, how many hot, average score, how many went to HubSpot and to Salesforce, and counts by industry.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "search_leads",
    description: "Finds leads whose company, job title or industry contains the given words.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to look for, e.g. 'fintech' or 'marketing'." } },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_hiring_companies",
    description: "Companies found this week that are hiring for growth or automation roles (scraped with Apify, researched in Clay). Optional keyword filter.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "Optional word to match in company or job title." },
        limit: { type: "integer", description: "1-20. Default 10." },
      },
    },
    annotations: { readOnlyHint: true },
  },
];

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "get_hot_leads": {
      const min = clampInt(args.min_score, 70, 0, 100);
      const limit = clampInt(args.limit, 5, 1, 10);
      const rows = await db(`leads?select=${LEAD_COLS}&fit_score=gte.${min}&order=fit_score.desc,created_at.desc&limit=${limit}`);
      return { min_score: min, count: rows.length, leads: rows.map(publicLead) };
    }
    case "lead_stats": {
      const rows = await db("leads?select=fit_score,route,industry&limit=1000");
      const byIndustry: Record<string, number> = {};
      for (const r of rows) {
        const k = String(r.industry ?? "unknown");
        byIndustry[k] = (byIndustry[k] ?? 0) + 1;
      }
      const scores = rows.map((r) => Number(r.fit_score ?? 0));
      return {
        total_leads: rows.length,
        hot_leads_70_plus: scores.filter((s) => s >= 70).length,
        average_score: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
        sent_to_salesforce: rows.filter((r) => String(r.route ?? "").includes("Salesforce")).length,
        sent_to_hubspot: rows.filter((r) => String(r.route ?? "").includes("HubSpot")).length,
        by_industry: byIndustry,
      };
    }
    case "search_leads": {
      const q = clean(args.query);
      if (!q) return { error: "Give a word to search for." };
      const p = `*${q}*`;
      const rows = await db(`leads?select=${LEAD_COLS}&or=(company.ilike.${encodeURIComponent(p)},title.ilike.${encodeURIComponent(p)},industry.ilike.${encodeURIComponent(p)})&order=fit_score.desc&limit=10`);
      return { query: q, count: rows.length, leads: rows.map(publicLead) };
    }
    case "list_hiring_companies": {
      const limit = clampInt(args.limit, 10, 1, 20);
      const kw = clean(args.keyword);
      const week = (await db("hiring_companies?select=week_of&order=week_of.desc&limit=1"))[0]?.week_of;
      if (!week) return { count: 0, companies: [] };
      let path = `hiring_companies?select=company,company_domain,job_title,location,clay_summary,clay_first_line,clay_researched&week_of=eq.${week}`;
      if (kw) {
        const p = encodeURIComponent(`*${kw}*`);
        path += `&or=(company.ilike.${p},job_title.ilike.${p})`;
      }
      const rows = await db(`${path}&order=company.asc&limit=${limit}`);
      return { week_of: week, count: rows.length, companies: rows };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

type RpcReq = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

async function handle(msg: RpcReq): Promise<unknown | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;
  try {
    switch (msg.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-03-26",
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER,
            instructions: "Read-only tools over a demo inbound lead pipeline. Fit scores run 0-100.",
          },
        };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
      case "tools/call": {
        const name = String(msg.params?.name ?? "");
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        try {
          const out = await callTool(name, args);
          return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out) }], isError: false } };
        } catch (e) {
          return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String((e as Error).message) }], isError: true } };
        }
      }
      default:
        if (isNotification) return null;
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  } catch (e) {
    return isNotification ? null : { jsonrpc: "2.0", id, error: { code: -32603, message: String((e as Error).message) } };
  }
}

Deno.serve(async (req) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type, mcp-session-id, mcp-protocol-version, authorization",
    "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method === "GET" || req.method === "DELETE") {
    // Stateless server: no server-sent event stream and no sessions.
    return new Response("Method Not Allowed", { status: 405, headers: { ...cors, Allow: "POST" } });
  }
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: cors });

  let payload: unknown;
  try { payload = await req.json(); } catch {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }), {
      status: 400, headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  const batch = Array.isArray(payload);
  const msgs = (batch ? payload : [payload]) as RpcReq[];
  const replies = (await Promise.all(msgs.map(handle))).filter((r) => r !== null);
  if (!replies.length) return new Response(null, { status: 202, headers: cors });
  return new Response(JSON.stringify(batch ? replies : replies[0]), {
    status: 200,
    headers: { ...cors, "Content-Type": "application/json" },
  });
});
