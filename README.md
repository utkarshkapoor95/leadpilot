# LeadPilot: inbound lead router

Type a work email and watch it get **enriched, checked, scored and routed** in seconds.
Built only on free plans, with 10 tools working together:

**Make · Apollo · Hunter · Groq · Supabase · HubSpot · Salesforce · Apify · Clay · MCP**

Live demo: **https://leadpilot.autothynk.com**

---

## What it does

| Part | What happens | Tools |
|---|---|---|
| Live form | A visitor enters name + work email | Hero page (GitHub Pages) |
| Front door | Checks daily limits and repeat emails before any credit is spent | Supabase Edge Function |
| Flow 1 (live) | Fills in title, company, size, industry | Make + Apollo |
| | Checks the email is real | Hunter |
| | Scores fit 0-100 with a one-line reason | Groq (free tier) |
| | Sends every lead to HubSpot, and hot leads (70+) to Salesforce too | HubSpot + Salesforce |
| | Saves the lead and shows the result on the page | Supabase |
| Flow 2 (weekly) | Finds companies hiring for growth and automation roles | Make + Apify |
| | Researches each company and writes a first line | Clay |
| Chat | Answers questions like "show my hottest leads" | Groq calling this project's own MCP server |

```
Form ─► submit (limits) ─► Make webhook ─► Apollo ─► Hunter ─► Groq score
                                                              │
                         ┌────────────────────────────────────┤
                         ▼                                    ▼
                    HubSpot (all)                Salesforce (score 70+)
                         └──────────────┬─────────────────────┘
                                        ▼
                              Supabase ─► result back to the page

Every Monday:  Apify job scrape ─► Make ─► Supabase ─► Clay research (CSV) ─► Supabase

Chat:  question ─► chat function ─► Groq (Responses API) ─► MCP server ─► Supabase
```

## What each tool does

| Tool | Its job in LeadPilot |
|---|---|
| **Make** | The conductor. Runs both flows step by step: catches the form, calls each tool, decides where the lead goes, starts the Monday job. |
| **Apollo** | Looks up the email and fills in job title, company, company size and industry. |
| **Hunter** | Checks the email address can really receive mail: valid, risky or invalid. |
| **Groq AI** | Reads everything found and gives a 0-100 fit score with a one-line reason. Also answers the chat box. |
| **Supabase** | The database that stores every lead and hiring company, plus the small back-end (Edge Functions) behind the page. |
| **HubSpot** | Every lead is saved as a contact, marked "lead" or "sales qualified". |
| **Salesforce** | Only hot leads (70+) are created here, so sales only sees the best ones. |
| **Apify** | Every Monday, collects 25 fresh job posts for growth and automation roles in India. |
| **Clay** | Researches each hiring company and writes a short summary and a personal opening line. |
| **MCP server** | Lets the AI read live lead data safely, so chat answers come from real records, never guesses. |

## Folder guide

| Path | What it is |
|---|---|
| `docs/index.html` | The hero page (one file, no build step) |
| `supabase/schema.sql` | Tables: `leads`, `hiring_companies`, `chat_log` (all locked, server-only) |
| `supabase/seed.sql` | 10 invented demo leads so the chat has data on day one |
| `supabase/functions/submit` | Front door for the form: limits, repeat check, calls Make |
| `supabase/functions/public-data` | Numbers and lists for the page, names shortened, no emails |
| `supabase/functions/mcp` | MCP server (Streamable HTTP) with 4 read-only tools |
| `supabase/functions/chat` | Sends the question to Groq with the MCP server attached |
| `make/` | Exported Make scenario blueprints |
| `clay/` | Clay table setup and the weekly run steps |

## MCP tools

| Tool | What it returns |
|---|---|
| `get_hot_leads` | Best-scoring leads (default 70+) |
| `lead_stats` | Totals, average score, HubSpot vs Salesforce counts, by industry |
| `search_leads` | Leads matching a company, title or industry word |
| `list_hiring_companies` | This week's hiring companies with Clay research |

No tool ever returns an email address.

## Staying free

| Tool | Free plan | Guard in this project |
|---|---|---|
| Make | 1,000 credits/month, 2 active scenarios | Exactly 2 scenarios; limits checked before Make runs |
| Apollo | 75 enrichment credits a month (free plan) | 3 new leads/day, 45/month; repeat emails reuse saved result |
| Hunter | Monthly free verifications | Same limit |
| Groq | Free tier rate limits | 40 chat questions/day |
| Supabase | Free project + Edge Functions | Small tables |
| Apify | $5 usage/month | 25 jobs a week (about $0.02) |
| Clay | Free plan (no API on free) | Weekly manual run, CSV in and out |
| HubSpot / Salesforce | Free CRM / Developer Edition | Test accounts |

## Why Clay is a manual step

Clay's free plan has no webhook or HTTP API, so it can't be called from Make. Once a week the
Apify list is exported, researched in Clay (Claygent + a first-line formula) and loaded back into
Supabase. The page shows it as "This week's hiring companies, researched in Clay" with a CSV download.

## Setup (for anyone copying this)

1. Create a Supabase project, run `schema.sql` then `seed.sql` in the SQL Editor.
2. Deploy the 4 functions in `supabase/functions` with JWT verification off.
3. Add secrets: `MAKE_WEBHOOK_URL`, `GROQ_API_KEY`.
4. In Make, create connections for Apollo, Hunter, Groq, HubSpot, Salesforce, Supabase, Apify, then import the blueprints in `make/`.
5. Put your functions URL in `CONFIG.FUNCTIONS_URL` at the bottom of `docs/index.html` and turn on GitHub Pages from `/docs`.

---

Built by [Utkarsh Kapoor](https://www.linkedin.com/in/utkarsh-kapoor-618256203) · [Autothynk](https://autothynk.com)
