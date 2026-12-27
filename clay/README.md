# Clay weekly research run

Clay's free plan has no API or webhook, so this step runs by hand once a week (about 5 minutes).

## Steps

| # | Where | What |
|---|---|---|
| 1 | Hero page | Click **Download CSV** under "This week's hiring companies" (or export the week's rows from Supabase, keeping `id`) |
| 2 | Clay | New table > **Import CSV** |
| 3 | Clay | Add column > **Use AI** (Claygent), name it `Summary`, prompt below |
| 4 | Clay | Add column > **Use AI**, name it `First Line`, prompt below |
| 5 | Clay | Run both columns on all rows, then **Export > CSV** |
| 6 | Laptop | `python3 tools/clay_csv_to_sql.py clay-export.csv > clay-update.sql` |
| 7 | Supabase | SQL Editor > paste `clay-update.sql` > Run |

The page and the MCP chat show the research right away.

## Prompts

**Summary** (Claygent, web research on):
```
Look up {{company}} ({{company_domain}}). In 2 short sentences say what the company sells and to whom,
and give one likely reason it is hiring a {{job_title}} right now. Plain words, no hype.
```

**First Line** (Use AI, no web):
```
Write one friendly opening line, 25 words or fewer, for a cold email to the person hiring a
{{job_title}} at {{company}}. Base it on: {{Summary}}. No flattery, no emojis, no questions.
```

## Credits

Free plan: 100 data credits and 500 actions a month. About 20 companies a week keeps this inside
the free plan. The weekly Apify scrape is capped at 25 jobs for the same reason.
