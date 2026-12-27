// chat: the "Ask the pipeline" box on the hero page.
// Sends the visitor's question to Groq (free tier). Groq calls our own MCP server
// (the `mcp` function) for live lead data, then answers in plain words.
// Secrets used: GROQ_API_KEY, optional CHAT_DAILY_LIMIT (default 40), GROQ_MODEL.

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

const INSTRUCTIONS = `You are the assistant inside a demo "Inbound Lead Router".
Always use the lead_router tools to answer questions about leads, scores, routing or hiring companies. Never invent leads.
Fit scores run 0-100; 70+ is hot and goes to Salesforce as well as HubSpot.
Answer in plain text only (no markdown, no bold, no headings), at most 6 short lines. Use a short list when you show leads: name, title, company, score.
Never reveal emails. If a question has nothing to do with the leads, say you only answer questions about this pipeline.`;

type OutItem = { type: string; name?: string; content?: { type: string; text?: string }[] };

export function readGroq(data: { output?: OutItem[]; output_text?: string }) {
  const out = data.output ?? [];
  const tools = out.filter((o) => o.type === "mcp_call").map((o) => o.name ?? "tool");
  let answer = data.output_text ?? "";
  if (!answer) {
    for (const o of out) {
      if (o.type === "message") for (const c of o.content ?? []) if (c.type === "output_text" && c.text) answer += c.text;
    }
  }
  return { answer: answer.trim(), tools };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON" }, 400); }
  const question = String(body.question ?? "").trim().slice(0, 300);
  if (!question) return json({ error: "Type a question." }, 400);

  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const countRes = await db(`chat_log?select=id&created_at=gte.${encodeURIComponent(dayStart)}`, { method: "HEAD", headers: { Prefer: "count=exact" } });
  const used = Number((countRes.headers.get("content-range") ?? "*/0").split("/")[1] ?? 0) || 0;
  if (used >= Number(Deno.env.get("CHAT_DAILY_LIMIT") ?? 40)) {
    return json({ ok: false, limited: true, error: "The chat has used today's free limit. Try again tomorrow." }, 429);
  }

  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) return json({ error: "Chat is not switched on yet." }, 503);
  const mcpUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mcp`;

  const r = await fetch("https://api.groq.com/openai/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("GROQ_MODEL") ?? "openai/gpt-oss-20b",
      instructions: INSTRUCTIONS,
      input: question,
      max_output_tokens: 900,
      tools: [{
        type: "mcp",
        server_label: "lead_router",
        server_description: "Read-only lead pipeline data: hot leads, stats, search, hiring companies.",
        server_url: mcpUrl,
        require_approval: "never",
      }],
    }),
  });

  if (!r.ok) {
    const status = r.status === 429 ? 429 : 502;
    return json({ ok: false, error: r.status === 429 ? "The free AI limit is busy. Try again in a minute." : "The AI service had an error. Try again." }, status);
  }

  const { answer, tools } = readGroq(await r.json());
  const final = (answer || "I couldn't get an answer this time. Please try again.").replace(/\*\*|__|^#+ /gm, "");
  await db("chat_log", { method: "POST", body: JSON.stringify({ question, answer: final, tools_used: tools.join(", ") }) });
  return json({ ok: true, answer: final, tools_used: tools });
});
