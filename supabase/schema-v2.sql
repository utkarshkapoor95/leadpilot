-- LeadPilot v2: live lead finder for any business.
-- Run once in Supabase > SQL Editor. Adds new tables; old v1 tables are left as they are.

create table if not exists public.runs (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  business_name    text,
  business_summary text,            -- what Groq understood about the visitor's business
  customer         text,            -- the customer type the visitor picked or typed
  search_query     text,            -- what Apify searches on Google Maps (B2C)
  titles           text,            -- job titles Apollo searches for (B2B), comma separated
  location         text,
  mode             text not null check (mode in ('b2c','b2b')),
  lead_count       integer not null check (lead_count between 1 and 25),
  status           text not null default 'queued',   -- queued / running / done / failed
  step             text not null default 'queued',   -- which tool is working right now
  message          text,
  found            integer default 0,
  finished_at      timestamptz
);
create index if not exists runs_created_idx on public.runs (created_at desc);

create table if not exists public.found_leads (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  run_id        uuid not null references public.runs(id) on delete cascade,
  position      integer,
  source        text,            -- apify / apollo
  name          text,            -- business name (B2C) or person name (B2B)
  title         text,            -- job title (B2B) or category (B2C)
  company       text,
  email         text,
  email_status  text,            -- from Hunter: valid / invalid / accept_all / unknown / no email
  phone         text,
  website       text,
  address       text,
  rating        numeric,
  linkedin_url  text,
  score         integer,         -- 0-100 from Groq, based on the visitor's business
  reason        text,
  draft_email   text,
  salesforce_id text
);
create index if not exists found_leads_run_idx on public.found_leads (run_id, score desc);

create table if not exists public.usage_log (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  kind        text not null       -- analyze / run / chat
);
create index if not exists usage_log_idx on public.usage_log (kind, created_at desc);

alter table public.runs        enable row level security;
alter table public.found_leads enable row level security;
alter table public.usage_log   enable row level security;
grant select, insert, update on public.runs, public.found_leads, public.usage_log to service_role;
grant usage, select on all sequences in schema public to service_role;
