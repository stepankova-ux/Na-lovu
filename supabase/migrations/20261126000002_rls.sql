-- =====================================================================
-- NA LOVU – Row Level Security a oprávnění
-- Učitel (přihlášený neanonymní uživatel) vidí pouze svá data.
-- Anonymní hráč nemá přímý přístup k žádné tabulce; vše jde přes
-- serverové funkce (SECURITY DEFINER), které ověřují identitu a stav.
-- =====================================================================

-- Výchozí stav: nikdo nic.
revoke all on all tables in schema public from anon, authenticated, public;
revoke all on all functions in schema public from anon, authenticated, public;
alter default privileges in schema public revoke all on tables from anon, authenticated, public;
alter default privileges in schema public revoke execute on functions from anon, authenticated, public;

-- Pomocné funkce pro politiky
grant execute on function public.is_teacher() to authenticated;
grant execute on function public.app_now() to authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','subjects','categories','tags','questions','question_options',
    'question_categories','question_tags','quiz_themes','quizzes','quiz_categories',
    'competitions','competition_questions','competition_cycles','competition_access_codes',
    'competition_players','attempts','attempt_questions','attempt_answers',
    'time_transactions','rate_limits'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Profil
-- ---------------------------------------------------------------------
grant select, update on public.profiles to authenticated;
create policy profiles_self_select on public.profiles for select to authenticated
  using (id = auth.uid() and public.is_teacher());
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = auth.uid() and public.is_teacher())
  with check (id = auth.uid());

-- ---------------------------------------------------------------------
-- Tabulky s owner_id – plná správa vlastních dat
-- (otázky a jejich možnosti/vazby se zapisují přes save_question/import,
--  aby byla vynucena pravidla „4 různé odpovědi, právě jedna správná“)
-- ---------------------------------------------------------------------
grant select, insert, update, delete on public.subjects, public.categories, public.tags,
  public.quiz_themes to authenticated;
grant select, update, delete on public.questions to authenticated;
grant select on public.question_options, public.question_categories, public.question_tags,
  public.quizzes, public.quiz_categories to authenticated;
grant update (status, name) on public.quizzes to authenticated;
grant delete on public.quizzes to authenticated;
grant select, insert, update, delete on public.competitions to authenticated;

do $$
declare t text;
begin
  foreach t in array array['subjects','categories','tags','quiz_themes','questions','quizzes','competitions'] loop
    execute format($f$
      create policy %1$s_owner_select on public.%1$I for select to authenticated
        using (owner_id = auth.uid() and public.is_teacher());
      create policy %1$s_owner_insert on public.%1$I for insert to authenticated
        with check (owner_id = auth.uid() and public.is_teacher());
      create policy %1$s_owner_update on public.%1$I for update to authenticated
        using (owner_id = auth.uid() and public.is_teacher())
        with check (owner_id = auth.uid());
      create policy %1$s_owner_delete on public.%1$I for delete to authenticated
        using (owner_id = auth.uid() and public.is_teacher());
    $f$, t);
  end loop;
end $$;

-- Soutěž: učitel nesmí přes přímé API podvrhnout snapshot, PIN ani stav.
revoke update on public.competitions from authenticated;
grant update (quiz_id, custom_id, name, class_label, start_mode, attempts_limit, visibility,
  show_review, require_access_code, opens_at, closes_at) on public.competitions to authenticated;
revoke insert on public.competitions from authenticated;
grant insert (owner_id, quiz_id, custom_id, name, class_label, start_mode, attempts_limit, visibility,
  show_review, require_access_code, opens_at, closes_at) on public.competitions to authenticated;
-- Úpravy publikované soutěže hlídá trigger níže.

create or replace function public._competitions_guard()
returns trigger language plpgsql as $$
begin
  if current_setting('app.internal', true) = 'on' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status <> 'draft' then
    -- po publikaci lze měnit jen název, označení třídy, viditelnost, přehled a závěrečný termín
    if (new.quiz_id is distinct from old.quiz_id and new.quiz_id is not null)
       or new.start_mode is distinct from old.start_mode
       or new.require_access_code is distinct from old.require_access_code
       or new.opens_at is distinct from old.opens_at then
      raise exception 'Publikovanou soutěž nelze v tomto ohledu měnit.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
create trigger competitions_guard before update on public.competitions
  for each row execute function public._competitions_guard();

-- Vazební tabulky: vlastník přes owner_id
do $$
declare t text;
begin
  foreach t in array array['question_categories','question_tags','quiz_categories'] loop
    execute format($f$
      create policy %1$s_owner_select on public.%1$I for select to authenticated
        using (owner_id = auth.uid() and public.is_teacher());
    $f$, t);
  end loop;
end $$;

create policy question_options_owner_select on public.question_options for select to authenticated
  using (public.is_teacher() and exists (
    select 1 from public.questions q where q.id = question_id and q.owner_id = auth.uid()));

-- ---------------------------------------------------------------------
-- Data soutěží: učitel čte (jen vlastní), zápis výhradně serverovými funkcemi
-- ---------------------------------------------------------------------
grant select on public.competition_questions, public.competition_players, public.attempts,
  public.attempt_questions, public.attempt_answers, public.time_transactions to authenticated;
-- U individuálních kódů je čitelný jen popisek, nikdy hash.
grant select (id, competition_id, label, created_at) on public.competition_access_codes to authenticated;

create or replace function public._owns_competition(p_competition uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select public.is_teacher() and exists (
    select 1 from public.competitions c where c.id = p_competition and c.owner_id = auth.uid())
$$;
grant execute on function public._owns_competition(uuid) to authenticated;

create policy cq_owner_select on public.competition_questions for select to authenticated
  using (public._owns_competition(competition_id));
create policy cp_owner_select on public.competition_players for select to authenticated
  using (public._owns_competition(competition_id));
create policy codes_owner_select on public.competition_access_codes for select to authenticated
  using (public._owns_competition(competition_id));
create policy attempts_owner_select on public.attempts for select to authenticated
  using (public._owns_competition(competition_id));
create policy aq_owner_select on public.attempt_questions for select to authenticated
  using (exists (select 1 from public.attempts a where a.id = attempt_id and public._owns_competition(a.competition_id)));
create policy aa_owner_select on public.attempt_answers for select to authenticated
  using (exists (select 1 from public.attempts a where a.id = attempt_id and public._owns_competition(a.competition_id)));
create policy tt_owner_select on public.time_transactions for select to authenticated
  using (exists (select 1 from public.attempts a where a.id = attempt_id and public._owns_competition(a.competition_id)));

-- competition_cycles a rate_limits: bez politik = bez přístupu (kromě serverových funkcí).
