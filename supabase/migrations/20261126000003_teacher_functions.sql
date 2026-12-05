-- =====================================================================
-- NA LOVU – serverové funkce učitelské části
-- =====================================================================

create or replace function public._require_teacher()
returns uuid language plpgsql stable as $$
begin
  if not public.is_teacher() then
    raise exception 'Tato akce vyžaduje přihlášeného učitele.' using errcode = '42501';
  end if;
  return auth.uid();
end $$;

create or replace function public._err(p_msg text)
returns void language plpgsql as $$
begin
  raise exception '%', p_msg using errcode = 'P0001';
end $$;

-- ---------------------------------------------------------------------
-- Výchozí a validovaná nastavení časomíry
-- ---------------------------------------------------------------------
create or replace function public.default_settings(p_mode text)
returns jsonb language sql immutable as $$
  select case when p_mode = 'survive' then
    jsonb_build_object('initial_time_s', 30, 'bonus_s', 5, 'penalty_s', 3, 'cap_s', null,
      'real_limit_s', 300, 'question_limit_s', null, 'feedback_ms', 1000, 'target_correct', 10)
  else
    jsonb_build_object('initial_time_s', 60, 'bonus_s', 0, 'penalty_s', 3, 'cap_s', null,
      'real_limit_s', 300, 'question_limit_s', null, 'feedback_ms', 1000, 'target_correct', null)
  end
$$;

