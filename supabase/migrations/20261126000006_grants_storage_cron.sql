-- =====================================================================
-- NA LOVU – oprávnění k funkcím, úložiště obrázků, plánované úlohy
-- =====================================================================

-- Interní funkce: nikdo kromě vlastníka (volají je jen SECURITY DEFINER funkce)
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- Funkce dostupné přihlášeným uživatelům (učitel i anonymní hráč).
-- Každá si sama ověřuje roli, vlastnictví, členství a stav.
do $$
declare f text;
begin
  foreach f in array array[
    -- pomocné pro RLS
    'public.is_teacher()', 'public.app_now()', 'public._owns_competition(uuid)',
    -- učitel
    'public.default_settings(text)', 'public.normalize_settings(text, jsonb)',
    'public.save_question(jsonb)', 'public.duplicate_question(uuid)', 'public.bulk_update_questions(uuid[], jsonb)',
    'public.category_counts()', 'public.pool_preview(jsonb, text)', 'public.pool_questions(jsonb)',
    'public.quiz_config(uuid)', 'public.save_quiz(jsonb)', 'public.duplicate_quiz(uuid)',
    'public.publish_competition(uuid)', 'public.duplicate_competition(uuid)',
    'public.archive_competition(uuid, boolean)', 'public.publish_results(uuid, boolean)',
    'public.create_access_codes(uuid, text[])', 'public.grant_extra_attempts(uuid, integer)',
    'public.remove_player(uuid, boolean)', 'public.rename_player(uuid, text)',
    'public.start_live(uuid, integer)', 'public.end_competition(uuid)', 'public.test_quiz(uuid)',
    'public.competition_stats(uuid)', 'public.question_stats(uuid)', 'public.category_stats(uuid)',
    'public.import_questions(jsonb, text, jsonb)', 'public.backup_export()', 'public.backup_restore(jsonb)',
    'public.account_export()', 'public.create_demo_content()',
    -- hráč
    'public.join_competition(text, text, text)', 'public.competition_info(uuid)', 'public.set_ready(uuid, boolean)',
    'public.start_attempt(uuid)', 'public.attempt_state(uuid)', 'public.submit_answer(uuid, uuid, uuid, text)',
    'public.finalize_attempt(uuid)', 'public.leaderboard(uuid)', 'public.attempt_result(uuid)',
    'public.my_attempts(uuid)'
  ] loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- Plánované úlohy pouze pro service role (Edge Function) a pg_cron
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.finalize_expired() to service_role;
    grant execute on function public.cleanup_retention() to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Storage: veřejně čitelné obrázky, zápis jen učitel do vlastní složky
-- cesta: <owner_id>/<uuid>.<přípona>
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('media', 'media', true, 2097152, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
      on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

    execute $p$
      create policy "media_teacher_insert" on storage.objects for insert to authenticated
        with check (bucket_id = 'media' and public.is_teacher()
          and (storage.foldername(name))[1] = auth.uid()::text
          and lower(storage.extension(name)) in ('png', 'jpg', 'jpeg', 'webp', 'gif'))
    $p$;
    execute $p$
      create policy "media_teacher_update" on storage.objects for update to authenticated
        using (bucket_id = 'media' and public.is_teacher() and (storage.foldername(name))[1] = auth.uid()::text)
    $p$;
    execute $p$
      create policy "media_teacher_delete" on storage.objects for delete to authenticated
        using (bucket_id = 'media' and public.is_teacher() and (storage.foldername(name))[1] = auth.uid()::text)
    $p$;
    execute $p$
      create policy "media_teacher_select" on storage.objects for select to authenticated
        using (bucket_id = 'media' and public.is_teacher() and (storage.foldername(name))[1] = auth.uid()::text)
    $p$;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- pg_cron: finalizace pokusů bez aktivního klienta a úklid podle retence.
-- Pokud pg_cron není povolen, použijte Edge Function „scheduled-maintenance“
-- (viz README). Blok selže tiše, aby migrace prošla i bez pg_cron.
-- ---------------------------------------------------------------------
do $$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'pg_cron není k dispozici: %', sqlerrm;
  end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('na-lovu-finalize', '* * * * *', 'select public.finalize_expired()');
    perform cron.schedule('na-lovu-cleanup', '17 3 * * *', 'select public.cleanup_retention()');
  end if;
exception when others then
  raise notice 'Plánované úlohy nebyly vytvořeny: %', sqlerrm;
end $$;
