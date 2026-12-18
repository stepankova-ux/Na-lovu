-- Na lovu: rozšíření statistik a pravidel; bez přepisování dat nebo snapshotů.
begin;
alter table public.attempts drop constraint if exists attempts_end_reason_check;
alter table public.attempts add constraint attempts_end_reason_check
  check (end_reason in ('time_up','real_limit','exhausted','target_reached','teacher_ended','question_cap'));

create or replace function public.normalize_settings(p_mode text, p jsonb)
returns jsonb language plpgsql immutable security definer
set search_path = public, pg_temp
as $$
declare
  d jsonb := public.default_settings(p_mode);
  s jsonb := d || coalesce(p, '{}'::jsonb);
  v_initial int; v_bonus int; v_penalty int; v_cap int; v_real int; v_qlim int; v_fb int; v_target int; v_max int; v_read int;
begin
  if p_mode = 'time_challenge' and public._int_or_null(s, 'reward_correct') is not null and public._int_or_null(s, 'reward_correct') not between 1 and 10000 then
    raise exception 'Hranice odměny musí být 1–10000.';
  end if;
  v_initial := public._int_or_null(s, 'initial_time_s');
  v_bonus   := coalesce(public._int_or_null(s, 'bonus_s'), 0);
  v_penalty := coalesce(public._int_or_null(s, 'penalty_s'), 0);
  v_cap     := public._int_or_null(s, 'cap_s');
  v_real    := public._int_or_null(s, 'real_limit_s');
  v_qlim    := public._int_or_null(s, 'question_limit_s');
  v_fb      := coalesce(public._int_or_null(s, 'feedback_ms'), 1000);
  v_max := public._int_or_null(s, 'max_questions');
  v_read := coalesce(public._int_or_null(s, 'min_read_s'), 0);
  if v_max is not null and v_max not between 1 and 10000 then raise exception 'Maximum otázek musí být 1–10000.'; end if;
  if v_read not between 0 and 3600 then raise exception 'Minimální doba čtení musí být 0–3600 s.'; end if;
  if v_read >= v_initial or (v_qlim is not null and v_read >= v_qlim) or (v_real is not null and v_read >= v_real) then
    raise exception 'Minimální doba čtení musí být kratší než počáteční čas, limit otázky a limit hry.';
  end if;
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
  if v_max is not null and (v_target > v_max or (p_mode = 'time_challenge' and public._int_or_null(s, 'reward_correct') > v_max)) then
    raise exception 'Maximum otázek nesmí být nižší než cíl nebo hranice odměny.';
  end if;
  return jsonb_build_object('max_questions', v_max, 'min_read_s', v_read, 'initial_time_s', v_initial, 'bonus_s', v_bonus, 'penalty_s', v_penalty,
    'cap_s', v_cap, 'real_limit_s', v_real, 'question_limit_s', v_qlim, 'feedback_ms', v_fb,
    'target_correct', v_target) || case when p_mode = 'time_challenge' and public._int_or_null(s, 'reward_correct') is not null then jsonb_build_object('reward_correct', public._int_or_null(s, 'reward_correct'), 'reward_success_text', left(coalesce(s->>'reward_success_text', 'Gratulujeme! Získáváš drobnou odměnu.'),300), 'reward_failure_text', left(coalesce(s->>'reward_failure_text', 'Nevadí, zkus to ještě jednou!'),300)) else '{}'::jsonb end;
end $$;

create or replace function public._apply_result(p_attempt uuid, p_aq uuid, p_option uuid, p_correct boolean,
  p_at timestamptz, p_kind text, p_key text)
returns void language plpgsql
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype;
  aq public.attempt_questions%rowtype;
  s jsonb;
  v_mode text;
  v_before bigint; v_delta bigint; v_after bigint; v_capped boolean := false; v_applied bigint;
