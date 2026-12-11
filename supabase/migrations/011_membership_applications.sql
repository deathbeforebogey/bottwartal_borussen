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
