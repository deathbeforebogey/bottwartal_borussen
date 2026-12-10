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
