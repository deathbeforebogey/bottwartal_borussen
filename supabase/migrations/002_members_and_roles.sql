-- 002 Mitglieder, Aufgaben und echte Zeitpunkte für Termine.
--
-- * member_events bekommt starts_at (Datum + Uhrzeit, Zeitzone Europe/Berlin). Die alten
--   Textspalten (day, month, event_time) füllt ein Trigger weiter, damit ein noch laufender
--   alter Server (z. B. Render) parallel funktioniert.
-- * profiles.functions: Aufgaben im Verein (Vorstand, Ticketwart, Fahrtenwart, Kassenwart).
--   Admin bleibt die technische Rolle in app_metadata.
-- * member_details: Angaben, die nur das Mitglied selbst und die Zuständigen sehen.
-- * settings: Einstellungen, die der Vorstand im Adminbereich ändert (z. B. Punkte-Regeln).

-- --- Termine: echter Zeitpunkt ---------------------------------------------------------
alter table public.member_events add column if not exists starts_at timestamptz;
alter table public.member_events add column if not exists location text not null default '';

create or replace function public.member_events_fill()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parts text[];
  local_time time;
  local_ts timestamp;
begin
  -- Alter Server ändert nur Datum/Uhrzeit-Text: starts_at neu berechnen.
  if tg_op = 'UPDATE'
     and new.starts_at is not distinct from old.starts_at
     and (new.event_date is distinct from old.event_date or new.event_time is distinct from old.event_time) then
    new.starts_at := null;
  end if;

  if new.starts_at is null and new.event_date is not null then
    parts := regexp_match(coalesce(new.event_time, ''), '(\d{1,2})[:.](\d{2})');
    local_time := case
      when parts is null then time '19:00'
      else make_time(least(parts[1]::int, 23), least(parts[2]::int, 59), 0)
    end;
    new.starts_at := (new.event_date + local_time) at time zone 'Europe/Berlin';
  end if;

  if new.starts_at is not null then
    local_ts := new.starts_at at time zone 'Europe/Berlin';
    new.event_date := local_ts::date;
    new.day := to_char(local_ts, 'FMDD');
    new.month := (array['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'])[extract(month from local_ts)::int];
    new.event_time := to_char(local_ts, 'HH24:MI') || ' Uhr';
  end if;

  return new;
end;
$$;

drop trigger if exists member_events_fill on public.member_events;
create trigger member_events_fill
before insert or update on public.member_events
for each row execute function public.member_events_fill();

-- Bestehende Termine nachtragen (der Trigger berechnet starts_at).
update public.member_events set event_date = event_date where starts_at is null;

create index if not exists member_events_starts_at_idx on public.member_events (starts_at);

-- --- Zusagen: Namen kommen aus profiles ------------------------------------------------
-- Der kopierte Anzeigename wird nicht mehr gebraucht; die Spalte bleibt für alte Server.
alter table public.event_rsvps alter column display_name set default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'event_rsvps_profile_fkey') then
    alter table public.event_rsvps
      add constraint event_rsvps_profile_fkey foreign key (user_id) references public.profiles(id) on delete cascade;
  end if;
end;
$$;

-- --- Aufgaben im Verein ----------------------------------------------------------------
alter table public.profiles add column if not exists functions text[] not null default '{}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_functions_check') then
    alter table public.profiles
      add constraint profiles_functions_check
      check (functions <@ array['vorstand', 'ticketwart', 'fahrtenwart', 'kassenwart']::text[]);
  end if;
end;
$$;

-- Mitglieder dürfen weiterhin nur ihren Anzeigenamen ändern (siehe 001), nicht ihre Aufgaben.

-- --- Persönliche Angaben (nur selbst + Zuständige über den Server) --------------------
create table if not exists public.member_details (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  bvb_member_number text not null default '' check (char_length(bvb_member_number) <= 20),
  phone text not null default '' check (char_length(phone) <= 30),
  emergency_contact text not null default '' check (char_length(emergency_contact) <= 120),
  has_season_ticket boolean not null default false,
  email_notifications boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.member_details enable row level security;

drop policy if exists "Members can read own details" on public.member_details;
drop policy if exists "Members can add own details" on public.member_details;
drop policy if exists "Members can change own details" on public.member_details;

create policy "Members can read own details"
on public.member_details for select to authenticated using (user_id = auth.uid());

create policy "Members can add own details"
on public.member_details for insert to authenticated with check (user_id = auth.uid());

create policy "Members can change own details"
on public.member_details for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());

-- --- Einstellungen ---------------------------------------------------------------------
create table if not exists public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.settings enable row level security;

drop policy if exists "Members can read settings" on public.settings;
create policy "Members can read settings"
on public.settings for select to authenticated using (true);

insert into public.schema_migrations (version) values ('002_members_and_roles') on conflict (version) do nothing;
