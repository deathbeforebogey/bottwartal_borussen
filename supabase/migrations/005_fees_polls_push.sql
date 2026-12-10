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
