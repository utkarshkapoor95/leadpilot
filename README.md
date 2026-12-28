# LeadPilot: find, check, score and route leads for any business

Describe a business (or paste its website). LeadPilot works out who should buy from it, finds real leads **live**, checks their emails, scores each one against that business, writes a first email for each, and puts every lead into Salesforce. Then you can chat with the results.

Live demo: **https://leadpilot.autothynk.com**

Built only on free plans, with these tools working together:

**Make · Apify · Apollo · Hunter · Groq · Supabase · Salesforce · MCP · Clay**

---

## How it works

```
Visitor's business ─► Groq reads it, suggests 4 customer types
                           │
            visitor picks a customer type, 5 / 10 / 20 / 25 leads, B2C or B2B
                           │
                           ▼
          start-run (daily limit) ─► ONE Make flow (webhook)
                                          │
                     ┌────────── Router ──┴──────────┐
                B2C lane                         B2B lane
          Apify: Google Maps places        Apollo: people by job title
          + emails from their websites     + work emails (max 10)
                     └──────────┬────────────────────┘
                                ▼
                   Hunter checks every email
                                ▼
          Groq scores every lead (0-100, with a reason) against the
          visitor's own business and writes a first email for each
                                ▼
                 Salesforce: every lead becomes a Lead
                 Supabase: every lead saved for the page
                                ▼
        Page lights up each step live, then shows the results
                                ▼
     Chat: Groq answers questions by calling LeadPilot's own MCP server
```

| Step | What happens | Tool |
|---|---|---|
| 1 | Reads the visitor's website or description and suggests customer types | Groq (via the `analyze` function) |
| 2 | Starts the search and checks the daily limit | Supabase Edge Function `start-run` |
| 3 | Runs every step in order, split into B2C and B2B lanes | Make |
| 4a | B2C: finds real local places on Google Maps, with emails from their websites | Apify (`compass/crawler-google-places`) |
| 4b | B2B: finds people at companies by job title, then their work emails | Apollo |
| 5 | Checks each email is real | Hunter |
| 6 | Scores each lead with a reason and writes a first email | Groq |
| 7 | Creates a Salesforce Lead for every lead (rating Hot, Warm or Cold) | Salesforce |
| 8 | Saves the run and the leads; reports progress to the page | Supabase |
| 9 | Answers questions about this run's leads | Groq + MCP server |
| Extra | Deep research on ~10 leads, by hand (Clay free plan has no API) | Clay |

The live page shows the workflow as a row of tools that light up one by one while a search runs, so anyone can see which app is working at that moment.

## Repo layout

| Path | What it is |
|---|---|
| `docs/index.html` | The live page (GitHub Pages) |
| `supabase/schema-v2.sql` | Tables: `runs`, `found_leads`, `usage_log` |
| `supabase/functions/analyze` | Reads a business and suggests customers (Groq) |
| `supabase/functions/start-run` | Starts a search, sends it to Make |
| `supabase/functions/progress` | Make reports each step here |
| `supabase/functions/run-status` | The page polls this for live progress and results |
| `supabase/functions/mcp` | MCP server with tools `run_overview`, `list_leads`, `leads_without_email`, `get_lead` |
| `supabase/functions/chat` | Groq Responses API using the MCP server above |
| `make/leadpilot.blueprint.json` | The one Make flow (import it, then reconnect your own connections and webhook) |
| `clay/` | The Clay research run and its CSV |

## Staying free

| Tool | Free plan | How LeadPilot stays inside it |
|---|---|---|
| Make | 1,000 credits a month | One flow, roughly 30 to 60 credits per search |
| Apify | $5 of usage a month | A few cents per search, capped at $0.50 per run |
| Apollo | Search is free, emails use credits | B2B searches stop at 10 people |
| Hunter | 50 credits a month | Only emails that exist get checked |
| Groq | Free daily limits | All leads scored in one request |
| Supabase, Salesforce | Free plan, Developer Edition | No paid features |

Daily limits in the functions: 60 business reads, 10 searches, 80 chat questions.

## Run it yourself

1. Create a Supabase project, run `supabase/schema-v2.sql`, deploy the six functions with JWT verification off, and add secrets `GROQ_API_KEY` and `MAKE_WEBHOOK_URL`.
2. In Make, import `make/leadpilot.blueprint.json`, create your own connections (Apify, Apollo, Hunter, Groq, Salesforce, Supabase) and a new webhook, then put the webhook address in `MAKE_WEBHOOK_URL`.
3. Point `CONFIG.FN` in `docs/index.html` at your Supabase functions and publish `docs/` with GitHub Pages.

No keys are stored in this repo.

Built by Utkarsh Kapoor.