begin
  select * into a from public.attempts where id = p_attempt;
  select * into aq from public.attempt_questions where id = p_aq;
  select snapshot -> 'settings', snapshot ->> 'mode' into s, v_mode from public.competitions where id = a.competition_id;
  v_before := greatest(0, public._ms(a.deadline_at - p_at));
  v_delta := case when p_correct then (s ->> 'bonus_s')::bigint * 1000 else -((s ->> 'penalty_s')::bigint * 1000) end;
  v_after := greatest(0, v_before + v_delta);
  if (s ->> 'cap_s') is not null and v_after > (s ->> 'cap_s')::bigint * 1000 then
    v_after := (s ->> 'cap_s')::bigint * 1000; v_capped := true;
  end if;
  v_applied := v_after - v_before;

  insert into public.attempt_answers (attempt_id, aq_id, option_id, is_correct, response_ms, idempotency_key)
    values (p_attempt, p_aq, p_option, p_correct, least(2147483647, greatest(0, public._ms(p_at - aq.shown_at)))::int,
            coalesce(p_key, 'timeout:' || p_aq::text));
  insert into public.time_transactions (attempt_id, aq_id, reason, delta_ms, applied_delta_ms,
      remaining_before_ms, remaining_after_ms, capped)
    values (p_attempt, p_aq,
      case when p_kind = 'timeout' then 'timeout_penalty' when v_delta > 0 then 'bonus' when v_delta < 0 then 'penalty' else 'none' end,
      v_delta, v_applied, v_before, v_after, v_capped);
  update public.attempt_questions set
    status = case when p_kind = 'timeout' then 'timeout' when p_correct then 'correct' else 'wrong' end,
    resolved_at = p_at,
    feedback_until = public._add_ms(p_at, (s ->> 'feedback_ms')::bigint)
  where id = p_aq;
  update public.attempts set
    deadline_at = public._add_ms(p_at, v_after),
    correct = correct + case when p_correct then 1 else 0 end,
    wrong = wrong + case when p_correct then 0 else 1 end,
    bonus_ms = bonus_ms + greatest(v_applied, 0),
    penalty_ms = penalty_ms + greatest(-v_applied, 0)
  where id = p_attempt
  returning * into a;

  if v_mode = 'survive' and p_correct and a.correct >= (s ->> 'target_correct')::int then
    perform public._finalize(p_attempt, p_at, 'target_reached');
  elsif a.seq >= (s ->> 'max_questions')::int then
    perform public._finalize(p_attempt, p_at, 'question_cap');
  elsif v_after = 0 then
    perform public._finalize(p_attempt, p_at, 'time_up');
  end if;
end $$;

create or replace function public._advance(p_attempt uuid, p_now timestamptz)
returns void language plpgsql
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype;
  v_snap jsonb;
  v_plan jsonb; v_pos int; v_cycle int;
  v_item jsonb; v_cq uuid; v_opts jsonb; v_order uuid[]; v_aq uuid; v_qlim int;
