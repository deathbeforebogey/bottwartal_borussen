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
