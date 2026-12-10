-- 007 Für den kostenlosen Cloudflare-Plan: Login-Sperre und Push-Versand über die Datenbank.
-- Cloudflare erlaubt pro Aufruf nur 50 Anfragen nach außen und in KV nur 1.000 Schreibvorgänge
-- am Tag. Deshalb zählt die Login-Sperre hier statt in KV, und Pushs gehen über eine
-- Warteschlange, die der Cron jede Minute in Portionen abarbeitet.

-- Fehlversuche je Schlüssel (Login, Passwort ändern, Aufnahmeanträge). Abgelaufene Einträge
-- räumt die Automatik weg.
create table if not exists public.rate_limits (
  key text primary key check (char_length(key) <= 400),
  count integer not null default 0,
  expires_at timestamptz not null
);

create index if not exists rate_limits_expires_idx on public.rate_limits (expires_at);

alter table public.rate_limits enable row level security;
-- Nur über den Server.

-- Ausstehende Pushs. expires_at: danach lohnt sich die Zustellung nicht mehr (z. B. Erinnerung
-- vor einem Vorverkaufsstart, der schon vorbei ist).
create table if not exists public.push_queue (
  id bigint generated always as identity primary key,
  endpoint text not null check (char_length(endpoint) <= 1000),
  urgency text not null default 'normal' check (urgency in ('very-low', 'low', 'normal', 'high')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists push_queue_expires_idx on public.push_queue (expires_at);

alter table public.push_queue enable row level security;
-- Nur über den Server.

insert into public.schema_migrations (version) values ('007_free_plan_limits') on conflict (version) do nothing;
