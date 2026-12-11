-- 004_ai_cache: AI answers for a plan set, keyed by a hash of its text layer, kept apart from any workspace.
-- plan_sets.ai_index was the only cache, and it disappears when a demo workspace is reset or deleted, so every
-- visitor who used the public sample waited for the AI again and could get a different sheet index.
-- version: bump AI_CACHE_VERSION in src/lib/db/sets.ts when the prompts change, so old answers are not reused.

create table if not exists public.ai_cache (
  text_hash text not null,
  kind text not null check (kind in ('base', 'addendum')),
  version integer not null default 1,
  entries jsonb,                 -- SheetIndexEntry[] from aiSheetIndex (one per page)
  narrative jsonb,               -- AddendumParse from aiAddendumParse (addenda only)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (text_hash, kind, version)
);

alter table public.ai_cache enable row level security;

drop trigger if exists ai_cache_touch on public.ai_cache;
create trigger ai_cache_touch before update on public.ai_cache for each row execute function public.touch_updated_at();
