-- Inbound Lead Router: database setup
-- Run once in Supabase > SQL Editor.

create table if not exists public.leads (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  full_name       text,
  email           text not null,
  email_domain    text,
  title           text,
  seniority       text,
  company         text,
  company_size    integer,
  industry        text,
  country         text,
  linkedin_url    text,
  apollo_matched  boolean default false,
  email_status    text,          -- from Hunter: valid / invalid / accept_all / webmail / unknown
  email_score     integer,       -- Hunter confidence 0-100
  fit_score       integer,       -- AI score 0-100 (Groq)
  score_reason    text,
  route           text,          -- where the lead was sent
  hubspot_id      text,
  salesforce_id   text,
  source          text default 'live_form'
);
create index if not exists leads_created_idx on public.leads (created_at desc);
create index if not exists leads_email_idx on public.leads (lower(email));

create table if not exists public.hiring_companies (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  week_of          date not null default (date_trunc('week', now()))::date,
  company          text not null,
  company_domain   text,
  job_title        text,
  job_url          text,
  location         text,
  posted_at        text,
  clay_summary     text,           -- filled by the Clay research step
  clay_first_line  text,           -- filled by the Clay research step
  clay_researched  boolean default false,
  unique (week_of, company, job_title)
);
create index if not exists hiring_week_idx on public.hiring_companies (week_of desc);

create table if not exists public.chat_log (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  question    text,
  answer      text,
  tools_used  text
);

-- Lock everything down. Only the server side (Make + Edge Functions with the
-- service role) can read or write. The public page never talks to tables directly.
alter table public.leads            enable row level security;
alter table public.hiring_companies enable row level security;
alter table public.chat_log         enable row level security;

-- New Supabase projects don't give API roles access to new tables by default.
-- Grant the server-side role (used by Make and the Edge Functions) what it needs.
grant usage on schema public to service_role;
grant select, insert, update on public.leads, public.hiring_companies, public.chat_log to service_role;

-- Every live-form run sent to Make, saved or not. The daily/monthly demo limit counts these.
create table if not exists public.form_attempts (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  email_domain text
);
alter table public.form_attempts enable row level security;
grant select, insert on public.form_attempts to service_role;
