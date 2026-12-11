-- Komplettes Datenbank-Setup für die Bottwartal Borussen.
-- NICHT VON HAND ÄNDERN: entsteht mit "npm run db:bundle" aus supabase/migrations/.
-- Im Supabase Dashboard unter "SQL Editor" einfügen und ausführen.
-- Kann gefahrlos mehrfach ausgeführt werden: Bestehende Daten bleiben erhalten.
-- Enthält: 001_base.sql, 002_members_and_roles.sql, 003_games_tickets_trips.sql, 004_checkins_points.sql, 005_fees_polls_push.sql, 006_presales.sql, 007_free_plan_limits.sql, 008_one_ticket_default.sql, 009_club_membership.sql, 010_atomic_rate_limits.sql, 011_membership_applications.sql

-- ============================================================
-- 001_base.sql
-- ============================================================

-- 001 Grundgerüst: Termine, Texte, Artikel, Startseiten-Blöcke, Zusagen, Protokoll,
-- Profile, Mitgliedsanträge und Einladungslinks.
-- Entspricht dem bisherigen setup.sql (Stand Dezember 2026) und ist mehrfach ausführbar.

-- Welche Migrationen schon gelaufen sind (siehe supabase/README.md).
create table if not exists public.schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);

alter table public.schema_migrations enable row level security;


-- Interne Termine (nur für eingeloggte Mitglieder sichtbar)
create table if not exists public.member_events (
  id uuid primary key default gen_random_uuid(),
  event_date date not null,
  day text not null,
  month text not null,
  event_time text not null,
  title text not null,
  description text not null,
  created_at timestamptz not null default now()
);

-- Bearbeitbare Texte der Startseite
create table if not exists public.site_content (
  key text primary key,
  label text not null,
  value text not null,
  updated_at timestamptz not null default now()
);

-- Meldungen / Artikel
create table if not exists public.articles (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  excerpt text not null,
  body text not null,
  published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Zusätzliche Blöcke auf der Startseite (Builder)
create table if not exists public.site_sections (
  id uuid primary key default gen_random_uuid(),
  sort_order integer not null default 100,
  type text not null default 'highlight',
  eyebrow text not null default '',
  title text not null,
  body text not null default '',
  button_label text not null default '',
  button_url text not null default '',
  visible boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Zu-/Absagen der Mitglieder zu Terminen
create table if not exists public.event_rsvps (
  event_id uuid not null references public.member_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  status text not null check (status in ('yes', 'maybe', 'no')),
  comment text not null default '' check (char_length(comment) <= 300),
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

-- Protokoll aller Änderungen im Adminbereich (nur über den Server lesbar)
create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_id uuid,
  actor_email text,
  action text not null,
  target_type text not null,
  target_id text,
  target_label text not null default '',
  details jsonb not null default '{}'::jsonb
);

create index if not exists admin_audit_log_created_at_idx on public.admin_audit_log (created_at desc);

-- Row Level Security: ohne passende Regel ist nichts erlaubt.
-- Schreiben in Termine, Texte, Artikel, Blöcke und Protokoll geht nur über den Server (Service Role).
alter table public.member_events enable row level security;
alter table public.site_content enable row level security;
alter table public.articles enable row level security;
alter table public.site_sections enable row level security;
alter table public.event_rsvps enable row level security;
alter table public.admin_audit_log enable row level security;

drop policy if exists "Members can read member events" on public.member_events;
drop policy if exists "Anyone can read site content" on public.site_content;
drop policy if exists "Anyone can read published articles" on public.articles;
drop policy if exists "Anyone can read visible site sections" on public.site_sections;
drop policy if exists "Members can read rsvps" on public.event_rsvps;
drop policy if exists "Members can add own rsvp" on public.event_rsvps;
drop policy if exists "Members can change own rsvp" on public.event_rsvps;
drop policy if exists "Members can remove own rsvp" on public.event_rsvps;

create policy "Members can read member events"
on public.member_events for select to authenticated using (true);

create policy "Anyone can read site content"
on public.site_content for select to anon, authenticated using (true);

create policy "Anyone can read published articles"
on public.articles for select to anon, authenticated using (published = true);

create policy "Anyone can read visible site sections"
on public.site_sections for select to anon, authenticated using (visible = true);

-- Alle Mitglieder sehen, wer kommt; schreiben darf jedes Mitglied nur seine eigene Antwort.
create policy "Members can read rsvps"
on public.event_rsvps for select to authenticated using (true);

create policy "Members can add own rsvp"
on public.event_rsvps for insert to authenticated with check (user_id = auth.uid());

create policy "Members can change own rsvp"
on public.event_rsvps for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "Members can remove own rsvp"
on public.event_rsvps for delete to authenticated using (user_id = auth.uid());

-- Profile für Mitgliederliste und Profilseite: nur Anzeigename und Beitrittsdatum,
-- keine E-Mail-Adressen. Mitglieder sehen alle Profile, ändern aber nur ihr eigenes.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Members can read profiles" on public.profiles;
drop policy if exists "Members can change own profile" on public.profiles;

create policy "Members can read profiles"
on public.profiles for select to authenticated using (true);

-- Nur der Anzeigename darf geändert werden; id und Beitrittsdatum bleiben fest.
create policy "Members can change own profile"
on public.profiles for update to authenticated
using (id = auth.uid()) with check (id = auth.uid());

revoke update on public.profiles from authenticated;
grant update (display_name, updated_at) on public.profiles to authenticated;

-- Neue Konten bekommen automatisch ein Profil.
create or replace function public.handle_new_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, created_at)
  values (
    new.id,
    left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(new.email, '@', 1)), 60),
    new.created_at
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_member();

