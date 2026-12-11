-- Store the positioned text of each sheet page so AI takeoff assist can run later on the server.
alter table public.sheets add column if not exists page_text jsonb;
alter table public.workspaces add column if not exists last_seen_at timestamptz;
alter table public.workspaces add column if not exists demo boolean not null default true;
