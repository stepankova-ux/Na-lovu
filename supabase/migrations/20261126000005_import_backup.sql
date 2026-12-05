-- =====================================================================
-- NA LOVU – import otázek, zálohy a ukázková data
-- =====================================================================

create or replace function public._resolve_subject(p_owner uuid, p_name text, p_first_root text, p_create boolean)
returns uuid language plpgsql as $$
declare v_id uuid; v_name text := public._clean_text(p_name); v_n int;
begin
  if v_name is not null then
    select id into v_id from subjects where owner_id = p_owner and lower(name) = lower(v_name);
    if v_id is null and p_create then
      insert into subjects (owner_id, name) values (p_owner, left(v_name, 200)) returning id into v_id;
    end if;
    return v_id;
  end if;
  -- předmět neuveden: podle existujícího kořenového okruhu, jinak „Obecné“
  select count(*), min(subject_id::text)::uuid into v_n, v_id from categories
    where owner_id = p_owner and parent_id is null and lower(name) = lower(p_first_root);
  if v_n > 1 then
    raise exception 'Okruh „%“ existuje ve více předmětech – uveďte předmět.', p_first_root using errcode = 'P0001';
  end if;
  if v_n = 1 then return v_id; end if;
  return public._resolve_subject(p_owner, 'Obecné', null, p_create);
end $$;

-- Cesta „Rodič > Dítě“. Vrátí null, pokud okruh neexistuje a nemá se vytvořit.
create or replace function public._resolve_category(p_owner uuid, p_subject uuid, p_path text, p_create boolean)
returns uuid language plpgsql as $$
declare v_parent uuid := null; v_id uuid; v_part text;
begin
  if p_subject is null then return null; end if;
  foreach v_part in array regexp_split_to_array(p_path, '\s+>\s+') loop
    v_part := public._clean_text(v_part);
    continue when v_part is null;
    select id into v_id from categories
      where owner_id = p_owner and subject_id = p_subject and parent_id is not distinct from v_parent
        and lower(name) = lower(v_part);
    if v_id is null then
      if not p_create then return null; end if;
      insert into categories (owner_id, subject_id, parent_id, name)
        values (p_owner, p_subject, v_parent, left(v_part, 200)) returning id into v_id;
    end if;
    v_parent := v_id;
  end loop;
  return v_parent;
end $$;

