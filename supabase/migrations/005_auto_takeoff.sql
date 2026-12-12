-- 005_auto_takeoff: Claude Sonnet 5.5 takes off every submitted sheet automatically; a person reviews it before delivery.
--
-- New sheet status `review`: the AI takeoff is saved as quantities and the sheet waits for an estimator to proofread
-- and approve it. Approving is the existing delivery (the billable moment), so billing still happens only after a
-- person approves.
--
-- ai_status tracks the automatic run for this sheet row (one row = one sheet revision, so one run per revision):
--   null     not started (waiting for the render, or not submitted yet)
--   running  claimed by a server; ai_started_at says when (a run older than a few minutes is treated as stale)
--   done     quantities saved, sheet moved to `review`
--   failed   ai_error says why; the sheet stays queued so the desk can take it off by hand or retry

alter table public.sheets drop constraint if exists sheets_status_check;
alter table public.sheets add constraint sheets_status_check
  check (status in ('excluded', 'queued', 'in_progress', 'review', 'delivered', 'unchanged', 'credited'));

alter table public.sheets add column if not exists ai_status text check (ai_status in ('running', 'done', 'failed'));
alter table public.sheets add column if not exists ai_started_at timestamptz;
alter table public.sheets add column if not exists ai_finished_at timestamptz;
alter table public.sheets add column if not exists ai_error text;
alter table public.sheets add column if not exists ai_model text;
alter table public.sheets add column if not exists ai_attempts integer not null default 0;
-- Sheet-level facts of the run: wall height used and its basis, scale used, notes for the reviewer, timings.
alter table public.sheets add column if not exists ai_summary jsonb;

drop index if exists public.sheets_desk_idx;
create index if not exists sheets_desk_idx on public.sheets(due_at)
  where trade_relevant and status in ('queued', 'in_progress', 'review');
create index if not exists sheets_ai_status_idx on public.sheets(ai_status) where ai_status is not null;
