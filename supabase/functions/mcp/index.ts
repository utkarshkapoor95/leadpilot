// mcp: LeadPilot's own MCP server (Streamable HTTP, stateless JSON replies).
// Groq connects to it as a tool server and reads the leads of ONE run, picked by ?run=<id> in the URL.
// Read-only. No secrets besides the built-in Supabase service key.

const SERVER = { name: "leadpilot-mcp", version: "2.0.0" };
const UUID = /^[0-9a-f-]{36}$/i;

type Row = Record<string, unknown>;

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

function db(path: string): Promise<Row[]> {
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = serviceKey();
  const headers: Record<string, string> = { apikey: key };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  return fetch(`${url}/rest/v1/${path}`, { headers }).then((r) => (r.ok ? r.json() : []));
}

const COLS = "position,source,name,title,company,email,email_status,phone,website,address,rating,score,reason,salesforce_id";
const clampInt = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const clean = (s: unknown) => String(s ?? "").replace(/[^\p{L}\p{N} .&'-]/gu, "").slice(0, 60);

function lead(l: Row) {
  return {
    name: l.name, title: l.title, company: l.company, score: l.score, why: l.reason,
    email: l.email || null, email_check: l.email_status, phone: l.phone || null,
    website: l.website || null, address: l.address || null, rating: l.rating ?? null,
    in_salesforce: Boolean(l.salesforce_id), found_with: l.source,
  };
}

const TOOLS = [
  {
    name: "run_overview",
    description: "The business this search was for, the customer type, the city, how many leads were found, the average score and how many have an email.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_leads",
    description: "Leads from this search, best score first. Use it for 'who should I call first', 'top leads' or 'all leads'.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "How many, 1-25. Default 5." },
        min_score: { type: "integer", description: "Only leads with at least this score (0-100)." },
      },
    },
  },
  {
    name: "leads_without_email",
    description: "Leads from this search that have no email address or an email that failed the check, with their phone and website so they can be reached another way.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_lead",
    description: "Everything about one lead, including the draft email written for it. Pass part of the lead's name.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
];

async function callTool(run: string, name: string, args: Record<string, unknown>) {
  const base = `found_leads?run_id=eq.${run}&email=not.is.null&email=neq.`; // only leads you can email
  switch (name) {
    case "run_overview": {
      const r = (await db(`runs?id=eq.${run}&select=business_name,business_summary,customer,location,mode,lead_count,status,found`))[0];
      if (!r) return { error: "This search was not found." };
      const rows = await db(`${base}&select=score,email,email_status`);
      const scores = rows.map((x) => Number(x.score)).filter(Number.isFinite);
      return {
        business: r.business_name, about: r.business_summary, customer_type: r.customer, city: r.location,
        type: r.mode === "b2b" ? "B2B people via Apollo" : "B2C local places via Apify Google Maps",
        status: r.status, leads_found: rows.length,
        average_score: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
        with_email: rows.filter((x) => x.email).length,
        email_passed_check: rows.filter((x) => x.email_status === "valid").length,
      };
    }
    case "list_leads": {
      const limit = clampInt(args.limit, 5, 1, 25);
      const min = clampInt(args.min_score, 0, 0, 100);
      const rows = await db(`${base}&select=${COLS}&score=gte.${min}&order=score.desc.nullslast&limit=${limit}`);
      return { count: rows.length, leads: rows.map(lead) };
    }
    case "leads_without_email": {
      const rows = await db(`${base}&select=${COLS}&or=(email.is.null,email.eq.,email_status.eq.invalid,email_status.eq.no%20email)&order=score.desc.nullslast`);
      return { count: rows.length, leads: rows.map(lead) };
    }
    case "get_lead": {
      const q = clean(args.name);
      if (!q) return { error: "Give part of the lead's name." };
      const rows = await db(`${base}&select=${COLS},draft_email&name=ilike.${encodeURIComponent(`*${q}*`)}&limit=1`);
      return rows[0] ? { ...lead(rows[0]), draft_email: rows[0].draft_email } : { error: `No lead named like "${q}" in this search.` };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

type RpcReq = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

async function handle(run: string, msg: RpcReq): Promise<unknown | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;
  try {
    switch (msg.method) {
      case "initialize":
        return {
          jsonrpc: "2.0", id,
          result: {
            protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-03-26",
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER,
            instructions: "Read-only tools over the leads LeadPilot just found for one business. Scores run 0-100.",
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
          if (!UUID.test(run)) throw new Error("No search selected. Run a search on the page first.");
          const out = await callTool(run, name, args);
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
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { ...cors, Allow: "POST" } });
  const run = new URL(req.url).searchParams.get("run") ?? "";

  let payload: unknown;
  try { payload = await req.json(); } catch {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }), {
      status: 400, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  const batch = Array.isArray(payload);
  const msgs = (batch ? payload : [payload]) as RpcReq[];
  const replies = (await Promise.all(msgs.map((m) => handle(run, m)))).filter((r) => r !== null);
  if (!replies.length) return new Response(null, { status: 202, headers: cors });
  return new Response(JSON.stringify(batch ? replies : replies[0]), { status: 200, headers: { ...cors, "Content-Type": "application/json" } });
});
