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