-- Bestehende Konten nachtragen.
insert into public.profiles (id, display_name, created_at)
select
  id,
  left(coalesce(nullif(trim(raw_user_meta_data ->> 'display_name'), ''), split_part(email, '@', 1)), 60),
  created_at
from auth.users
on conflict (id) do nothing;

-- Mitgliedsanträge und Einladungslinks (siehe auch membership-requests.sql)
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

-- Standardtexte der Startseite (entsprechen dem Text in index.html)
insert into public.site_content (key, label, value)
values
  ('hero_eyebrow', 'Hero Unterzeile', 'Offizieller BVB-Fanclub aus dem Bottwartal'),
  ('hero_title_top', 'Hero Titel Zeile 1', 'Bottwartal'),
  ('hero_title_bottom', 'Hero Titel Zeile 2', 'Borussen'),
  ('hero_lead', 'Hero Beschreibung', 'Unser Zuhause ist das Bottwartal. Unser Verein ist Borussia Dortmund. Hier findest du unsere Treffpunkte, Termine und gemeinsamen Fahrten.'),
  ('fanclub_title', 'Fanclub Überschrift', 'Bottwartal Borussen')
on conflict (key) do nothing;

insert into public.schema_migrations (version) values ('001_base') on conflict (version) do nothing;

-- ============================================================
-- 002_members_and_roles.sql
-- ============================================================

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

-- ============================================================
-- 003_games_tickets_trips.sql
-- ============================================================

-- 003 Spiele, interne Ticketvergabe, Ausfahrten und Protokoll der automatischen Mails.
--
-- Geschrieben wird hier nur über den Server (Service Role). Mitglieder lesen über RLS.
-- Plätze und Nachrücken laufen in Datenbank-Funktionen mit Sperre, damit zwei gleichzeitige
-- Anmeldungen nie mehr Plätze vergeben, als da sind.

