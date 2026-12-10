-- 008 Vorerst eine Karte pro Mitglied: neue Vergaberunden starten mit max_per_member = 1.
-- Bestehende Runden bleiben unverändert; der Vorstand kann den Wert pro Runde weiter erhöhen.

alter table public.ticket_rounds alter column max_per_member set default 1;

insert into public.schema_migrations (version) values ('008_one_ticket_default') on conflict (version) do nothing;