begin
  select * into a from public.attempts where id = p_attempt;
  select snapshot into v_snap from public.competitions where id = a.competition_id;
  if a.seq >= (v_snap #>> '{settings,max_questions}')::int then
    perform public._finalize(p_attempt, p_now, 'question_cap');
    return;
  end if;
  v_plan := a.plan; v_pos := a.plan_pos; v_cycle := a.cycle;
  if v_plan is null or v_pos >= jsonb_array_length(v_plan) then
    if v_cycle >= 1 and v_snap ->> 'on_exhaust' = 'end' then
      perform public._finalize(p_attempt, p_now, 'exhausted');
      return;
    end if;
    v_cycle := v_cycle + 1;
    if v_snap ->> 'order_mode' = 'shared' then
      v_plan := public._shared_cycle(a.competition_id, v_cycle);
    else
      v_plan := public._plan_cycle(a.competition_id, a.id::text, v_cycle, a.last_cq_id);
    end if;
    v_pos := 0;
    if jsonb_array_length(v_plan) = 0 then
      perform public._finalize(p_attempt, p_now, 'exhausted');
      return;
    end if;
  end if;
  v_item := v_plan -> v_pos;
  v_cq := (v_item ->> 'q')::uuid;
  select options into v_opts from public.competition_questions where id = v_cq;
  if coalesce((v_snap ->> 'shuffle_options')::boolean, true) then
    select array_agg((o ->> 'id')::uuid order by md5(a.id::text || ':' || (a.seq + 1) || ':' || (o ->> 'id')))
      into v_order from jsonb_array_elements(v_opts) o;
  else
    select array_agg((o ->> 'id')::uuid order by o ->> 'letter') into v_order from jsonb_array_elements(v_opts) o;
  end if;
  v_qlim := (v_snap #>> '{settings,question_limit_s}')::int;
  insert into public.attempt_questions (attempt_id, seq, cycle, cq_id, category_id, option_order, shown_at, question_deadline_at)
    values (p_attempt, a.seq + 1, v_cycle, v_cq, nullif(v_item ->> 'c', '')::uuid, v_order, p_now,
            case when v_qlim is not null then p_now + make_interval(secs => v_qlim) end)
    returning id into v_aq;
  update public.attempts set plan = v_plan, plan_pos = v_pos + 1, cycle = v_cycle, seq = seq + 1,
    current_aq_id = v_aq, last_cq_id = v_cq
  where id = p_attempt;
end $$;

create or replace function public._state(p_attempt uuid, p_now timestamptz)
returns jsonb language plpgsql stable
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype;
  v_snap jsonb;
  aq public.attempt_questions%rowtype;
  cq public.competition_questions%rowtype;
  v_q jsonb := null;
  v_phase text;
  v_ans public.attempt_answers%rowtype;
  v_tt public.time_transactions%rowtype;
begin
  select * into a from public.attempts where id = p_attempt;
  select snapshot into v_snap from public.competitions where id = a.competition_id;
  if a.current_aq_id is not null then
    select * into aq from public.attempt_questions where id = a.current_aq_id;
    select * into cq from public.competition_questions where id = aq.cq_id;
    v_q := jsonb_build_object(
      'aq_id', aq.id, 'seq', aq.seq, 'cycle', aq.cycle, 'text', cq.text, 'image_path', cq.image_path,
      'options', (select jsonb_agg(jsonb_build_object('id', o ->> 'id', 'text', o ->> 'text') order by ord.n)
                  from unnest(aq.option_order) with ordinality as ord(oid, n)
                  join jsonb_array_elements(cq.options) o on (o ->> 'id')::uuid = ord.oid),
      'shown_at', aq.shown_at,
      'answer_available_at', aq.shown_at + make_interval(secs => coalesce((v_snap #>> '{settings,min_read_s}')::int, 0)),
      'question_deadline_at', aq.question_deadline_at,
      'status', aq.status, 'feedback_until', aq.feedback_until);
    if aq.status <> 'pending' then
      select * into v_ans from public.attempt_answers where aq_id = aq.id;
      select * into v_tt from public.time_transactions where aq_id = aq.id;
      v_q := v_q || jsonb_build_object('selected_option_id', v_ans.option_id,
        'correct_option_id', case when aq.status in ('correct', 'wrong', 'timeout') or a.status <> 'active' then cq.correct_option_id end,
        'is_correct', v_ans.is_correct, 'delta_ms', v_tt.applied_delta_ms, 'capped', v_tt.capped,
        'explanation', case when a.status <> 'active' then cq.explanation end);
    end if;
  end if;
  v_phase := case
    when a.status <> 'active' then 'ended'
    when p_now < a.started_at then 'countdown'
    when aq.id is null or aq.status = 'pending' then 'question'
    else 'feedback' end;
  return jsonb_build_object(
    'attempt_id', a.id, 'competition_id', a.competition_id, 'attempt_no', a.attempt_no,
    'status', a.status, 'phase', v_phase, 'server_now', p_now,
    'started_at', a.started_at, 'deadline_at', a.deadline_at, 'real_limit_at', a.real_limit_at,
    'remaining_ms', case when a.status = 'active' then greatest(0, public._ms(a.deadline_at - greatest(p_now, a.started_at)))
                         else greatest(0, public._ms(a.deadline_at - a.ended_at)) end,
    'elapsed_ms', case when a.status = 'active' then greatest(0, public._ms(p_now - a.started_at)) else a.real_time_ms end,
    'correct', a.correct, 'wrong', a.wrong, 'unanswered', a.unanswered,
    'bonus_ms', a.bonus_ms, 'penalty_ms', a.penalty_ms,
    'mode', v_snap ->> 'mode', 'target_correct', (v_snap #>> '{settings,target_correct}')::int,
    'max_questions', (v_snap #>> '{settings,max_questions}')::int,
    'feedback_ms', (v_snap #>> '{settings,feedback_ms}')::int,
    'end_reason', a.end_reason, 'success', a.success, 'real_time_ms', a.real_time_ms, 'ended_at', a.ended_at,
    'question', v_q);
end $$;

create or replace function public.submit_answer(p_attempt uuid, p_aq uuid, p_option uuid, p_key text)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype := public._lock_my_attempt(p_attempt);
  v_now timestamptz := public.app_now();
  aq public.attempt_questions%rowtype;
  v_correct uuid; v_read int;
begin
  if p_key is null or char_length(p_key) not between 8 and 100 then
    perform public._err('Chybí klíč idempotence.');
  end if;
  -- Opakovaný požadavek se stejným klíčem: vrátí původní výsledek beze změny.
  if exists (select 1 from attempt_answers where attempt_id = a.id and idempotency_key = p_key) then
    return public._state(a.id, v_now) || jsonb_build_object('duplicate', true);
  end if;
  perform public._tick(a.id, v_now);
  select * into a from attempts where id = a.id;
  select * into aq from attempt_questions where id = p_aq and attempt_id = a.id;
  if not found then perform public._err('Neplatná otázka.'); end if;
  if aq.status <> 'pending' then
    -- už vyhodnoceno (dvojklik, souběh s vypršením limitu otázky nebo konec pokusu)
    return public._state(a.id, v_now) || jsonb_build_object('duplicate', true);
  end if;
  if a.status <> 'active' then
    return public._state(a.id, v_now) || jsonb_build_object('rejected', 'ended');
  end if;
  if v_now < a.started_at then perform public._err('Hra ještě nezačala.'); end if;
  if a.current_aq_id is distinct from p_aq then perform public._err('Tato otázka už není aktuální.'); end if;
  select coalesce((snapshot #>> '{settings,min_read_s}')::int, 0) into v_read from competitions where id = a.competition_id;
  if v_now < aq.shown_at + make_interval(secs => v_read) then
    return public._state(a.id, v_now) || jsonb_build_object('rejected', 'reading');
  end if;
  if p_option is null or not (p_option = any(aq.option_order)) then perform public._err('Neplatná odpověď.'); end if;

  select correct_option_id into v_correct from competition_questions where id = aq.cq_id;
  perform public._apply_result(a.id, aq.id, p_option, p_option = v_correct, v_now, 'answer', p_key);
  update attempts set last_seen_at = v_now where id = a.id;
  return public._state(a.id, v_now);
end $$;

create or replace function public._accuracy_rows(p_competition uuid)
returns table (place bigint, player_id uuid, nickname text, attempt_id uuid, correct int, wrong int,
               accuracy numeric, real_time_ms bigint, user_id uuid)
language sql stable
set search_path = public, extensions, pg_temp
as $$
  with best as (
    select distinct on (a.player_id) a.*
    from public.attempts a join public.competition_players p on p.id = a.player_id
    where a.competition_id = p_competition and a.eligible and not p.removed and a.correct + a.wrong > 0
    order by a.player_id,
      round(a.correct * 100.0 / nullif(a.correct + a.wrong, 0), 1) desc,
      a.correct desc, a.wrong, a.real_time_ms, a.attempt_no
  )
  select
    rank() over (order by round(b.correct * 100.0 / (b.correct + b.wrong), 1) desc, b.correct desc, b.wrong),
    b.player_id, p.nickname, b.id, b.correct, b.wrong,
    case when b.correct + b.wrong = 0 then null else round(b.correct * 100.0 / (b.correct + b.wrong), 1) end,
    b.real_time_ms, p.user_id
  from best b join public.competition_players p on p.id = b.player_id
  order by 1, p.nickname
$$;

create or replace function public.accuracy_leaderboard(p_competition uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c public.competitions%rowtype;
  v_owner boolean := public._owns_competition(p_competition);
  v_member boolean;
  v_visible boolean;
  v_rows jsonb;
begin
  select * into c from competitions where id = p_competition;
  if c.id is null then perform public._err('Soutěž nenalezena.'); end if;
  v_member := exists (select 1 from competition_players where competition_id = p_competition and user_id = auth.uid());
  if not v_owner and not v_member then perform public._err('K této soutěži nemáte přístup.'); end if;
  v_visible := v_owner
    or c.visibility = 'immediate'
    or (c.visibility = 'after_close' and c.results_published and public._comp_status(c) in ('ended', 'archived'));
  if not v_visible then
    return jsonb_build_object('visible', false, 'mode', c.snapshot ->> 'mode', 'visibility', c.visibility,
      'message', case c.visibility when 'teacher_only' then 'Výsledky vidí pouze učitel.'
                     else 'Výsledky budou zveřejněny po ukončení soutěže.' end);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'place', r.place, 'nickname', r.nickname, 'correct', r.correct, 'wrong', r.wrong,
      'accuracy', r.accuracy, 'real_time_ms', r.real_time_ms, 'is_me', r.user_id = auth.uid(),
      'player_id', case when v_owner then r.player_id end,
      'attempt_id', case when v_owner then r.attempt_id end) order by r.place, r.nickname), '[]'::jsonb)
    into v_rows from public._accuracy_rows(p_competition) r;
  return jsonb_build_object('visible', true, 'mode', c.snapshot ->> 'mode', 'competition_name', c.name,
    'class_label', c.class_label, 'status', public._comp_status(c), 'rows', v_rows, 'server_now', public.app_now());
end $$;

create or replace function public.question_stats_filtered(p_competition uuid, p_player uuid)
returns table (cq_id uuid, custom_id text, text text, shown bigint, correct bigint, wrong bigint,
  timeouts bigint, unanswered bigint, accuracy numeric, option_counts jsonb, avg_response_ms numeric, category_ids uuid[])
language plpgsql stable security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not public._owns_competition(p_competition) then perform public._err('Soutěž nenalezena.'); end if;
  return query
  with selected_aq as (
    select aq.* from attempt_questions aq join attempts a on a.id = aq.attempt_id
    where a.competition_id = p_competition
      and (p_player is null or a.player_id = p_player)
  )
  select cq.id, cq.custom_id, cq.text,
    count(aq.id), count(*) filter (where aq.status = 'correct'), count(*) filter (where aq.status = 'wrong'),
    count(*) filter (where aq.status = 'timeout'), count(*) filter (where aq.status = 'unanswered'),
    case when count(*) filter (where aq.status in ('correct', 'wrong', 'timeout')) = 0 then null
      else round(count(*) filter (where aq.status = 'correct') * 100.0
                 / count(*) filter (where aq.status in ('correct', 'wrong', 'timeout')), 1) end,
    (select jsonb_object_agg(o ->> 'letter', jsonb_build_object('text', o ->> 'text',
        'correct', (o ->> 'id')::uuid = cq.correct_option_id,
        'count', (select count(*) from attempt_answers x join selected_aq y on y.id = x.aq_id
                  where y.cq_id = cq.id and x.option_id = (o ->> 'id')::uuid)))
       from jsonb_array_elements(cq.options) o),
    round(avg(ans.response_ms) filter (where ans.option_id is not null), 0),
    cq.category_ids
  from competition_questions cq
  left join selected_aq aq on aq.cq_id = cq.id
  left join attempt_answers ans on ans.aq_id = aq.id
  where cq.competition_id = p_competition
  group by cq.id
  order by cq.seq;
end $$;

create or replace function public.create_review_competition(p_competition uuid, p_questions uuid[], p_player uuid default null)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  c competitions%rowtype;
  v_ids uuid[]; v_count int; v_quiz uuid; v_comp uuid; v_name text; v_settings jsonb;
begin
  select * into c from competitions where id = p_competition and owner_id = v_owner and not is_test;
  if not found or c.snapshot is null then perform public._err('Soutěž nenalezena.'); end if;
  select count(distinct cq.id), coalesce(array_agg(distinct q.id) filter (where q.id is not null), '{}')
  into v_count, v_ids
  from competition_questions cq
  left join questions q on q.id = cq.source_question_id and q.owner_id = v_owner and q.status = 'active'
  where cq.competition_id = c.id and cq.id = any(p_questions)
    and exists (select 1 from attempt_questions aq join attempts a on a.id = aq.attempt_id
                where aq.cq_id = cq.id and a.competition_id = c.id and aq.status in ('wrong','timeout')
                  and (p_player is null or a.player_id = p_player));
  if cardinality(v_ids) = 0 then perform public._err('Žádná vybraná chybná otázka už není aktivní v databázi.'); end if;
  v_name := left('Opakování – ' || c.name, 200);
  v_settings := coalesce(c.snapshot -> 'settings', '{}') - 'reward_correct' - 'reward_success_text' - 'reward_failure_text'
    || jsonb_build_object('max_questions', null, 'target_correct', null);
  v_quiz := public._save_quiz_internal(v_owner, jsonb_build_object(
    'name', v_name, 'description', 'Opakování chyb ze soutěže ' || c.name,
    'mode', 'time_challenge', 'draw_mode', 'random', 'order_mode', 'shared',
    'on_exhaust', 'end', 'shuffle_options', true, 'include_ids', to_jsonb(v_ids),
    'settings', v_settings, 'theme', coalesce(c.snapshot -> 'theme', '{}')));
  insert into competitions (owner_id, quiz_id, name, class_label, visibility, show_review)
    values (v_owner, v_quiz, v_name, c.class_label, 'after_close', true) returning id into v_comp;
  return jsonb_build_object('competition_id', v_comp, 'quiz_id', v_quiz,
    'question_count', cardinality(v_ids), 'skipped', greatest(0, v_count - cardinality(v_ids)));
end $$;
revoke all on function public._accuracy_rows(uuid) from public, anon, authenticated;
revoke all on function public.accuracy_leaderboard(uuid) from public, anon, authenticated;
revoke all on function public.question_stats_filtered(uuid, uuid) from public, anon, authenticated;
revoke all on function public.create_review_competition(uuid, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.accuracy_leaderboard(uuid) to authenticated;
grant execute on function public.question_stats_filtered(uuid, uuid) to authenticated;
grant execute on function public.create_review_competition(uuid, uuid[], uuid) to authenticated;
commit;