-- p_rows: [{row, id, predmet, okruhy:[...], podokruh, stitky:[...], otazka, odpoved_a, odpoved_b,
--           odpoved_c, odpoved_d, spravna_odpoved, obtiznost, rocnik, vysvetleni}]
-- p_mode: 'add' | 'upsert' | 'replace'
-- p_options: {create_categories: bool, confirm_replace: bool, replace_scope: {subject_id|category_id}}
-- Při jakékoli chybě se nic nezapíše a vrátí se seznam chyb s čísly řádků.
create or replace function public.import_questions(p_rows jsonb, p_mode text, p_options jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  v_create boolean := coalesce((p_options ->> 'create_categories')::boolean, false);
  v_errors jsonb := '[]'::jsonb;
  v_new_cats text[] := '{}';
  r jsonb; v_row int; v_custom text; v_subject uuid; v_path text; v_cat uuid; v_cats uuid[];
  v_existing uuid; v_ids text[] := '{}'; v_opts text[]; v_letter text; v_diff text;
  v_ins int := 0; v_upd int := 0; v_del int := 0; v_first text; v_scope_cat uuid; v_scope_subj uuid;
begin
  if p_mode not in ('add', 'upsert', 'replace') then perform public._err('Neznámý režim importu.'); end if;
  if jsonb_typeof(p_rows) <> 'array' then perform public._err('Neplatná data importu.'); end if;
  if jsonb_array_length(p_rows) > 5000 then perform public._err('Najednou lze importovat nejvýše 5 000 otázek.'); end if;

  -- 1. průchod: validace bez zápisu
  for r in select * from jsonb_array_elements(p_rows) loop
    v_row := coalesce((r ->> 'row')::int, 0);
    v_custom := public._clean_text(r ->> 'id');
    if public._clean_text(r ->> 'otazka') is null then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Chybí text otázky.');
    elsif char_length(r ->> 'otazka') > 5000 then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Text otázky je delší než 5 000 znaků.');
    end if;
    v_opts := array[public._clean_text(r ->> 'odpoved_a'), public._clean_text(r ->> 'odpoved_b'),
                    public._clean_text(r ->> 'odpoved_c'), public._clean_text(r ->> 'odpoved_d')];
    if array_position(v_opts, null) is not null then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Všechny čtyři odpovědi A–D jsou povinné.');
    elsif (select count(distinct lower(x)) from unnest(v_opts) x) <> 4 then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Odpovědi A–D musí být navzájem různé.');
    elsif exists (select 1 from unnest(v_opts) x where char_length(x) > 1000) then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Odpověď je delší než 1 000 znaků.');
    end if;
    v_letter := upper(coalesce(public._clean_text(r ->> 'spravna_odpoved'), ''));
    if v_letter not in ('A', 'B', 'C', 'D') then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message',
        format('Správná odpověď musí být A, B, C nebo D (uvedeno „%s“).', coalesce(r ->> 'spravna_odpoved', '')));
    end if;
    v_diff := public._clean_text(r ->> 'obtiznost');
    if v_diff is not null and v_diff !~ '^[1-5]$' then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Obtížnost musí být číslo 1–5.');
    end if;
    if v_custom is not null then
      if v_custom = any(v_ids) then
        v_errors := v_errors || jsonb_build_object('row', v_row, 'message', format('ID „%s“ je v souboru vícekrát.', v_custom));
      end if;
      v_ids := v_ids || v_custom;
      if p_mode = 'add' and exists (select 1 from questions where owner_id = v_owner and custom_id = v_custom) then
        v_errors := v_errors || jsonb_build_object('row', v_row, 'message',
          format('Otázka s ID „%s“ už existuje. Pro změnu použijte režim aktualizace.', v_custom));
      end if;
    end if;
    if jsonb_array_length(coalesce(r -> 'okruhy', '[]')) = 0 then
      v_errors := v_errors || jsonb_build_object('row', v_row, 'message', 'Chybí okruh.');
    else
      begin
        v_first := public._clean_text(split_part(r -> 'okruhy' ->> 0, ' > ', 1));
        v_subject := public._resolve_subject(v_owner, r ->> 'predmet', v_first, false);
        for v_path in select jsonb_array_elements_text(r -> 'okruhy') loop
          v_cat := public._resolve_category(v_owner, v_subject, v_path, false);
          if v_cat is null then
            if v_create then
              v_new_cats := v_new_cats || (coalesce(public._clean_text(r ->> 'predmet'), '') || ' / ' || v_path);
            else
              v_errors := v_errors || jsonb_build_object('row', v_row, 'message',
                format('Okruh „%s“ neexistuje. Povolte vytvoření nových okruhů.', v_path));
            end if;
          end if;
        end loop;
      exception when sqlstate 'P0001' then
        v_errors := v_errors || jsonb_build_object('row', v_row, 'message', sqlerrm);
      end;
    end if;
  end loop;

  if p_mode = 'replace' then
    v_scope_cat := nullif(p_options #>> '{replace_scope,category_id}', '')::uuid;
    v_scope_subj := nullif(p_options #>> '{replace_scope,subject_id}', '')::uuid;
    if v_scope_cat is null and v_scope_subj is null then
      v_errors := v_errors || jsonb_build_object('row', 0, 'message', 'Pro nahrazení vyberte předmět nebo okruh, který se nahradí.');
    elsif not coalesce((p_options ->> 'confirm_replace')::boolean, false) then
      v_errors := v_errors || jsonb_build_object('row', 0, 'message', 'Nahrazení je nutné výslovně potvrdit.');
    end if;
  end if;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- 2. průchod: zápis (vše v jedné transakci)
  if p_mode = 'replace' then
    with recursive tree as (
      select id from categories where id = v_scope_cat and owner_id = v_owner
      union all select c.id from categories c join tree t on c.parent_id = t.id
    )
    delete from questions q where q.owner_id = v_owner and (
      (v_scope_cat is not null and exists (select 1 from question_categories qc where qc.question_id = q.id and qc.category_id in (select id from tree)))
      or (v_scope_cat is null and q.subject_id = v_scope_subj));
    get diagnostics v_del = row_count;
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_custom := public._clean_text(r ->> 'id');
    v_first := public._clean_text(split_part(r -> 'okruhy' ->> 0, ' > ', 1));
    v_subject := public._resolve_subject(v_owner, r ->> 'predmet', v_first, true);
    select coalesce(array_agg(distinct public._resolve_category(v_owner, v_subject, x, true)), '{}') into v_cats
      from jsonb_array_elements_text(r -> 'okruhy') x;
    v_existing := null;
    if v_custom is not null and p_mode in ('upsert', 'replace') then
      select id into v_existing from questions where owner_id = v_owner and custom_id = v_custom;
    end if;
    perform public._save_question_internal(v_owner, jsonb_build_object(
      'id', v_existing, 'custom_id', v_custom, 'subject_id', v_subject,
      'subcategory', r ->> 'podokruh', 'text', r ->> 'otazka',
      'difficulty', public._clean_text(r ->> 'obtiznost'), 'grade', r ->> 'rocnik', 'explanation', r ->> 'vysvetleni',
      'options', jsonb_build_array(r ->> 'odpoved_a', r ->> 'odpoved_b', r ->> 'odpoved_c', r ->> 'odpoved_d'),
      'correct', upper(public._clean_text(r ->> 'spravna_odpoved')),
      'category_ids', to_jsonb(v_cats), 'tag_names', coalesce(r -> 'stitky', '[]')));
    if v_existing is null then v_ins := v_ins + 1; else v_upd := v_upd + 1; end if;
  end loop;

  return jsonb_build_object('ok', true, 'inserted', v_ins, 'updated', v_upd, 'deleted', v_del,
    'created_categories', (select count(distinct x) from unnest(v_new_cats) x));
end $$;

-- ---------------------------------------------------------------------
-- JSON záloha učitelských dat (bez výsledků žáků)
-- ---------------------------------------------------------------------
create or replace function public.backup_export()
returns jsonb language plpgsql stable security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher();
begin
  return jsonb_build_object(
    'format', 'na-lovu-backup', 'version', 1, 'exported_at', public.app_now(),
    'profile', (select jsonb_build_object('display_name', display_name, 'retention_days', retention_days) from profiles where id = v_owner),
    'subjects', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name)) from subjects where owner_id = v_owner), '[]'),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'subject_id', subject_id, 'parent_id', parent_id,
        'name', name, 'sort_order', sort_order)) from categories where owner_id = v_owner), '[]'),
    'tags', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name)) from tags where owner_id = v_owner), '[]'),
    'questions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'custom_id', q.custom_id, 'subject_id', q.subject_id, 'subcategory', q.subcategory, 'text', q.text,
        'difficulty', q.difficulty, 'grade', q.grade, 'explanation', q.explanation, 'image_path', q.image_path,
        'status', q.status, 'created_at', q.created_at,
        'options', (select jsonb_agg(o.text order by o.letter) from question_options o where o.question_id = q.id),
        'correct', (select o.letter from question_options o where o.question_id = q.id and o.is_correct),
        'category_ids', (select coalesce(jsonb_agg(category_id), '[]') from question_categories where question_id = q.id),
        'tag_ids', (select coalesce(jsonb_agg(tag_id), '[]') from question_tags where question_id = q.id)))
      from questions q where q.owner_id = v_owner), '[]'),
    'quizzes', coalesce((select jsonb_agg(public.quiz_config(id)) from quizzes where owner_id = v_owner), '[]'),
    'themes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'config', config)) from quiz_themes where owner_id = v_owner), '[]'),
    'competitions', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'custom_id', custom_id, 'name', name,
        'class_label', class_label, 'quiz_id', quiz_id, 'status', status, 'start_mode', start_mode,
        'attempts_limit', attempts_limit, 'visibility', visibility, 'show_review', show_review,
        'require_access_code', require_access_code)) from competitions where owner_id = v_owner and not is_test), '[]'),
    'images', coalesce((select jsonb_agg(distinct x) from (
        select image_path as x from questions where owner_id = v_owner and image_path is not null
        union select value from quiz_themes t, jsonb_each_text(t.config) where t.owner_id = v_owner and key like '%image%' and value <> ''
        union select value from quizzes z, jsonb_each_text(z.theme) where z.owner_id = v_owner and key like '%image%' and value <> ''
      ) imgs), '[]'));
