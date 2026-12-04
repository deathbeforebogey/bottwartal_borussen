-- Mitgliedsanträge und Einladungslinks.
-- Im Supabase Dashboard unter "SQL Editor" einfügen und ausführen.
-- Ist auch in setup.sql enthalten; diese Datei reicht für bestehende Installationen.

-- Anträge von der Startseite ("Mitglied werden").
create table if not exists public.membership_requests (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 40),
  email text not null unique check (char_length(email) <= 254),
  message text not null default '' check (char_length(message) <= 1000),
  created_at timestamptz not null default now()
);

-- Einladungs- und Zurücksetzen-Links. Gespeichert wird nur ein Hash des Links.
create table if not exists public.account_links (
  token_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  purpose text not null check (purpose in ('invite', 'reset')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists account_links_user_id_idx on public.account_links (user_id);

-- Ohne Regeln ist nichts erlaubt: Beide Tabellen sind nur über den Server (Service Role) erreichbar.
alter table public.membership_requests enable row level security;
alter table public.account_links enable row level security;
