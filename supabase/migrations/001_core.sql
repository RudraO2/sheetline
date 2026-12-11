-- Sheetline core schema. Server-only access with the service role key.
-- RLS is enabled on every table with no policies, so anon/authenticated keys can read nothing.

create extension if not exists pgcrypto;

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  company_name text not null default 'Lone Star Drywall',
  contact_name text,
  email text,
  address jsonb not null default '{}'::jsonb,           -- {line1, line2, city, state, postal_code, country}
  currency text not null default 'usd',
  status text not null default 'new' check (status in ('new','quoted','active','paused')),
  tier text not null default 'prepaid' check (tier in ('prepaid','trusted')),
  threshold_cap_cents integer,                          -- billing_thresholds.amount_gte when trusted
  budget_sheets integer,                                -- monthly sheet budget for alerts
  stripe_customer_id text unique,
  stripe_test_clock_id text,
  stripe_quote_id text,
  quote_status text,
  quote_pdf_url text,
  stripe_subscription_id text,
  stripe_alert_id text,
  default_payment_method text,
  card_fingerprint text,
  card_brand text,
  card_last4 text,
  trial_granted boolean not null default false,
  paid_invoices integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  location text,
  bid_due_at timestamptz,
  rush boolean not null default false,
  status text not null default 'draft' check (status in ('draft','estimating','queued','in_takeoff','delivered')),
  estimate_cents integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index jobs_workspace_idx on public.jobs(workspace_id);

create table public.plan_sets (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  kind text not null check (kind in ('base','addendum')),
  seq integer not null default 0,                        -- 0 = base set, 1..n = addendum number
  file_path text,
  file_name text,
  pages integer,
  ai_index jsonb,                                        -- raw AI sheet index result (cached)
  narrative jsonb,                                       -- addendum: {replaced[], added[], deleted[], specOnly, quotes[], summary}
  status text not null default 'processing' check (status in ('processing','ready','failed')),
  error text,
  created_at timestamptz not null default now(),
  unique (job_id, kind, seq)
);
create index plan_sets_job_idx on public.plan_sets(job_id);

create table public.sheets (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  set_id uuid not null references public.plan_sets(id) on delete cascade,
  page_index integer not null,                           -- 0-based page in the set PDF
  sheet_number text,
  title text,
  revision text not null default '0',
  revision_date text,
  discipline text,                                       -- architectural, structural, mechanical, ...
  trade_relevant boolean not null default false,
  relevance_reason text,
  kind text not null default 'base' check (kind in ('base','revised','added','narrative')),
  status text not null default 'excluded' check (status in ('excluded','queued','in_progress','delivered','unchanged','credited')),
  supersedes_sheet_id uuid references public.sheets(id),
  architect_quote text,                                  -- addendum text that replaced this sheet
  change jsonb,                                          -- {boxes:[{x,y,w,h}], ratio, summary, width, height}
  image_path text,                                       -- storage path of the PNG render
  thumb_path text,
  scale_text text,                                       -- e.g. 1/8" = 1'-0"
  due_at timestamptz,
  delivered_at timestamptz,
  late boolean not null default false,
  billed_meter text check (billed_meter in ('sheets_taken_off','sheets_revised')),
  price_cents integer,
  assist jsonb,                                          -- cached AI takeoff suggestions
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sheets_job_idx on public.sheets(job_id);
create index sheets_status_idx on public.sheets(status);

create table public.quantities (
  id uuid primary key default gen_random_uuid(),
  sheet_id uuid not null references public.sheets(id) on delete cascade,
  item text not null,                                    -- e.g. "Partition type A, 5/8in GWB both sides"
  unit text not null,                                    -- LF, SF, EA, BOARDS, GAL
  qty numeric not null,
  source text not null default 'estimator' check (source in ('ai','estimator')),
  meta jsonb not null default '{}'::jsonb,               -- measure geometry, wall height, layers, waste
  created_at timestamptz not null default now()
);
create index quantities_sheet_idx on public.quantities(sheet_id);

create table public.usage_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  sheet_id uuid references public.sheets(id) on delete set null,
  meter text not null check (meter in ('sheets_taken_off','sheets_revised','rush_sheets')),
  value numeric not null default 1,
  identifier text not null unique,                       -- job:{id}:sheet:{no}:rev:{rev}:{meter}
  stripe_status text not null default 'pending' check (stripe_status in ('pending','sent','failed')),
  error text,
  occurred_at timestamptz not null default now(),         -- clock time used for the meter event
  created_at timestamptz not null default now()
);
create index usage_ws_idx on public.usage_events(workspace_id);

create table public.credits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('trial','pack','late','goodwill')),
  amount_cents integer not null,
  stripe_object_id text,                                 -- credit grant id or credit note id
  stripe_object_type text check (stripe_object_type in ('credit_grant','credit_note')),
  sheet_id uuid references public.sheets(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
create index credits_ws_idx on public.credits(workspace_id);

create table public.invoices (
  id text primary key,                                   -- Stripe invoice id
  workspace_id uuid references public.workspaces(id) on delete cascade,
  status text,
  billing_reason text,
  amount_due integer,
  amount_paid integer,
  total integer,
  currency text,
  hosted_invoice_url text,
  invoice_pdf text,
  period_start timestamptz,
  period_end timestamptz,
  lines jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index invoices_ws_idx on public.invoices(workspace_id);

create table public.stripe_events (
  id text primary key,                                   -- Stripe event id
  type text not null,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  summary text,
  payload jsonb,
  received_at timestamptz not null default now()
);
create index stripe_events_ws_idx on public.stripe_events(workspace_id, received_at desc);

alter table public.workspaces enable row level security;
alter table public.jobs enable row level security;
alter table public.plan_sets enable row level security;
alter table public.sheets enable row level security;
alter table public.quantities enable row level security;
alter table public.usage_events enable row level security;
alter table public.credits enable row level security;
alter table public.invoices enable row level security;
alter table public.stripe_events enable row level security;

create or replace function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
create trigger workspaces_touch before update on public.workspaces for each row execute function public.touch_updated_at();
create trigger jobs_touch before update on public.jobs for each row execute function public.touch_updated_at();
create trigger sheets_touch before update on public.sheets for each row execute function public.touch_updated_at();
create trigger invoices_touch before update on public.invoices for each row execute function public.touch_updated_at();

insert into storage.buckets (id, name, public, file_size_limit)
values ('plans', 'plans', false, 52428800), ('renders', 'renders', false, 52428800)
on conflict (id) do nothing;