end $$;

-- Obnova zálohy: slučuje do aktuálního účtu. Předměty, okruhy a štítky se párují podle názvu,
-- otázky podle vlastního ID (existující se přeskočí), kvízy a šablony vzhledu se vytvoří nové.
create or replace function public.backup_restore(p jsonb)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  m jsonb := '{}'::jsonb;    -- mapování starých ID na nová
  x jsonb; v_id uuid; v_pending jsonb; v_progress boolean; v_left jsonb;
  v_q int := 0; v_skip int := 0; v_quiz int := 0; v_cfg jsonb; v_wmap jsonb; k text;
begin
  if p ->> 'format' <> 'na-lovu-backup' then perform public._err('Soubor není zálohou aplikace Na lovu.'); end if;
  for x in select * from jsonb_array_elements(coalesce(p -> 'subjects', '[]')) loop
    v_id := public._resolve_subject(v_owner, x ->> 'name', null, true);
    m := m || jsonb_build_object(x ->> 'id', v_id);
  end loop;
  -- okruhy v topologickém pořadí (rodič před dítětem)
  v_pending := coalesce(p -> 'categories', '[]');
  loop
    v_progress := false; v_left := '[]'::jsonb;
    for x in select * from jsonb_array_elements(v_pending) loop
      if x ->> 'parent_id' is null or m ? (x ->> 'parent_id') then
        select id into v_id from categories where owner_id = v_owner
          and subject_id = (m ->> (x ->> 'subject_id'))::uuid
          and parent_id is not distinct from (m ->> (x ->> 'parent_id'))::uuid
          and lower(name) = lower(x ->> 'name');
        if v_id is null then
          insert into categories (owner_id, subject_id, parent_id, name, sort_order)
            values (v_owner, (m ->> (x ->> 'subject_id'))::uuid, (m ->> (x ->> 'parent_id'))::uuid, x ->> 'name',
                    coalesce((x ->> 'sort_order')::int, 0))
            returning id into v_id;
        end if;
        m := m || jsonb_build_object(x ->> 'id', v_id);
        v_progress := true;
      else
        v_left := v_left || jsonb_build_array(x);
      end if;
    end loop;
    v_pending := v_left;
    exit when jsonb_array_length(v_pending) = 0;
    if not v_progress then perform public._err('Záloha obsahuje neplatnou hierarchii okruhů.'); end if;
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p -> 'tags', '[]')) loop
    m := m || jsonb_build_object(x ->> 'id', public._ensure_tag(v_owner, x ->> 'name'));
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p -> 'questions', '[]')) loop
    if x ->> 'custom_id' is not null then
      select id into v_id from questions where owner_id = v_owner and custom_id = x ->> 'custom_id';
      if v_id is not null then
        m := m || jsonb_build_object(x ->> 'id', v_id); v_skip := v_skip + 1; continue;
      end if;
    end if;
    v_id := public._save_question_internal(v_owner, jsonb_build_object(
      'custom_id', x ->> 'custom_id', 'subject_id', m ->> (x ->> 'subject_id'), 'subcategory', x ->> 'subcategory',
      'text', x ->> 'text', 'difficulty', x -> 'difficulty', 'grade', x ->> 'grade', 'explanation', x ->> 'explanation',
      'image_path', x ->> 'image_path', 'status', x ->> 'status', 'options', x -> 'options', 'correct', x ->> 'correct',
      'category_ids', (select coalesce(jsonb_agg(m ->> c), '[]') from jsonb_array_elements_text(x -> 'category_ids') c),
      'tag_names', (select coalesce(jsonb_agg(t ->> 'name'), '[]') from jsonb_array_elements(coalesce(p -> 'tags', '[]')) t
                    where (t ->> 'id') in (select jsonb_array_elements_text(x -> 'tag_ids')))));
    m := m || jsonb_build_object(x ->> 'id', v_id);
    v_q := v_q + 1;
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p -> 'quizzes', '[]')) loop
    v_wmap := '{}'::jsonb;
    for k in select jsonb_object_keys(coalesce(x -> 'weights', '{}')) loop
      if m ? k then v_wmap := v_wmap || jsonb_build_object(m ->> k, x -> 'weights' -> k); end if;
    end loop;
    v_cfg := (x - 'id') || jsonb_build_object(
      'subject_id', m ->> (x ->> 'subject_id'),
      'category_ids', (select coalesce(jsonb_agg(m ->> c), '[]') from jsonb_array_elements_text(x -> 'category_ids') c where m ? c),
      'weights', v_wmap,
      'include_ids', (select coalesce(jsonb_agg(m ->> c), '[]') from jsonb_array_elements_text(coalesce(x -> 'include_ids', '[]')) c where m ? c),
      'exclude_ids', (select coalesce(jsonb_agg(m ->> c), '[]') from jsonb_array_elements_text(coalesce(x -> 'exclude_ids', '[]')) c where m ? c),
      'filters', coalesce(x -> 'filters', '{}') || jsonb_build_object('tag_ids',
         (select coalesce(jsonb_agg(m ->> c), '[]') from jsonb_array_elements_text(coalesce(x #> '{filters,tag_ids}', '[]')) c where m ? c)));
    perform public._save_quiz_internal(v_owner, v_cfg);
    v_quiz := v_quiz + 1;
  end loop;
  insert into quiz_themes (owner_id, name, config)
    select v_owner, t ->> 'name', coalesce(t -> 'config', '{}') from jsonb_array_elements(coalesce(p -> 'themes', '[]')) t;
  return jsonb_build_object('questions', v_q, 'skipped_existing', v_skip, 'quizzes', v_quiz,
    'themes', jsonb_array_length(coalesce(p -> 'themes', '[]')));
end $$;

-- Export osobních údajů učitele (GDPR) včetně výsledků jeho soutěží
create or replace function public.account_export()
returns jsonb language plpgsql stable security definer
set search_path = public, extensions, pg_temp
as $$
declare v_owner uuid := public._require_teacher();
begin
  return public.backup_export() || jsonb_build_object(
    'account', (select jsonb_build_object('id', u.id, 'email', u.email, 'created_at', u.created_at) from auth.users u where u.id = v_owner),
    'results', coalesce((select jsonb_agg(jsonb_build_object('competition', c.name, 'class_label', c.class_label,
        'nickname', p.nickname, 'attempt_no', a.attempt_no, 'status', a.status, 'correct', a.correct, 'wrong', a.wrong,
        'unanswered', a.unanswered, 'real_time_ms', a.real_time_ms, 'success', a.success, 'end_reason', a.end_reason,
        'started_at', a.started_at))
      from attempts a join competitions c on c.id = a.competition_id join competition_players p on p.id = a.player_id
      where c.owner_id = v_owner and not c.is_test), '[]'));
end $$;

-- ---------------------------------------------------------------------
-- Ukázkové otázky (tlačítko v aplikaci i seed)
-- ---------------------------------------------------------------------
create or replace function public._demo_content(p_owner uuid)
returns jsonb language plpgsql as $$
declare
  s_cj uuid; s_z uuid; s_m uuid;
  c_lit uuid; c_lit20 uuid; c_mat_op uuid; c_gram uuid; c_evropa uuid; c_cr uuid; c_alg uuid; c_geo uuid;
  v_quiz uuid; n int := 0; r record;
begin
  s_cj := public._resolve_subject(p_owner, 'Český jazyk a literatura', null, true);
  s_z  := public._resolve_subject(p_owner, 'Zeměpis', null, true);
  s_m  := public._resolve_subject(p_owner, 'Matematika', null, true);
  c_lit    := public._resolve_category(p_owner, s_cj, 'Česká literatura', true);
  c_lit20  := public._resolve_category(p_owner, s_cj, 'Česká literatura > Literatura 20. století', true);
  c_mat_op := public._resolve_category(p_owner, s_cj, 'Maturitní opakování', true);
  c_gram   := public._resolve_category(p_owner, s_cj, 'Mluvnice', true);
  c_evropa := public._resolve_category(p_owner, s_z, 'Evropa', true);
  c_cr     := public._resolve_category(p_owner, s_z, 'Česká republika', true);
  c_alg    := public._resolve_category(p_owner, s_m, 'Aritmetika a algebra', true);
  c_geo    := public._resolve_category(p_owner, s_m, 'Geometrie', true);

  for r in select * from (values
    ('D001', s_cj, array[c_lit, c_lit20, c_mat_op], 'Kdo napsal román Válka s mloky?', 'Karel Čapek', 'Jaroslav Hašek', 'Vladislav Vančura', 'Bohumil Hrabal', 'A', 2, 'maturita', 'Román vyšel v roce 1936.'),
    ('D002', s_cj, array[c_lit, c_lit20, c_mat_op], 'Kdo je autorem Osudů dobrého vojáka Švejka za světové války?', 'Karel Poláček', 'Jaroslav Hašek', 'Josef Lada', 'Ivan Olbracht', 'B', 1, 'maturita', null),
    ('D003', s_cj, array[c_lit, c_lit20], 'Které dílo napsal Bohumil Hrabal?', 'Saturnin', 'Spalovač mrtvol', 'Ostře sledované vlaky', 'Krysař', 'C', 2, '3. ročník', null),
    ('D004', s_cj, array[c_lit, c_mat_op], 'Kdo napsal lyrickoepickou báseň Máj?', 'Karel Jaromír Erben', 'Karel Hynek Mácha', 'Jan Neruda', 'Josef Kajetán Tyl', 'B', 1, 'maturita', 'Máj vyšel v roce 1836.'),
    ('D005', s_cj, array[c_lit, c_mat_op], 'Sbírka Kytice je dílem:', 'Boženy Němcové', 'Karla Havlíčka Borovského', 'Karla Jaromíra Erbena', 'Vítězslava Hálka', 'C', 1, 'maturita', null),
    ('D006', s_cj, array[c_lit], 'Kdo je autorkou Babičky?', 'Božena Němcová', 'Karolína Světlá', 'Magdalena Dobromila Rettigová', 'Teréza Nováková', 'A', 1, '2. ročník', null),
    ('D007', s_cj, array[c_lit, c_lit20, c_mat_op], 'Román Spalovač mrtvol napsal:', 'Ladislav Fuks', 'Arnošt Lustig', 'Josef Škvorecký', 'Milan Kundera', 'A', 3, 'maturita', null),
    ('D008', s_cj, array[c_lit, c_lit20], 'Kdo napsal Saturnina?', 'Eduard Bass', 'Jiří Voskovec', 'Zdeněk Jirotka', 'Jaroslav Žák', 'C', 2, '3. ročník', null),
    ('D009', s_cj, array[c_gram], 'Které slovo je napsáno správně?', 'vyzkoumat', 'vizkoumat', 'vyskoumat', 'viskoumat', 'A', 2, '1. ročník', null),
    ('D010', s_cj, array[c_gram], 'Kolik pádů má čeština?', 'Šest', 'Sedm', 'Osm', 'Pět', 'B', 1, '1. ročník', null),
    ('D011', s_cj, array[c_gram, c_mat_op], 'Jaký slovní druh je slovo „rychle“?', 'Přídavné jméno', 'Příslovce', 'Předložka', 'Částice', 'B', 1, 'maturita', null),
    ('D012', s_z, array[c_evropa], 'Hlavním městem Slovinska je:', 'Záhřeb', 'Bratislava', 'Lublaň', 'Bělehrad', 'C', 2, null, null),
    ('D013', s_z, array[c_evropa], 'Která řeka protéká Budapeští?', 'Visla', 'Dunaj', 'Tisa', 'Dněpr', 'B', 1, null, null),
    ('D014', s_z, array[c_evropa], 'Nejvyšší horou Alp je:', 'Matterhorn', 'Mont Blanc', 'Grossglockner', 'Monte Rosa', 'B', 2, null, null),
    ('D015', s_z, array[c_evropa], 'Které moře omývá Chorvatsko?', 'Jaderské', 'Egejské', 'Tyrhénské', 'Černé', 'A', 1, null, null),
    ('D016', s_z, array[c_evropa], 'Hlavní město Portugalska je:', 'Porto', 'Madrid', 'Lisabon', 'Sevilla', 'C', 1, null, null),
    ('D017', s_z, array[c_cr], 'Nejvyšší horou České republiky je:', 'Praděd', 'Sněžka', 'Lysá hora', 'Plechý', 'B', 1, null, null),
    ('D018', s_z, array[c_cr], 'Kolik krajů má Česká republika (včetně hlavního města Prahy)?', '12', '13', '14', '15', 'C', 2, null, null),
    ('D019', s_z, array[c_cr], 'Nejdelší řekou na území Česka je:', 'Labe', 'Vltava', 'Morava', 'Odra', 'B', 2, null, 'Vltava měří asi 430 km, celá leží na území Česka.'),
    ('D020', s_z, array[c_cr], 'Krajským městem Vysočiny je:', 'Třebíč', 'Jihlava', 'Havlíčkův Brod', 'Žďár nad Sázavou', 'B', 1, null, null),
    ('D021', s_m, array[c_alg], 'Kolik je 15 % ze 200?', '15', '30', '20', '35', 'B', 1, null, null),
    ('D022', s_m, array[c_alg], 'Řešením rovnice 2x + 6 = 14 je:', 'x = 3', 'x = 4', 'x = 5', 'x = 10', 'B', 1, null, null),
    ('D023', s_m, array[c_alg], 'Kolik je 2 na desátou?', '512', '1000', '1024', '2048', 'C', 2, null, null),
    ('D024', s_m, array[c_alg], 'Které číslo je prvočíslo?', '21', '27', '29', '33', 'C', 1, null, null),
    ('D025', s_m, array[c_geo], 'Součet vnitřních úhlů trojúhelníku je:', '90°', '180°', '270°', '360°', 'B', 1, null, null),
    ('D026', s_m, array[c_geo], 'Obsah čtverce o straně 7 cm je:', '28 cm²', '49 cm²', '14 cm²', '56 cm²', 'B', 1, null, null),
    ('D027', s_m, array[c_geo], 'Pythagorova věta platí v trojúhelníku:', 'rovnostranném', 'pravoúhlém', 'tupoúhlém', 'libovolném', 'B', 1, null, null),
    ('D028', s_m, array[c_geo], 'Kolik hran má krychle?', '6', '8', '12', '24', 'C', 2, null, null)
  ) as t(cid, subj, cats, q, a, b, c, d, ok, diff, grade, expl)
  loop
    continue when exists (select 1 from questions where owner_id = p_owner and custom_id = r.cid);
    perform public._save_question_internal(p_owner, jsonb_build_object(
      'custom_id', r.cid, 'subject_id', r.subj, 'text', r.q, 'options', jsonb_build_array(r.a, r.b, r.c, r.d),
      'correct', r.ok, 'difficulty', r.diff, 'grade', r.grade, 'explanation', r.expl,
      'category_ids', to_jsonb(r.cats), 'tag_names', case when c_mat_op = any(r.cats) then '["maturita"]'::jsonb else '["ukázka"]'::jsonb end));
    n := n + 1;
  end loop;

  if not exists (select 1 from quizzes where owner_id = p_owner and name = 'Ukázkový kvíz – Časová výzva') then
    v_quiz := public._save_quiz_internal(p_owner, jsonb_build_object(
      'name', 'Ukázkový kvíz – Časová výzva', 'description', 'Mix otázek ze všech ukázkových okruhů.',
      'mode', 'time_challenge', 'draw_mode', 'balanced',
      'category_ids', jsonb_build_array(c_lit, c_gram, c_evropa, c_cr, c_alg, c_geo)));
    perform public._save_quiz_internal(p_owner, jsonb_build_object(
      'name', 'Ukázkový kvíz – Přežij čas', 'description', 'Dosáhněte 10 správných odpovědí dřív, než vyprší čas.',
      'mode', 'survive', 'draw_mode', 'weighted',
      'category_ids', jsonb_build_array(c_lit, c_evropa, c_alg),
      'weights', jsonb_build_object(c_lit, 50, c_evropa, 30, c_alg, 20)));
  end if;
  return jsonb_build_object('questions', n);
end $$;

create or replace function public.create_demo_content()
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  return public._demo_content(public._require_teacher());
end $$;
