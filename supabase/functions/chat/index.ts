// chat: the "Ask about your leads" box. Groq (free tier) answers the visitor's question by calling
// LeadPilot's own MCP server (the mcp function), scoped to the visitor's search.
// Secrets used: GROQ_API_KEY, optional CHAT_DAILY_LIMIT (default 80).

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

const INSTRUCTIONS = `You are LeadPilot's assistant. The visitor just ran a lead search for their business.
Always use the leadpilot tools to answer; never invent leads, emails or numbers.
Scores run 0-100 and say how well a lead fits the visitor's business.
Answer in plain text only (no markdown, no bold, no headings, no tables), at most 8 short lines.
When you list leads, one per line: name, score, and the one fact that matters for the question.
When asked to write a message, write it ready to send, under 80 words, signed "[Your name]".
If a question has nothing to do with these leads, say you only answer questions about this search.`;

type OutItem = { type: string; name?: string; content?: { type: string; text?: string }[] };

function readGroq(data: { output?: OutItem[]; output_text?: string }) {
  const out = data.output ?? [];
  const tools = out.filter((o) => o.type === "mcp_call").map((o) => o.name ?? "tool");
  let answer = data.output_text ?? "";
  if (!answer) {
    for (const o of out) if (o.type === "message") for (const c of o.content ?? []) if (c.type === "output_text" && c.text) answer += c.text;
  }
  return { answer: answer.trim(), tools };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON" }, 400); }
  const question = clean(body.question, 300);
  const run = String(body.run_id ?? "");
  if (!question) return json({ error: "Type a question." }, 400);
  if (!UUID.test(run)) return json({ error: "Run a search first, then ask about its leads." }, 400);

  if (await usedToday("chat") >= Number(Deno.env.get("CHAT_DAILY_LIMIT") ?? 80)) {
    return json({ ok: false, limited: true, error: "The chat has used today's free limit. Try again tomorrow." }, 429);
  }
  await logUse("chat");

  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) return json({ error: "Chat is not switched on yet." }, 503);
  const r = await fetch("https://api.groq.com/openai/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("GROQ_MODEL") ?? "openai/gpt-oss-20b",
      instructions: INSTRUCTIONS,
      input: question,
      max_output_tokens: 1200,
      tools: [{
        type: "mcp",
        server_label: "leadpilot",
        server_description: "Read-only data about the leads found in the visitor's current search.",
        server_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/mcp?run=${run}`,
        require_approval: "never",
      }],
    }),
  });
  if (!r.ok) {
    return json({ ok: false, error: r.status === 429 ? "The free AI limit is busy. Try again in a minute." : "The AI service had an error. Try again." }, r.status === 429 ? 429 : 502);
  }
  const { answer, tools } = readGroq(await r.json());
  const final = (answer || "I couldn't get an answer this time. Please try again.").replace(/\*\*|__|^#+ /gm, "");
  return json({ ok: true, answer: final, tools_used: tools });
});
