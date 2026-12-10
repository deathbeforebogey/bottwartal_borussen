-- 004 Check-in im Stadion und Treuepunkte.
--
-- checkins: Wer war bei welchem Spiel im Stadion. Gespeichert wird nur Mitglied, Spiel und
-- Uhrzeit; der Standort wird nur beim Einchecken geprüft und nie gespeichert.
-- points_ledger: Jeder Punkt ist eine eigene Buchung mit Grund (Check-in, Fahrt, Vergabe,
-- von Hand). Wie viele Punkte es wofür gibt, steht in settings unter 'points' und lässt
-- sich im Adminbereich ändern; der Punktestand ist immer die Summe der Buchungen.

create table if not exists public.checkins (
  game_id uuid not null references public.games(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- gps: Standort geprüft · manual: von Zuständigen eingetragen
  method text not null default 'gps' check (method in ('gps', 'manual')),
  created_at timestamptz not null default now(),
  primary key (game_id, user_id)
);

create table if not exists public.points_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- Saison im Format 2026/27; danach wird der Punktestand gefiltert.
  season text not null check (season ~ '^\d{4}/\d{2}$'),
  points integer not null check (points between -100 and 100),
  source text not null check (source in ('checkin', 'trip', 'ticket', 'event', 'manual')),
  -- Bezug (z. B. Spiel- oder Fahrt-ID). Automatische Buchungen gibt es pro Bezug nur einmal.
  source_ref text,
  reason text not null default '' check (char_length(reason) <= 200),
  created_by uuid,
  created_at timestamptz not null default now()
);

create unique index if not exists points_ledger_once_idx
on public.points_ledger (user_id, source, source_ref)
where source_ref is not null;

create index if not exists points_ledger_user_idx on public.points_ledger (user_id, season);

alter table public.checkins enable row level security;
alter table public.points_ledger enable row level security;

drop policy if exists "Members can read checkins" on public.checkins;
drop policy if exists "Members can read points" on public.points_ledger;

-- Alle sehen, wer heute im Stadion ist, und den Punktestand (Transparenz bei der Vergabe).
create policy "Members can read checkins" on public.checkins for select to authenticated using (true);
create policy "Members can read points" on public.points_ledger for select to authenticated using (true);

-- Startwerte für die Punkte-Regeln. Der Vorstand ändert sie im Adminbereich unter „Punkte“.
insert into public.settings (key, value)
values (
  'points',
  '{
    "checkin_home": 1,
    "checkin_away": 2,
    "trip": 2,
    "ticket_allocated": 0,
    "window": "season"
  }'::jsonb
)
on conflict (key) do nothing;

insert into public.schema_migrations (version) values ('004_checkins_points') on conflict (version) do nothing;
