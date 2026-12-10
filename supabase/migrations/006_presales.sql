-- 006 Vorverkaufstermine des BVB und Push-Erinnerungen dazu.
-- Die Termine übernimmt die Automatik stündlich von bvb.de (utils/presale.js).

create table if not exists public.presales (
  key text primary key check (char_length(key) <= 200),
  opponent text not null check (char_length(opponent) <= 80),
  -- true = Heimspiel, false = auswärts, null = unbekannt
  bvb_home boolean,
  competition text not null default '' check (char_length(competition) <= 60),
  match_label text not null default '' check (char_length(match_label) <= 60),
  kickoff timestamptz,
  -- members = Mitglieder-Vorverkauf, public = freier Vorverkauf, other = sonstige Phase
  phase text not null check (phase in ('members', 'public', 'other')),
  phase_label text not null default '' check (char_length(phase_label) <= 60),
  starts_at timestamptz not null,
  -- false: Der BVB nennt nur den Tag, keine Uhrzeit (dann keine Minuten-Erinnerung).
  has_time boolean not null default true,
  info text not null default '' check (char_length(info) <= 120),
  updated_at timestamptz not null default now()
);

create index if not exists presales_starts_idx on public.presales (starts_at);

alter table public.presales enable row level security;
-- Nur über den Server.

-- Einstellungen je Mitglied für die Vorverkaufs-Erinnerungen.
alter table public.member_details
  add column if not exists presale_push jsonb not null
  default '{"enabled": true, "before15": true, "before2": true, "members": true, "public": true, "home": true, "away": true}'::jsonb;

insert into public.schema_migrations (version) values ('006_presales') on conflict (version) do nothing;
