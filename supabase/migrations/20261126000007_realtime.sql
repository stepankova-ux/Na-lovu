-- Realtime: učitel vidí změny v čekárně okamžitě (RLS platí i pro Realtime,
-- takže hráči tato data nedostanou). Snapshoty ani klíče se přes Realtime nevydávají.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.competition_players;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
