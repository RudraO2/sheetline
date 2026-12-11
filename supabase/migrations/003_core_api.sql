-- 003_core_api: columns the core API needs for submit, delivery (the billable moment), late credits and AI caching.

-- Sheets: rush and submit time are locked per sheet when the customer submits, so a later change to the
-- job's rush flag never re-prices work already sent to the desk.
alter table public.sheets add column if not exists rush boolean not null default false;
alter table public.sheets add column if not exists submitted_at timestamptz;
create unique index if not exists sheets_set_page_uniq on public.sheets(set_id, page_index);
create index if not exists sheets_desk_idx on public.sheets(due_at)
  where trade_relevant and status in ('queued', 'in_progress');
create index if not exists sheets_supersedes_idx on public.sheets(supersedes_sheet_id);

-- Plan sets: hash of the text layer so the same PDF (the public sample) reuses the cached AI index,
-- and the storage path of the page text JSON when the browser uploaded it instead of posting it inline.
alter table public.plan_sets add column if not exists text_hash text;
alter table public.plan_sets add column if not exists text_path text;
create index if not exists plan_sets_text_hash_idx on public.plan_sets(text_hash);

-- Usage ledger: job and the unit price we recorded at delivery (for bill lines and late credits).
alter table public.usage_events add column if not exists job_id uuid references public.jobs(id) on delete set null;
alter table public.usage_events add column if not exists price_cents integer;
create index if not exists usage_ws_meter_time_idx on public.usage_events(workspace_id, meter, occurred_at);
create index if not exists usage_sheet_idx on public.usage_events(sheet_id);
create index if not exists usage_job_idx on public.usage_events(job_id);

-- Credits: which meter a late credit belongs to, and whether Stripe accepted it (so a retry can finish it).
alter table public.credits add column if not exists job_id uuid references public.jobs(id) on delete set null;
alter table public.credits add column if not exists meter text
  check (meter in ('sheets_taken_off', 'sheets_revised', 'rush_sheets'));
alter table public.credits add column if not exists stripe_status text
  check (stripe_status in ('pending', 'sent', 'failed'));
alter table public.credits add column if not exists error text;
create unique index if not exists credits_late_sheet_meter_uniq on public.credits(sheet_id, meter) where kind = 'late';
create index if not exists credits_job_idx on public.credits(job_id);

-- Workspaces: last Stripe setup error, shown on onboarding with a retry button.
alter table public.workspaces add column if not exists stripe_setup_error text;