-- --- Spiele (aus OpenLigaDB übernommen oder von Hand angelegt) -------------------------
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  openliga_id integer unique,
  kickoff timestamptz not null,
  home text not null check (char_length(home) between 1 and 60),
  away text not null check (char_length(away) between 1 and 60),
  bvb_home boolean not null default true,
  competition text not null default '',
  venue text not null default '',
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  -- Spezialspiele (Derby, Finale …): höchstens eine Karte pro Mitglied.
  is_special boolean not null default false,
  special_label text not null default '' check (char_length(special_label) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists games_kickoff_idx on public.games (kickoff);

-- --- Ticketvergabe -------------------------------------------------------------------------
create table if not exists public.ticket_rounds (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  quota integer not null check (quota between 1 and 500),
  max_per_member integer not null default 2 check (max_per_member between 1 and 10),
  deadline timestamptz not null,
  -- open: Anträge möglich · allocated: vergeben, Warteliste läuft · closed: abgeschlossen
  status text not null default 'open' check (status in ('open', 'allocated', 'closed')),
  notify_members boolean not null default true,
  notes text not null default '' check (char_length(notes) <= 1000),
  allocated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ticket_rounds_deadline_idx on public.ticket_rounds (status, deadline);

create table if not exists public.ticket_requests (
  round_id uuid not null references public.ticket_rounds(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  quantity integer not null default 1 check (quantity between 1 and 10),
  -- requested: beantragt · allocated: Karte(n) bekommen · waitlist: Warteliste · cancelled: zurückgegeben
  status text not null default 'requested' check (status in ('requested', 'allocated', 'waitlist', 'cancelled')),
  waitlist_position integer,
  -- Punktestand und Losnummer zum Zeitpunkt der Vergabe (nachvollziehbar, falls jemand fragt).
  priority_points integer,
  lottery_key double precision,
  comment text not null default '' check (char_length(comment) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (round_id, user_id)
);

-- --- Ausfahrten -----------------------------------------------------------------------------
create table if not exists public.trips (
  id uuid primary key default gen_random_uuid(),
  game_id uuid references public.games(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  departure_at timestamptz not null,
  deadline timestamptz not null,
  seats integer not null check (seats between 1 and 500),
  price_cents integer not null default 0 check (price_cents between 0 and 100000),
  -- Zustiegspunkte, z. B. {"Beilstein, Marktplatz 6:00", "Großbottwar, Bahnhof 6:15"}
  stops text[] not null default '{}',
  notes text not null default '' check (char_length(notes) <= 2000),
  -- open: Anmeldung möglich · closed: Anmeldeschluss vorbei · done: Fahrt vorbei, Punkte vergeben
  status text not null default 'open' check (status in ('open', 'closed', 'done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists trips_departure_idx on public.trips (departure_at);

create table if not exists public.trip_signups (
  trip_id uuid not null references public.trips(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  stop text not null default '' check (char_length(stop) <= 120),
  seats integer not null default 1 check (seats between 1 and 4),
  status text not null default 'registered' check (status in ('registered', 'waitlist', 'cancelled')),
  -- Reihenfolge der Warteliste: wann jemand angefragt hat.
  queued_at timestamptz not null default now(),
  paid boolean not null default false,
  attended boolean,
  comment text not null default '' check (char_length(comment) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);

-- --- Automatische Mails: jede Mail höchstens einmal ----------------------------------------
create table if not exists public.mail_log (
  id bigint generated always as identity primary key,
  kind text not null,
  ref text not null,
  recipients integer not null default 0,
  sent_at timestamptz not null default now(),
  unique (kind, ref)
);

-- --- Zugriff -----------------------------------------------------------------------------------
alter table public.games enable row level security;
alter table public.ticket_rounds enable row level security;
alter table public.ticket_requests enable row level security;
alter table public.trips enable row level security;
alter table public.trip_signups enable row level security;
alter table public.mail_log enable row level security;

drop policy if exists "Members can read games" on public.games;
drop policy if exists "Members can read ticket rounds" on public.ticket_rounds;
drop policy if exists "Members can read ticket requests" on public.ticket_requests;
drop policy if exists "Members can read trips" on public.trips;
drop policy if exists "Members can read trip signups" on public.trip_signups;

create policy "Members can read games" on public.games for select to authenticated using (true);
create policy "Members can read ticket rounds" on public.ticket_rounds for select to authenticated using (true);
-- Transparenz: Alle sehen, wer Karten beantragt und bekommen hat.
create policy "Members can read ticket requests" on public.ticket_requests for select to authenticated using (true);
create policy "Members can read trips" on public.trips for select to authenticated using (true);
create policy "Members can read trip signups" on public.trip_signups for select to authenticated using (true);

-- --- Nachrücken bei Tickets ---------------------------------------------------------------
-- Vergibt freie Karten an die Warteliste (Reihenfolge waitlist_position). Passt eine Anfrage
-- nicht mehr ganz hinein, kommt die nächste kleinere dran. Gibt die Nachgerückten zurück.
create or replace function public.ticket_promote(p_round uuid)
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  round_row public.ticket_rounds;
  used integer;
  candidate record;
begin
  select * into round_row from public.ticket_rounds where id = p_round for update;

  if not found or round_row.status <> 'allocated' then
    return;
  end if;

  select coalesce(sum(quantity), 0) into used
  from public.ticket_requests
  where round_id = p_round and status = 'allocated';

  for candidate in
    select user_id, quantity
    from public.ticket_requests
    where round_id = p_round and status = 'waitlist'
    order by waitlist_position nulls last, created_at
  loop
    exit when used >= round_row.quota;

    if used + candidate.quantity <= round_row.quota then
      update public.ticket_requests
      set status = 'allocated', waitlist_position = null, updated_at = now()
      where round_id = p_round and user_id = candidate.user_id;
      used := used + candidate.quantity;
      return next candidate.user_id;
    end if;
  end loop;
end;
$$;

-- Karte zurückgeben bzw. Antrag zurückziehen; danach rückt die Warteliste nach.
create or replace function public.ticket_cancel(p_round uuid, p_user uuid)
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  round_row public.ticket_rounds;
begin
  select * into round_row from public.ticket_rounds where id = p_round for update;

  if not found then
    raise exception 'round_not_found';
  end if;

  if round_row.status = 'open' then
    delete from public.ticket_requests where round_id = p_round and user_id = p_user;
    return;
  end if;

  update public.ticket_requests
  set status = 'cancelled', waitlist_position = null, updated_at = now()
  where round_id = p_round and user_id = p_user and status in ('allocated', 'waitlist', 'requested');

  return query select * from public.ticket_promote(p_round);
end;
$$;

-- --- Plätze bei Ausfahrten -----------------------------------------------------------------
-- Freie Plätze an die Warteliste (wer zuerst gefragt hat). Gibt die Nachgerückten zurück.
create or replace function public.trip_promote(p_trip uuid)
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  trip_row public.trips;
  used integer;
  candidate record;
begin
  select * into trip_row from public.trips where id = p_trip for update;

  if not found or trip_row.status = 'done' then
    return;
  end if;

  select coalesce(sum(seats), 0) into used
  from public.trip_signups
  where trip_id = p_trip and status = 'registered';

  for candidate in
    select user_id, seats
    from public.trip_signups
    where trip_id = p_trip and status = 'waitlist'
    order by queued_at
  loop
    exit when used >= trip_row.seats;

    if used + candidate.seats <= trip_row.seats then
      update public.trip_signups
      set status = 'registered', updated_at = now()
      where trip_id = p_trip and user_id = candidate.user_id;
      used := used + candidate.seats;
      return next candidate.user_id;
    end if;
  end loop;
end;
$$;

-- Anmelden oder Anmeldung ändern. Liefert 'registered' oder 'waitlist'.
create or replace function public.trip_join(p_trip uuid, p_user uuid, p_stop text, p_seats integer, p_comment text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  trip_row public.trips;
  existing public.trip_signups;
  used integer;
  next_status text;
  result text;
begin
  select * into trip_row from public.trips where id = p_trip for update;

  if not found then
    raise exception 'trip_not_found';
  end if;

  select * into existing from public.trip_signups where trip_id = p_trip and user_id = p_user;

  -- Nach Anmeldeschluss dürfen Angemeldete nur noch Zustieg und Hinweis ändern.
  if trip_row.status <> 'open' or now() > trip_row.deadline then
    if existing.status = 'registered' and p_seats <= existing.seats then
      update public.trip_signups
      set stop = p_stop, seats = p_seats, comment = p_comment, updated_at = now()
      where trip_id = p_trip and user_id = p_user;
      return 'registered';
    end if;
    raise exception 'trip_closed';
  end if;

  select coalesce(sum(seats), 0) into used
  from public.trip_signups
  where trip_id = p_trip and status = 'registered' and user_id <> p_user;

  -- Neue Anfragen stellen sich hinten an; trip_promote vergibt danach freie Plätze in
  -- derselben Reihenfolge wie beim Nachrücken.
  if existing.status = 'registered' then
    if used + p_seats > trip_row.seats then
      raise exception 'not_enough_seats';
    end if;
    next_status := 'registered';
  else
    next_status := 'waitlist';
  end if;

  insert into public.trip_signups (trip_id, user_id, stop, seats, status, comment, queued_at)
  values (p_trip, p_user, p_stop, p_seats, next_status, p_comment, now())
  on conflict (trip_id, user_id) do update
  set stop = excluded.stop,
      seats = excluded.seats,
      comment = excluded.comment,
      status = next_status,
      -- Wer schon auf der Warteliste steht, behält seinen Platz in der Reihe.
      queued_at = case
        when public.trip_signups.status in ('registered', 'waitlist') then public.trip_signups.queued_at
        else now()
      end,
      updated_at = now();

  perform public.trip_promote(p_trip);
  select status into result from public.trip_signups where trip_id = p_trip and user_id = p_user;
  return result;
end;
$$;

create or replace function public.trip_leave(p_trip uuid, p_user uuid)
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.trips where id = p_trip for update;

  update public.trip_signups
  set status = 'cancelled', updated_at = now()
  where trip_id = p_trip and user_id = p_user and status <> 'cancelled';

  return query select * from public.trip_promote(p_trip);
end;
$$;

-- Nur der Server (Service Role) darf diese Funktionen aufrufen.
revoke all on function public.ticket_promote(uuid) from public, anon, authenticated;
revoke all on function public.ticket_cancel(uuid, uuid) from public, anon, authenticated;
revoke all on function public.trip_promote(uuid) from public, anon, authenticated;
revoke all on function public.trip_join(uuid, uuid, text, integer, text) from public, anon, authenticated;
revoke all on function public.trip_leave(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ticket_promote(uuid) to service_role;
grant execute on function public.ticket_cancel(uuid, uuid) to service_role;
grant execute on function public.trip_promote(uuid) to service_role;
grant execute on function public.trip_join(uuid, uuid, text, integer, text) to service_role;
grant execute on function public.trip_leave(uuid, uuid) to service_role;

insert into public.schema_migrations (version) values ('003_games_tickets_trips') on conflict (version) do nothing;

-- ============================================================
-- 004_checkins_points.sql
-- ============================================================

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

-- ============================================================
-- 005_fees_polls_push.sql
-- ============================================================

-- 005 Mitgliedsbeiträge, Abstimmungen und Push-Benachrichtigungen.

-- --- Beiträge: wer hat für welche Saison bezahlt -------------------------------------------
create table if not exists public.fee_payments (
  user_id uuid not null references public.profiles(id) on delete cascade,
  season text not null check (season ~ '^\d{4}/\d{2}$'),
  amount_cents integer not null default 0 check (amount_cents between 0 and 100000),
  paid_at date not null default current_date,
  note text not null default '' check (char_length(note) <= 200),
  recorded_by uuid,
  created_at timestamptz not null default now(),
  primary key (user_id, season)
);

alter table public.fee_payments enable row level security;

drop policy if exists "Members can read own fees" on public.fee_payments;
-- Beiträge sieht jedes Mitglied nur für sich; die Kasse sieht alles über den Server.
create policy "Members can read own fees" on public.fee_payments for select to authenticated using (user_id = auth.uid());

insert into public.settings (key, value)
values ('fees', '{"amount_cents": 0, "due": ""}'::jsonb)
on conflict (key) do nothing;

-- --- Abstimmungen -------------------------------------------------------------------------
create table if not exists public.polls (
  id uuid primary key default gen_random_uuid(),
  question text not null check (char_length(question) between 3 and 200),
  description text not null default '' check (char_length(description) <= 1000),
  options text[] not null check (cardinality(options) between 2 and 12),
  multiple boolean not null default false,
  -- Geheime Abstimmung: Ergebnisse ohne Namen.
  anonymous boolean not null default false,
  closes_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.poll_votes (
  poll_id uuid not null references public.polls(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  option_index integer not null check (option_index between 0 and 11),
  created_at timestamptz not null default now(),
  primary key (poll_id, user_id, option_index)
);

alter table public.polls enable row level security;
alter table public.poll_votes enable row level security;

drop policy if exists "Members can read polls" on public.polls;
create policy "Members can read polls" on public.polls for select to authenticated using (true);
-- Stimmen lesen und schreiben nur über den Server (geheime Abstimmungen bleiben geheim).

-- --- Push-Benachrichtigungen ------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  endpoint text primary key check (char_length(endpoint) <= 1000),
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Inhalt der Benachrichtigungen. Der Push selbst ist leer; das Handy holt sich hier den Text.
create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) <= 120),
  body text not null default '' check (char_length(body) <= 300),
  url text not null default '/members.html' check (url ~ '^/'),
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

alter table public.push_subscriptions enable row level security;
alter table public.notifications enable row level security;
-- Beide nur über den Server.

insert into public.schema_migrations (version) values ('005_fees_polls_push') on conflict (version) do nothing;

-- ============================================================
-- 006_presales.sql
-- ============================================================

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

-- ============================================================
-- 007_free_plan_limits.sql
-- ============================================================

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

-- ============================================================
-- 008_one_ticket_default.sql
-- ============================================================

-- 008 Vorerst eine Karte pro Mitglied: neue Vergaberunden starten mit max_per_member = 1.
-- Bestehende Runden bleiben unverändert; der Vorstand kann den Wert pro Runde weiter erhöhen.

alter table public.ticket_rounds alter column max_per_member set default 1;

insert into public.schema_migrations (version) values ('008_one_ticket_default') on conflict (version) do nothing;

-- ============================================================
-- 009_club_membership.sql
-- ============================================================

-- 009 Fanclub-Mitgliedschaft im Profil: Beitrittsjahr und Gründungsmitglied.
-- Beides trägt das Mitglied selbst im Profil ein. Aufgaben (Vorstand …) bleiben beim Admin.

alter table public.profiles add column if not exists club_since smallint;
alter table public.profiles add column if not exists founding_member boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_club_since_check') then
    alter table public.profiles
      add constraint profiles_club_since_check check (club_since is null or club_since between 1900 and 2100);
  end if;
end;
$$;

-- Mitglieder dürfen Name, Beitrittsjahr und Gründungsmitglied ändern, nicht ihre Aufgaben.
grant update (display_name, updated_at, club_since, founding_member) on public.profiles to authenticated;

insert into public.schema_migrations (version) values ('009_club_membership') on conflict (version) do nothing;

-- ============================================================
-- 010_atomic_rate_limits.sql
-- ============================================================

-- 010 Login-Sperre ohne Lücke: Zählen und Prüfen in einem Schritt.
-- Bisher hat der Server den Zähler gelesen und danach neu geschrieben. Viele gleichzeitige
-- Anfragen lasen dabei alle denselben Stand und wurden zusammen nur einmal gezählt.
-- rate_limit_add erhöht (oder senkt) den Zähler in einer Anweisung und gibt den neuen Stand
-- zurück. Ist das Zeitfenster abgelaufen, beginnt die Zählung neu.

create or replace function public.rate_limit_add(p_key text, p_delta integer, p_window_seconds integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  result integer;
begin
  insert into public.rate_limits as r (key, count, expires_at)
  values (p_key, greatest(p_delta, 0), now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update
  set count = case when r.expires_at <= now() then greatest(p_delta, 0) else greatest(r.count + p_delta, 0) end,
      expires_at = case when r.expires_at <= now() then now() + make_interval(secs => p_window_seconds) else r.expires_at end
  returning count into result;

  return result;
end;
$$;

-- Nur der Server (Service Role) darf zählen.
revoke all on function public.rate_limit_add(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_add(text, integer, integer) to service_role;

insert into public.schema_migrations (version) values ('010_atomic_rate_limits') on conflict (version) do nothing;

-- ============================================================
-- 011_membership_applications.sql
-- ============================================================

-- 011 Aufnahmeanträge: digitaler Ersatz für den Papierantrag.
-- Ein Admin legt den Antrag an und schickt der Person einen persönlichen Link (nur der
-- SHA-256-Hash steht hier). Die Person füllt aus und unterschreibt, danach unterschreibt
-- der Vorstand. Der Server erzeugt daraus das PDF für den BVB.
-- Ohne RLS-Regeln ist nichts erlaubt: Die Tabelle ist nur über den Server (Service Role) erreichbar.

create table if not exists public.membership_applications (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'invited' check (status in ('invited', 'submitted', 'completed')),
  -- Link für die Person; wird nach dem Absenden gelöscht.
  token_hash text unique,
  expires_at timestamptz,
  -- Wem der Link geschickt wurde (Angaben des Admins).
  invited_name text not null check (char_length(invited_name) between 1 and 80),
  invited_email text not null default '' check (char_length(invited_email) <= 254),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- Angaben aus dem Antrag.
  last_name text check (char_length(last_name) <= 80),
  first_name text check (char_length(first_name) <= 80),
  street text check (char_length(street) <= 120),
  postal_code text check (char_length(postal_code) <= 10),
  city text check (char_length(city) <= 80),
  applicant_email text check (char_length(applicant_email) <= 254),
  phone text check (char_length(phone) <= 40),
  applicant_signature text check (char_length(applicant_signature) <= 120000),
  applicant_signed_on date,
  submitted_at timestamptz,
  -- Gegenzeichnung durch den Vorstand.
  board_signature text check (char_length(board_signature) <= 120000),
  board_signed_on date,
  board_signed_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  account_created_at timestamptz
);

alter table public.membership_applications enable row level security;
revoke all on public.membership_applications from anon, authenticated;

insert into public.schema_migrations (version) values ('011_membership_applications') on conflict (version) do nothing;