create or replace function public._int_or_null(p jsonb, k text)
returns integer language plpgsql immutable as $$
declare v jsonb := p -> k;
begin
  if v is null or jsonb_typeof(v) = 'null' or v #>> '{}' = '' then return null; end if;
  if jsonb_typeof(v) not in ('number', 'string') or (v #>> '{}') !~ '^-?[0-9]+$' then
    raise exception 'Hodnota % musí být celé číslo.', k using errcode = 'P0001';
  end if;
  return (v #>> '{}')::integer;
end $$;

create or replace function public.normalize_settings(p_mode text, p jsonb)
returns jsonb language plpgsql immutable security definer
set search_path = public, pg_temp
as $$
declare
  d jsonb := public.default_settings(p_mode);
  s jsonb := d || coalesce(p, '{}'::jsonb);
  v_initial int; v_bonus int; v_penalty int; v_cap int; v_real int; v_qlim int; v_fb int; v_target int;
begin
  v_initial := public._int_or_null(s, 'initial_time_s');
  v_bonus   := coalesce(public._int_or_null(s, 'bonus_s'), 0);
  v_penalty := coalesce(public._int_or_null(s, 'penalty_s'), 0);
  v_cap     := public._int_or_null(s, 'cap_s');
  v_real    := public._int_or_null(s, 'real_limit_s');
  v_qlim    := public._int_or_null(s, 'question_limit_s');
  v_fb      := coalesce(public._int_or_null(s, 'feedback_ms'), 1000);
  v_target  := public._int_or_null(s, 'target_correct');
  if v_initial is null or v_initial < 1 or v_initial > 36000 then
    raise exception 'Počáteční čas musí být kladné celé číslo sekund.' using errcode = 'P0001'; end if;
  if v_bonus < 0 or v_bonus > 3600 then raise exception 'Bonus musí být nezáporné celé číslo.' using errcode = 'P0001'; end if;
  if v_penalty < 0 or v_penalty > 3600 then raise exception 'Penalizace musí být nezáporné celé číslo.' using errcode = 'P0001'; end if;
  if v_cap is not null and v_cap < v_initial then
    raise exception 'Strop zbývajícího času musí být alespoň počáteční čas.' using errcode = 'P0001'; end if;
  if v_real is not null and (v_real < 1 or v_real > 86400) then
    raise exception 'Limit skutečné délky musí být kladné celé číslo sekund.' using errcode = 'P0001'; end if;
  if v_qlim is not null and (v_qlim < 1 or v_qlim > 3600) then
    raise exception 'Limit otázky musí být kladné celé číslo sekund.' using errcode = 'P0001'; end if;
  if v_fb < 0 or v_fb > 10000 then raise exception 'Délka zpětné vazby musí být 0–10 000 ms.' using errcode = 'P0001'; end if;
  if p_mode = 'survive' then
    if v_target is null or v_target < 1 or v_target > 10000 then
      raise exception 'Cíl režimu Přežij čas musí být kladné celé číslo.' using errcode = 'P0001'; end if;
  else
    v_target := null;
  end if;
  return jsonb_build_object('initial_time_s', v_initial, 'bonus_s', v_bonus, 'penalty_s', v_penalty,
    'cap_s', v_cap, 'real_limit_s', v_real, 'question_limit_s', v_qlim, 'feedback_ms', v_fb,
    'target_correct', v_target);
end $$;

-- ---------------------------------------------------------------------
-- Otázky
-- ---------------------------------------------------------------------
create or replace function public._clean_text(p text)
returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(coalesce(p, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '')
$$;

create or replace function public._ensure_tag(p_owner uuid, p_name text)
returns uuid language plpgsql as $$
declare v_id uuid; v_name text := public._clean_text(p_name);
begin
  if v_name is null then return null; end if;
  select id into v_id from public.tags where owner_id = p_owner and lower(name) = lower(v_name);
  if v_id is null then
    insert into public.tags (owner_id, name) values (p_owner, v_name) returning id into v_id;
  end if;
  return v_id;
end $$;

-- p: {id?, custom_id, subject_id, subcategory, text, difficulty, grade, explanation, image_path,
--     status, options:[a,b,c,d] (texty), correct:'A'..'D', category_ids:[], tag_names:[]}
create or replace function public._save_question_internal(p_owner uuid, p jsonb)
returns uuid language plpgsql as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_opts text[];
  v_correct text := upper(coalesce(p ->> 'correct', ''));
  v_cats uuid[];
  v_subject uuid := nullif(p ->> 'subject_id', '')::uuid;
  v_text text := public._clean_text(p ->> 'text');
  v_custom text := public._clean_text(p ->> 'custom_id');
  v_diff smallint;
  i int; v_letter text;
begin
  select array_agg(public._clean_text(x) order by ord) into v_opts
    from jsonb_array_elements_text(coalesce(p -> 'options', '[]'::jsonb)) with ordinality as t(x, ord);
  if v_text is null then perform public._err('Text otázky je povinný.'); end if;
  if coalesce(array_length(v_opts, 1), 0) <> 4 then perform public._err('Otázka musí mít právě čtyři odpovědi A–D.'); end if;
  for i in 1..4 loop
    if v_opts[i] is null then perform public._err(format('Odpověď %s je prázdná.', chr(64 + i))); end if;
  end loop;
  if (select count(distinct lower(x)) from unnest(v_opts) x) <> 4 then
    perform public._err('Odpovědi A–D musí být navzájem různé.');
  end if;
  if v_correct not in ('A', 'B', 'C', 'D') then perform public._err('Správná odpověď musí být A, B, C nebo D.'); end if;
  v_diff := public._int_or_null(p, 'difficulty');
  if v_diff is not null and (v_diff < 1 or v_diff > 5) then perform public._err('Obtížnost musí být 1–5.'); end if;

  select coalesce(array_agg(distinct x::uuid), '{}') into v_cats
    from jsonb_array_elements_text(coalesce(p -> 'category_ids', '[]'::jsonb)) x;
  if array_length(v_cats, 1) is null then perform public._err('Otázka musí patřit alespoň do jednoho okruhu.'); end if;
  if (select count(*) from public.categories where owner_id = p_owner and id = any(v_cats)) <> array_length(v_cats, 1) then
    perform public._err('Neplatný okruh.');
  end if;
  if v_subject is null then
    select subject_id into v_subject from public.categories where id = v_cats[1];
  end if;

  if v_id is null then
    insert into public.questions (owner_id, custom_id, subject_id, subcategory, text, difficulty, grade,
      explanation, image_path, status)
    values (p_owner, v_custom, v_subject, public._clean_text(p ->> 'subcategory'), v_text, v_diff,
      public._clean_text(p ->> 'grade'), public._clean_text(p ->> 'explanation'),
      public._clean_text(p ->> 'image_path'), coalesce(nullif(p ->> 'status', ''), 'active'))
    returning id into v_id;
  else
    update public.questions set
      custom_id = v_custom, subject_id = v_subject, subcategory = public._clean_text(p ->> 'subcategory'),
      text = v_text, difficulty = v_diff, grade = public._clean_text(p ->> 'grade'),
      explanation = public._clean_text(p ->> 'explanation'), image_path = public._clean_text(p ->> 'image_path'),
      status = coalesce(nullif(p ->> 'status', ''), status)
    where id = v_id and owner_id = p_owner;
    if not found then perform public._err('Otázka nenalezena.'); end if;
  end if;

  -- Možnosti: stabilní ID podle písmena (úprava textu nemění ID).
  update public.question_options set is_correct = false where question_id = v_id;
  for i in 1..4 loop
    v_letter := chr(64 + i);
    insert into public.question_options (question_id, letter, text, is_correct)
    values (v_id, v_letter, v_opts[i], v_letter = v_correct)
    on conflict (question_id, letter) do update set text = excluded.text, is_correct = excluded.is_correct;
  end loop;

  delete from public.question_categories where question_id = v_id and category_id <> all(v_cats);
  insert into public.question_categories (question_id, category_id, owner_id)
    select v_id, c, p_owner from unnest(v_cats) c on conflict do nothing;

  if p ? 'tag_names' then
    delete from public.question_tags where question_id = v_id;
    insert into public.question_tags (question_id, tag_id, owner_id)
      select distinct v_id, public._ensure_tag(p_owner, t), p_owner
      from jsonb_array_elements_text(p -> 'tag_names') t
      where public._clean_text(t) is not null
      on conflict do nothing;
  end if;
  return v_id;
exception
  when unique_violation then
    raise exception 'Vlastní ID „%“ už používá jiná otázka.', v_custom using errcode = 'P0001';
end $$;

create or replace function public.save_question(p jsonb)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  return public._save_question_internal(public._require_teacher(), p);
end $$;

create or replace function public.duplicate_question(p_id uuid)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher(); v jsonb;
begin
  select jsonb_build_object(
    'subject_id', q.subject_id, 'subcategory', q.subcategory, 'text', q.text, 'difficulty', q.difficulty,
    'grade', q.grade, 'explanation', q.explanation, 'image_path', q.image_path, 'status', 'active',
    'options', (select jsonb_agg(o.text order by o.letter) from question_options o where o.question_id = q.id),
    'correct', (select o.letter from question_options o where o.question_id = q.id and o.is_correct),
    'category_ids', (select jsonb_agg(category_id) from question_categories where question_id = q.id),
    'tag_names', coalesce((select jsonb_agg(t.name) from question_tags qt join tags t on t.id = qt.tag_id where qt.question_id = q.id), '[]'))
  into v from questions q where q.id = p_id and q.owner_id = v_owner;
  if v is null then perform public._err('Otázka nenalezena.'); end if;
  return public._save_question_internal(v_owner, v);
end $$;

-- Hromadné akce: {action: 'add_categories'|'remove_categories'|'set_categories'|'add_tags'|
--   'remove_tags'|'archive'|'activate'|'delete'|'set_subject'|'set_difficulty'|'set_grade', ...}
create or replace function public.bulk_update_questions(p_ids uuid[], p jsonb)
returns integer language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  v_action text := p ->> 'action';
  v_ids uuid[];
  v_cats uuid[];
  v_n int;
begin
  select coalesce(array_agg(id), '{}') into v_ids from questions where owner_id = v_owner and id = any(p_ids);
  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n = 0 then return 0; end if;
  select coalesce(array_agg(x::uuid), '{}') into v_cats from jsonb_array_elements_text(coalesce(p -> 'category_ids', '[]')) x;
  if (select count(*) from categories where owner_id = v_owner and id = any(v_cats)) <> coalesce(array_length(v_cats, 1), 0) then
    perform public._err('Neplatný okruh.');
  end if;
  case v_action
    when 'add_categories' then
      insert into question_categories (question_id, category_id, owner_id)
        select q, c, v_owner from unnest(v_ids) q cross join unnest(v_cats) c on conflict do nothing;
    when 'remove_categories' then
      if exists (select 1 from unnest(v_ids) q where not exists (
          select 1 from question_categories qc where qc.question_id = q and qc.category_id <> all(v_cats))) then
        perform public._err('Každá otázka musí zůstat alespoň v jednom okruhu.');
      end if;
      delete from question_categories where question_id = any(v_ids) and category_id = any(v_cats);
    when 'set_categories' then
      if coalesce(array_length(v_cats, 1), 0) = 0 then perform public._err('Vyberte alespoň jeden okruh.'); end if;
      delete from question_categories where question_id = any(v_ids);
      insert into question_categories (question_id, category_id, owner_id)
        select q, c, v_owner from unnest(v_ids) q cross join unnest(v_cats) c;
    when 'add_tags' then
      insert into question_tags (question_id, tag_id, owner_id)
        select q, public._ensure_tag(v_owner, t), v_owner
        from unnest(v_ids) q cross join jsonb_array_elements_text(coalesce(p -> 'tag_names', '[]')) t
        where public._clean_text(t) is not null on conflict do nothing;
    when 'remove_tags' then
      delete from question_tags qt using tags t
        where qt.tag_id = t.id and qt.question_id = any(v_ids)
          and lower(t.name) in (select lower(x) from jsonb_array_elements_text(coalesce(p -> 'tag_names', '[]')) x);
    when 'archive' then update questions set status = 'archived' where id = any(v_ids);
    when 'activate' then update questions set status = 'active' where id = any(v_ids);
    when 'delete' then delete from questions where id = any(v_ids);
    when 'set_subject' then
      update questions set subject_id = nullif(p ->> 'subject_id', '')::uuid where id = any(v_ids);
    when 'set_difficulty' then
      update questions set difficulty = public._int_or_null(p, 'difficulty') where id = any(v_ids);
    when 'set_grade' then
      update questions set grade = public._clean_text(p ->> 'grade') where id = any(v_ids);
    else perform public._err('Neznámá hromadná akce.');
  end case;
  return v_n;
end $$;

-- Počty aktivních otázek v okruzích (včetně podokruhů)
create or replace function public.category_counts()
returns table (category_id uuid, direct_active integer, total_active integer)
language sql stable security definer
set search_path = public, pg_temp
as $$
  with recursive tree as (
    select c.id as root, c.id as node from categories c where c.owner_id = auth.uid() and public.is_teacher()
    union all
    select t.root, ch.id from tree t join categories ch on ch.parent_id = t.node
  )
  select c.id,
    (select count(*)::int from question_categories qc join questions q on q.id = qc.question_id
      where qc.category_id = c.id and q.status = 'active'),
    (select count(distinct qc.question_id)::int from tree t
      join question_categories qc on qc.category_id = t.node
      join questions q on q.id = qc.question_id and q.status = 'active'
      where t.root = c.id)
  from categories c where c.owner_id = auth.uid() and public.is_teacher()
$$;

-- ---------------------------------------------------------------------
-- Výběr otázek (společné pro náhled i publikaci)
-- cfg: {subject_id, category_ids:[], weights:{id:w}, filters:{grades:[], difficulties:[], tag_ids:[]},
--       include_ids:[], exclude_ids:[]}
-- Vrací otázky a seznam vybraných (kořenových) okruhů, do nichž patří.
-- ---------------------------------------------------------------------
create or replace function public._pool(p_owner uuid, p_cfg jsonb)
returns table (question_id uuid, category_ids uuid[])
language plpgsql stable as $$
declare
  v_sel uuid[];
  v_subject uuid := nullif(p_cfg ->> 'subject_id', '')::uuid;
  v_grades text[];
  v_diffs int[];
  v_tags uuid[];
  v_inc uuid[];
  v_exc uuid[];
begin
  select coalesce(array_agg(x::uuid), '{}') into v_sel from jsonb_array_elements_text(coalesce(p_cfg -> 'category_ids', '[]')) x;
  if array_length(v_sel, 1) is null and v_subject is not null then
    select coalesce(array_agg(id), '{}') into v_sel from categories where owner_id = p_owner and subject_id = v_subject and parent_id is null;
  end if;
  select array_agg(x) into v_grades from jsonb_array_elements_text(coalesce(p_cfg #> '{filters,grades}', '[]')) x;
  select array_agg(x::int) into v_diffs from jsonb_array_elements_text(coalesce(p_cfg #> '{filters,difficulties}', '[]')) x;
  select array_agg(x::uuid) into v_tags from jsonb_array_elements_text(coalesce(p_cfg #> '{filters,tag_ids}', '[]')) x;
  select coalesce(array_agg(x::uuid), '{}') into v_inc from jsonb_array_elements_text(coalesce(p_cfg -> 'include_ids', '[]')) x;
  select coalesce(array_agg(x::uuid), '{}') into v_exc from jsonb_array_elements_text(coalesce(p_cfg -> 'exclude_ids', '[]')) x;

  return query
  with recursive tree as (
    select c.id as root, c.id as node from categories c where c.owner_id = p_owner and c.id = any(v_sel)
    union all
    select t.root, ch.id from tree t join categories ch on ch.parent_id = t.node
  ),
  qroots as (
    select qc.question_id as qid, array_agg(distinct t.root order by t.root) as roots
    from question_categories qc join tree t on t.node = qc.category_id
    group by qc.question_id
  )
  select q.id, coalesce(r.roots, '{}'::uuid[])
  from questions q
  left join qroots r on r.qid = q.id
  where q.owner_id = p_owner
    and q.status = 'active'
    and q.id <> all(v_exc)
    and (
      q.id = any(v_inc)
      or (r.qid is not null
          and (v_grades is null or q.grade = any(v_grades))
          and (v_diffs is null or q.difficulty = any(v_diffs))
          and (v_tags is null or exists (select 1 from question_tags qt where qt.question_id = q.id and qt.tag_id = any(v_tags))))
    );
end $$;

create or replace function public.pool_preview(p_cfg jsonb, p_draw_mode text default 'random')
returns jsonb language plpgsql volatile security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  v_total int; v_unassigned int; v_cats jsonb; v_warn jsonb := '[]'::jsonb; v_wsum numeric;
begin
  create temp table if not exists _pp (question_id uuid, category_ids uuid[]) on commit drop;
  truncate _pp;
  insert into _pp select * from public._pool(v_owner, p_cfg);
  select count(*) into v_total from _pp;
  select count(*) into v_unassigned from _pp where array_length(category_ids, 1) is null;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
      'count', (select count(*) from _pp where c.id = any(_pp.category_ids)),
      'weight', coalesce((p_cfg -> 'weights' ->> c.id::text)::numeric, 0)) order by c.name), '[]')
    into v_cats
    from categories c
    where c.owner_id = v_owner and c.id::text in (select jsonb_array_elements_text(coalesce(p_cfg -> 'category_ids', '[]')));
  if v_total = 0 then v_warn := v_warn || to_jsonb('Výběru neodpovídá žádná aktivní otázka.'::text); end if;
  if v_unassigned > 0 and p_draw_mode <> 'random' then
    v_warn := v_warn || to_jsonb(format('%s ručně zahrnutých otázek nepatří do žádného vybraného okruhu – %s.',
      v_unassigned, case when p_draw_mode = 'weighted' then 've váženém výběru se nepoužijí'
                         else 'rovnoměrný výběr je zařadí do samostatné skupiny' end));
  end if;
  if exists (select 1 from _pp where array_length(category_ids, 1) > 1) then
    v_warn := v_warn || to_jsonb('Některé otázky patří do více vybraných okruhů; v každém cyklu se použijí jen jednou.'::text);
  end if;
  if p_draw_mode = 'weighted' then
    select coalesce(sum(x.value::numeric), 0) into v_wsum
      from jsonb_each_text(coalesce(p_cfg -> 'weights', '{}')) x
      where x.key in (select jsonb_array_elements_text(coalesce(p_cfg -> 'category_ids', '[]')));
    if v_wsum <> 100 then v_warn := v_warn || to_jsonb(format('Součet vah je %s %%, musí být 100 %%.', v_wsum)); end if;
  end if;
  return jsonb_build_object('total', v_total, 'unassigned', v_unassigned, 'categories', v_cats, 'warnings', v_warn);
end $$;

create or replace function public.pool_questions(p_cfg jsonb)
returns table (question_id uuid)
language sql stable security definer
set search_path = public, extensions, pg_temp
as $$
  select p.question_id from public._pool(public._require_teacher(), p_cfg) p
$$;

-- ---------------------------------------------------------------------
-- Kvízy
-- ---------------------------------------------------------------------
create or replace function public.quiz_config(p_quiz uuid)
returns jsonb language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', q.id, 'name', q.name, 'description', q.description, 'mode', q.mode, 'draw_mode', q.draw_mode,
    'order_mode', q.order_mode, 'shuffle_options', q.shuffle_options, 'on_exhaust', q.on_exhaust,
    'subject_id', q.subject_id, 'filters', q.filters, 'include_ids', to_jsonb(q.include_ids),
    'exclude_ids', to_jsonb(q.exclude_ids), 'settings', q.settings, 'theme', q.theme, 'status', q.status,
    'category_ids', coalesce((select jsonb_agg(category_id) from quiz_categories where quiz_id = q.id), '[]'),
    'weights', coalesce((select jsonb_object_agg(category_id, weight) from quiz_categories where quiz_id = q.id), '{}'))
  from quizzes q where q.id = p_quiz and q.owner_id = auth.uid() and public.is_teacher()
$$;

create or replace function public._save_quiz_internal(p_owner uuid, p jsonb)
returns uuid language plpgsql as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_mode text := coalesce(p ->> 'mode', 'time_challenge');
  v_draw text := coalesce(p ->> 'draw_mode', 'random');
  v_settings jsonb := public.normalize_settings(v_mode, p -> 'settings');
  v_inc uuid[]; v_exc uuid[]; v_cats uuid[]; v_wsum numeric;
  v_name text := public._clean_text(p ->> 'name');
begin
  if v_name is null then perform public._err('Název kvízu je povinný.'); end if;
  select coalesce(array_agg(x::uuid), '{}') into v_inc from jsonb_array_elements_text(coalesce(p -> 'include_ids', '[]')) x;
  select coalesce(array_agg(x::uuid), '{}') into v_exc from jsonb_array_elements_text(coalesce(p -> 'exclude_ids', '[]')) x;
  select coalesce(array_agg(distinct x::uuid), '{}') into v_cats from jsonb_array_elements_text(coalesce(p -> 'category_ids', '[]')) x;
  if (select count(*) from categories where owner_id = p_owner and id = any(v_cats)) <> coalesce(array_length(v_cats, 1), 0) then
    perform public._err('Neplatný okruh.');
  end if;
  if v_draw = 'weighted' then
    select coalesce(sum(coalesce((p -> 'weights' ->> c::text)::numeric, 0)), 0) into v_wsum from unnest(v_cats) c;
    if v_wsum <> 100 then perform public._err(format('Součet vah okruhů musí být 100 %% (nyní %s %%).', v_wsum)); end if;
    if exists (select 1 from unnest(v_cats) c where coalesce((p -> 'weights' ->> c::text)::numeric, 0) < 0) then
      perform public._err('Váhy nesmí být záporné.');
    end if;
  end if;
  if v_draw <> 'random' and coalesce(array_length(v_cats, 1), 0) = 0 and nullif(p ->> 'subject_id', '') is null then
    perform public._err('Rovnoměrný a vážený výběr vyžaduje zvolené okruhy.');
  end if;

  if v_id is null then
    insert into quizzes (owner_id, name, description, mode, draw_mode, order_mode, shuffle_options, on_exhaust,
      subject_id, filters, include_ids, exclude_ids, settings, theme)
    values (p_owner, v_name, coalesce(p ->> 'description', ''), v_mode, v_draw,
      coalesce(p ->> 'order_mode', 'individual'), coalesce((p ->> 'shuffle_options')::boolean, true),
      coalesce(p ->> 'on_exhaust', 'end'), nullif(p ->> 'subject_id', '')::uuid,
      coalesce(p -> 'filters', '{}'), v_inc, v_exc, v_settings, coalesce(p -> 'theme', '{}'))
    returning id into v_id;
  else
    update quizzes set name = v_name, description = coalesce(p ->> 'description', ''), mode = v_mode,
      draw_mode = v_draw, order_mode = coalesce(p ->> 'order_mode', 'individual'),
      shuffle_options = coalesce((p ->> 'shuffle_options')::boolean, true),
      on_exhaust = coalesce(p ->> 'on_exhaust', 'end'), subject_id = nullif(p ->> 'subject_id', '')::uuid,
      filters = coalesce(p -> 'filters', '{}'), include_ids = v_inc, exclude_ids = v_exc,
      settings = v_settings, theme = coalesce(p -> 'theme', theme)
    where id = v_id and owner_id = p_owner;
    if not found then perform public._err('Kvíz nenalezen.'); end if;
  end if;
  delete from quiz_categories where quiz_id = v_id;
  insert into quiz_categories (quiz_id, category_id, owner_id, weight)
    select v_id, c, p_owner, coalesce((p -> 'weights' ->> c::text)::numeric, 0) from unnest(v_cats) c;
  return v_id;
end $$;

create or replace function public.save_quiz(p jsonb)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  return public._save_quiz_internal(public._require_teacher(), p);
end $$;

create or replace function public.duplicate_quiz(p_quiz uuid)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher(); v jsonb := public.quiz_config(p_quiz);
begin
  if v is null then perform public._err('Kvíz nenalezen.'); end if;
  v := (v - 'id') || jsonb_build_object('name', left((v ->> 'name') || ' (kopie)', 200));
  return public._save_quiz_internal(v_owner, v);
end $$;

-- ---------------------------------------------------------------------
-- Náhodné řetězce
-- ---------------------------------------------------------------------
create or replace function public._random_code(p_len int, p_alphabet text)
returns text language plpgsql volatile
set search_path = public, extensions, pg_temp
as $$
declare v_bytes bytea := gen_random_bytes(p_len); v text := ''; i int; n int := length(p_alphabet);
begin
  for i in 0..p_len - 1 loop
    v := v || substr(p_alphabet, (get_byte(v_bytes, i) % n) + 1, 1);
  end loop;
  return v;
end $$;

create or replace function public._code_hash(p_competition uuid, p_code text)
returns text language sql immutable
set search_path = public, extensions, pg_temp
as $$
  select encode(digest(p_competition::text || ':' || upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g')), 'sha256'), 'hex')
$$;

-- ---------------------------------------------------------------------
-- Publikace soutěže – vytvoří neměnný snapshot
-- ---------------------------------------------------------------------
create or replace function public._publish_snapshot(p_competition uuid, p_owner uuid, p_quiz uuid)
returns jsonb language plpgsql as $$
declare
  v_quiz quizzes%rowtype;
  v_cfg jsonb;
  v_settings jsonb;
  v_count int;
  v_warn jsonb := '[]'::jsonb;
  v_cats jsonb;
  v_weights jsonb;
  v_avail_w numeric;
begin
  select * into v_quiz from quizzes where id = p_quiz and owner_id = p_owner;
  if not found then perform public._err('Soutěž nemá přiřazený kvíz.'); end if;
  if v_quiz.status <> 'active' then perform public._err('Archivovaný kvíz nelze publikovat.'); end if;
  v_cfg := jsonb_build_object('subject_id', v_quiz.subject_id, 'filters', v_quiz.filters,
    'include_ids', to_jsonb(v_quiz.include_ids), 'exclude_ids', to_jsonb(v_quiz.exclude_ids),
    'category_ids', coalesce((select jsonb_agg(category_id) from quiz_categories where quiz_id = p_quiz), '[]'));
  v_settings := public.normalize_settings(v_quiz.mode, v_quiz.settings);

  delete from competition_questions where competition_id = p_competition;
  delete from competition_cycles where competition_id = p_competition;
  insert into competition_questions (competition_id, source_question_id, custom_id, seq, text, explanation,
    image_path, options, correct_option_id, category_ids)
  select p_competition, q.id, q.custom_id,
    row_number() over (order by q.custom_id nulls last, q.created_at, q.id),
    q.text, q.explanation, q.image_path,
    (select jsonb_agg(jsonb_build_object('id', o.id, 'letter', o.letter, 'text', o.text) order by o.letter)
       from question_options o where o.question_id = q.id),
    (select o.id from question_options o where o.question_id = q.id and o.is_correct),
    case when v_quiz.draw_mode = 'random' then pl.category_ids
         when v_quiz.draw_mode = 'weighted' then array(select c from unnest(pl.category_ids) c
              where exists (select 1 from quiz_categories qc where qc.quiz_id = p_quiz and qc.category_id = c and qc.weight > 0))
         else pl.category_ids end
  from public._pool(p_owner, v_cfg) pl
  join questions q on q.id = pl.question_id
  where (select count(*) from question_options o where o.question_id = q.id) = 4
    and exists (select 1 from question_options o where o.question_id = q.id and o.is_correct);

  if v_quiz.draw_mode = 'weighted' then
    delete from competition_questions where competition_id = p_competition and array_length(category_ids, 1) is null;
  end if;
  select count(*) into v_count from competition_questions where competition_id = p_competition;
  if v_count = 0 then perform public._err('Výběr neobsahuje žádnou použitelnou aktivní otázku.'); end if;

  if v_quiz.mode = 'survive' and v_quiz.on_exhaust = 'end' and v_count < (v_settings ->> 'target_correct')::int then
    perform public._err(format('Cíl %s správných odpovědí nelze bez opakování dosáhnout: dostupných otázek je jen %s. Snižte cíl, rozšiřte výběr nebo povolte další cyklus.',
      v_settings ->> 'target_correct', v_count));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
      'count', (select count(*) from competition_questions cq where cq.competition_id = p_competition and c.id = any(cq.category_ids)))), '[]')
    into v_cats
    from quiz_categories qc join categories c on c.id = qc.category_id where qc.quiz_id = p_quiz;
  if v_quiz.draw_mode = 'balanced' then
    select coalesce(jsonb_object_agg(x ->> 'id', 1), '{}') into v_weights from jsonb_array_elements(v_cats) x where (x ->> 'count')::int > 0;
    if exists (select 1 from competition_questions where competition_id = p_competition and array_length(category_ids, 1) is null) then
      v_weights := v_weights || jsonb_build_object('_', 1);
    end if;
    if exists (select 1 from jsonb_array_elements(v_cats) x where (x ->> 'count')::int = 0) then
      v_warn := v_warn || to_jsonb('Některé vybrané okruhy nemají žádnou dostupnou otázku a nebudou zastoupeny.'::text);
    end if;
  elsif v_quiz.draw_mode = 'weighted' then
    select coalesce(jsonb_object_agg(qc.category_id, qc.weight), '{}') into v_weights
      from quiz_categories qc where qc.quiz_id = p_quiz and qc.weight > 0;
    select coalesce(sum(qc.weight), 0) into v_avail_w from quiz_categories qc
      where qc.quiz_id = p_quiz and qc.weight > 0
        and exists (select 1 from competition_questions cq where cq.competition_id = p_competition and qc.category_id = any(cq.category_ids));
    if v_avail_w = 0 then perform public._err('Žádný okruh s kladnou váhou nemá dostupné otázky.'); end if;
    if v_avail_w < 100 then
      v_warn := v_warn || to_jsonb('Některé okruhy s kladnou vahou nemají otázky; jejich váha se přerozdělí.'::text);
    end if;
  else
    v_weights := '{}'::jsonb;
  end if;

  return jsonb_build_object(
    'snapshot', jsonb_build_object(
      'quiz_id', v_quiz.id, 'quiz_name', v_quiz.name, 'description', v_quiz.description,
      'mode', v_quiz.mode, 'draw_mode', v_quiz.draw_mode, 'order_mode', v_quiz.order_mode,
      'shuffle_options', v_quiz.shuffle_options, 'on_exhaust', v_quiz.on_exhaust,
      'settings', v_settings, 'weights', v_weights, 'categories', v_cats, 'theme', v_quiz.theme,
      'question_count', v_count),
    'question_count', v_count, 'warnings', v_warn);
end $$;

create or replace function public.publish_competition(p_competition uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  v_c competitions%rowtype;
  v_res jsonb;
  v_pin text;
  i int := 0;
begin
  select * into v_c from competitions where id = p_competition and owner_id = v_owner for update;
  if not found then perform public._err('Soutěž nenalezena.'); end if;
  if v_c.status <> 'draft' then perform public._err('Publikovat lze jen koncept soutěže.'); end if;
  if v_c.closes_at is not null and v_c.closes_at <= public.app_now() then
    perform public._err('Termín ukončení soutěže už uplynul.');
  end if;
  v_res := public._publish_snapshot(p_competition, v_owner, v_c.quiz_id);
  loop
    v_pin := public._random_code(6, '0123456789');
    exit when not exists (select 1 from competitions where pin = v_pin and status = 'published');
    i := i + 1;
    if i > 50 then perform public._err('Nepodařilo se vygenerovat PIN, zkuste to znovu.'); end if;
  end loop;
  perform set_config('app.internal', 'on', true);
  update competitions set
    status = 'published', snapshot = v_res -> 'snapshot', pin = v_pin,
    join_token = public._random_code(20, 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'),
    shared_seed = encode(gen_random_bytes(16), 'hex'), published_at = public.app_now(),
    live_state = case when start_mode = 'live' then 'lobby' else null end
  where id = p_competition;
  perform set_config('app.internal', 'off', true);
  return jsonb_build_object('pin', v_pin, 'question_count', v_res -> 'question_count', 'warnings', v_res -> 'warnings');
end $$;

create or replace function public.duplicate_competition(p_competition uuid)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher(); v_id uuid;
begin
  insert into competitions (owner_id, quiz_id, name, class_label, start_mode, attempts_limit, visibility,
    show_review, require_access_code)
  select owner_id, quiz_id, left(name || ' (kopie)', 200), class_label, start_mode, attempts_limit, visibility,
    show_review, require_access_code
  from competitions where id = p_competition and owner_id = v_owner
  returning id into v_id;
  if v_id is null then perform public._err('Soutěž nenalezena.'); end if;
  return v_id;
end $$;

create or replace function public.archive_competition(p_competition uuid, p_archived boolean default true)
returns void language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher(); v_status text;
begin
  select status into v_status from competitions where id = p_competition and owner_id = v_owner for update;
  if v_status is null then perform public._err('Soutěž nenalezena.'); end if;
  if p_archived and v_status not in ('ended', 'draft') then perform public._err('Archivovat lze jen ukončenou soutěž nebo koncept.'); end if;
  perform set_config('app.internal', 'on', true);
  update competitions set status = case when p_archived then 'archived' else 'ended' end, pin = null
    where id = p_competition;
  perform set_config('app.internal', 'off', true);
end $$;

create or replace function public.publish_results(p_competition uuid, p_published boolean)
returns void language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher();
begin
  perform set_config('app.internal', 'on', true);
  update competitions set results_published = p_published where id = p_competition and owner_id = v_owner;
  if not found then perform public._err('Soutěž nenalezena.'); end if;
  perform set_config('app.internal', 'off', true);
end $$;

-- Individuální přístupové kódy: vrátí čitelné kódy jen jednou, uloží se hash.
create or replace function public.create_access_codes(p_competition uuid, p_labels text[])
returns table (label text, code text)
language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher(); v_label text; v_code text;
begin
  if not exists (select 1 from competitions c where c.id = p_competition and c.owner_id = v_owner) then
    perform public._err('Soutěž nenalezena.');
  end if;
  if coalesce(array_length(p_labels, 1), 0) > 500 then perform public._err('Najednou lze vytvořit nejvýše 500 kódů.'); end if;
  foreach v_label in array p_labels loop
    v_label := public._clean_text(v_label);
    continue when v_label is null;
    v_code := public._random_code(8, 'ABCDEFGHJKMNPQRSTUVWXYZ23456789');
    insert into competition_access_codes (competition_id, label, code_hash)
      values (p_competition, left(v_label, 60), public._code_hash(p_competition, v_code));
    label := left(v_label, 60); code := v_code;
    return next;
  end loop;
end $$;

create or replace function public.grant_extra_attempts(p_player uuid, p_count integer)
returns void language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  perform public._require_teacher();
  if p_count < 0 or p_count > 100 then perform public._err('Neplatný počet pokusů.'); end if;
  update competition_players p set extra_attempts = p_count
    where p.id = p_player and public._owns_competition(p.competition_id);
  if not found then perform public._err('Hráč nenalezen.'); end if;
end $$;

create or replace function public.remove_player(p_player uuid, p_removed boolean default true)
returns void language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  perform public._require_teacher();
  update competition_players p set removed = p_removed, ready = false
    where p.id = p_player and public._owns_competition(p.competition_id);
  if not found then perform public._err('Hráč nenalezen.'); end if;
end $$;

create or replace function public.rename_player(p_player uuid, p_nickname text)
returns void language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_nick text := left(public._clean_text(p_nickname), 30);
begin
  perform public._require_teacher();
  if v_nick is null then perform public._err('Přezdívka nesmí být prázdná.'); end if;
  update competition_players p set nickname = v_nick
    where p.id = p_player and public._owns_competition(p.competition_id);
  if not found then perform public._err('Hráč nenalezen.'); end if;
end $$;
