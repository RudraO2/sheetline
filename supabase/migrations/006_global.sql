-- 006_global: contractors anywhere outside India.
-- workspaces.currency (already in 001_core, default 'usd') is now one of the eight billing currencies; it is fixed once
-- the rate card is accepted (Stripe locks a customer's currency with the first subscription).
-- unit_system: imperial (US) or metric (everywhere else); the takeoff prompt, calculators and desk tools follow it.
update public.workspaces set currency = lower(currency) where currency <> lower(currency);
update public.workspaces set currency = 'usd' where currency not in ('usd', 'gbp', 'eur', 'aud', 'cad', 'aed', 'sgd', 'nzd');
alter table public.workspaces drop constraint if exists workspaces_currency_check;
alter table public.workspaces add constraint workspaces_currency_check
  check (currency in ('usd', 'gbp', 'eur', 'aud', 'cad', 'aed', 'sgd', 'nzd'));

alter table public.workspaces add column if not exists unit_system text not null default 'imperial';
alter table public.workspaces drop constraint if exists workspaces_unit_system_check;
alter table public.workspaces add constraint workspaces_unit_system_check check (unit_system in ('imperial', 'metric'));

-- Billing country is in address->>'country'; India is never accepted.
alter table public.workspaces drop constraint if exists workspaces_country_not_india;
alter table public.workspaces add constraint workspaces_country_not_india
  check (coalesce(upper(address->>'country'), '') <> 'IN');

-- Which demo persona created the workspace (us = Lone Star Drywall, uk = the Manchester plasterboard contractor).
alter table public.workspaces add column if not exists persona text;
