-- =====================================================================
-- NA LOVU – herní jádro (autoritativní server)
-- join_competition, start_attempt, attempt_state (current_question/resume),
-- submit_answer, finalize, leaderboard, živá čekárna, statistiky.
-- Všechny změny pokusu probíhají pod zámkem řádku pokusu (SELECT … FOR UPDATE).
-- =====================================================================

create or replace function public._ms(p interval)
returns bigint language sql immutable as $$ select round(extract(epoch from p) * 1000)::bigint $$;

create or replace function public._add_ms(p_ts timestamptz, p_ms bigint)
returns timestamptz language sql immutable as $$ select p_ts + make_interval(secs => p_ms / 1000.0) $$;

-- ---------------------------------------------------------------------
-- Omezení frekvence
-- ---------------------------------------------------------------------
create or replace function public._client_ip()
returns text language sql stable as $$
  select nullif(btrim(split_part(coalesce(
    (nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for'), ''), ',', 1)), '')
$$;

create or replace function public._rate_count(p_bucket text, p_subject text, p_window_s int)
returns integer language sql stable as $$
  select coalesce(sum(hits), 0)::int from public.rate_limits
  where bucket = p_bucket and subject = p_subject
    and window_start > public.app_now() - make_interval(secs => p_window_s)
$$;

create or replace function public._rate_hit(p_bucket text, p_subject text)
returns void language plpgsql as $$
declare v_w timestamptz := date_trunc('minute', public.app_now());
begin
  if p_subject is null then return; end if;
  insert into public.rate_limits (bucket, subject, window_start, hits) values (p_bucket, p_subject, v_w, 1)
  on conflict (bucket, subject, window_start) do update set hits = public.rate_limits.hits + 1;
end $$;

-- ---------------------------------------------------------------------
-- Stav soutěže
-- draft | published (naplánovaná, ještě neotevřená) | waiting (živá čekárna)
-- | running | ended | archived
-- ---------------------------------------------------------------------
create or replace function public._comp_status(c public.competitions)
returns text language plpgsql stable as $$
declare v_now timestamptz := public.app_now();
begin
  if c.status in ('draft', 'ended', 'archived') then return c.status; end if;
  if c.closes_at is not null and c.closes_at <= v_now then return 'ended'; end if;
  if c.opens_at is not null and c.opens_at > v_now then return 'published'; end if;
  if c.start_mode = 'live' and c.live_state is distinct from 'started' then return 'waiting'; end if;
  return 'running';
end $$;

-- ---------------------------------------------------------------------
-- Losování jednoho cyklu (deterministické podle semínka)
-- random:   rovnoměrně náhodná permutace celé množiny
-- balanced: průběžné vyrovnávání mezi okruhy (stejné váhy)
-- weighted: průběžné vyrovnávání podle vah učitele
-- Otázka z více okruhů se započte jednomu zvolenému okruhu a v daném
-- cyklu se již nepoužije. Vyčerpané okruhy se přerozdělí (renormalizace).
-- ---------------------------------------------------------------------
create or replace function public._plan_cycle(p_competition uuid, p_seed text, p_cycle int, p_avoid uuid)
returns jsonb language plpgsql stable as $$
declare
  v_snap jsonb;
  v_draw text;
  v_plan jsonb := '[]'::jsonb;
  v_weights jsonb;
  v_buckets jsonb := '{}'::jsonb;
  v_ptr jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_used jsonb := '{}'::jsonb;
  v_arr jsonb;
  k text; v_best text; v_best_def numeric; v_best_tie text; v_def numeric; v_tie text;
  v_wsum numeric; v_p int; v_len int; v_q text; n int := 0; v_tmp jsonb;
begin
  select snapshot into v_snap from public.competitions where id = p_competition;
  v_draw := v_snap ->> 'draw_mode';
  if v_draw = 'random' or v_draw is null then
    select coalesce(jsonb_agg(jsonb_build_object('q', id, 'c', null)
             order by md5(p_seed || ':' || p_cycle || ':' || id::text)), '[]'::jsonb)
      into v_plan from public.competition_questions where competition_id = p_competition;
  else
    v_weights := coalesce(v_snap -> 'weights', '{}'::jsonb);
    for k in select jsonb_object_keys(v_weights) order by 1 loop
      continue when coalesce((v_weights ->> k)::numeric, 0) <= 0;
      select coalesce(jsonb_agg(cq.id::text order by md5(p_seed || ':' || p_cycle || ':' || k || ':' || cq.id::text)), '[]'::jsonb)
        into v_arr
        from public.competition_questions cq
        where cq.competition_id = p_competition
          and case when k = '_' then array_length(cq.category_ids, 1) is null
                   else k::uuid = any(cq.category_ids) end;
      if jsonb_array_length(v_arr) > 0 then
        v_buckets := v_buckets || jsonb_build_object(k, v_arr);
        v_ptr := v_ptr || jsonb_build_object(k, 0);
        v_counts := v_counts || jsonb_build_object(k, 0);
      end if;
    end loop;

    loop
      v_wsum := 0;
      for k in select jsonb_object_keys(v_buckets) loop
        v_arr := v_buckets -> k;
        v_len := jsonb_array_length(v_arr);
        v_p := (v_ptr ->> k)::int;
        while v_p < v_len and v_used ? (v_arr ->> v_p) loop v_p := v_p + 1; end loop;
        v_ptr := jsonb_set(v_ptr, array[k], to_jsonb(v_p));
        if v_p < v_len then v_wsum := v_wsum + (v_weights ->> k)::numeric; end if;
      end loop;
      exit when v_wsum = 0;
      v_best := null;
      for k in select jsonb_object_keys(v_buckets) loop
        if (v_ptr ->> k)::int < jsonb_array_length(v_buckets -> k) then
          v_def := ((v_weights ->> k)::numeric / v_wsum) * (n + 1) - (v_counts ->> k)::int;
          v_tie := md5(p_seed || ':' || p_cycle || ':' || n || ':' || k);
          if v_best is null or v_def > v_best_def or (v_def = v_best_def and v_tie < v_best_tie) then
            v_best := k; v_best_def := v_def; v_best_tie := v_tie;
          end if;
        end if;
      end loop;
      v_q := (v_buckets -> v_best) ->> ((v_ptr ->> v_best)::int);
      v_used := v_used || jsonb_build_object(v_q, true);
      v_counts := jsonb_set(v_counts, array[v_best], to_jsonb((v_counts ->> v_best)::int + 1));
      v_plan := v_plan || jsonb_build_array(jsonb_build_object('q', v_q, 'c', case when v_best = '_' then null else v_best end));
      n := n + 1;
    end loop;
  end if;

  -- bez okamžitého opakování poslední otázky předchozího cyklu
  if p_avoid is not null and jsonb_array_length(v_plan) > 1 and (v_plan -> 0 ->> 'q')::uuid = p_avoid then
    v_tmp := v_plan -> 0;
    v_plan := jsonb_set(v_plan, '{0}', v_plan -> 1);
    v_plan := jsonb_set(v_plan, '{1}', v_tmp);
  end if;
  return v_plan;
end $$;

create or replace function public._shared_cycle(p_competition uuid, p_cycle int)
returns jsonb language plpgsql as $$
declare v_plan jsonb; v_prev jsonb; v_avoid uuid; v_seed text;
begin
  select plan into v_plan from public.competition_cycles where competition_id = p_competition and cycle = p_cycle;
  if v_plan is not null then return v_plan; end if;
  if p_cycle > 1 then
    v_prev := public._shared_cycle(p_competition, p_cycle - 1);
    if jsonb_array_length(v_prev) > 0 then
      v_avoid := (v_prev -> (jsonb_array_length(v_prev) - 1) ->> 'q')::uuid;
    end if;
  end if;
  select shared_seed into v_seed from public.competitions where id = p_competition;
  v_plan := public._plan_cycle(p_competition, v_seed, p_cycle, v_avoid);
  insert into public.competition_cycles (competition_id, cycle, plan) values (p_competition, p_cycle, v_plan)
    on conflict do nothing;
  select plan into v_plan from public.competition_cycles where competition_id = p_competition and cycle = p_cycle;
  return v_plan;
end $$;

-- ---------------------------------------------------------------------
-- Ukončení pokusu
-- ---------------------------------------------------------------------
create or replace function public._finalize(p_attempt uuid, p_at timestamptz, p_reason text)
returns void language plpgsql as $$
declare
  a public.attempts%rowtype;
  v_mode text;
  v_unans int;
  v_success boolean;
  v_abandoned boolean;
  v_status text;
begin
  select * into a from public.attempts where id = p_attempt;
  if a.status <> 'active' then return; end if;
  select snapshot ->> 'mode' into v_mode from public.competitions where id = a.competition_id;
  update public.attempt_questions set status = 'unanswered', resolved_at = p_at
    where attempt_id = p_attempt and status = 'pending';
  get diagnostics v_unans = row_count;
  v_success := case when v_mode = 'survive' then p_reason = 'target_reached' else null end;
  v_abandoned := p_reason in ('time_up', 'real_limit')
    and not exists (select 1 from public.attempt_answers x where x.attempt_id = p_attempt and x.option_id is not null);
  v_status := case when p_reason = 'teacher_ended' then 'interrupted' else 'finished' end;
  update public.attempts set
    status = v_status,
    ended_at = p_at,
    end_reason = p_reason,
    unanswered = unanswered + v_unans,
    real_time_ms = greatest(0, public._ms(p_at - started_at)),
    success = v_success,
    abandoned = v_abandoned,
    eligible = (v_status = 'finished' and not v_abandoned and (v_mode <> 'survive' or v_success))
  where id = p_attempt;
end $$;

-- Zapíše vyhodnocení jedné otázky (odpověď nebo vypršení limitu otázky) a časovou transakci.
create or replace function public._apply_result(p_attempt uuid, p_aq uuid, p_option uuid, p_correct boolean,
  p_at timestamptz, p_kind text, p_key text)
returns void language plpgsql as $$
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
  elsif v_after = 0 then
    perform public._finalize(p_attempt, p_at, 'time_up');
  end if;
end $$;

-- Zpracuje uplynulý čas: vypršení limitu otázky a vypršení celého pokusu.
-- Volající musí držet zámek řádku pokusu.
create or replace function public._tick(p_attempt uuid, p_now timestamptz)
returns void language plpgsql as $$
declare
  a public.attempts%rowtype;
  aq public.attempt_questions%rowtype;
  v_end timestamptz;
begin
  select * into a from public.attempts where id = p_attempt;
  if a.status <> 'active' or p_now < a.started_at then return; end if;
  if a.current_aq_id is not null then
    select * into aq from public.attempt_questions where id = a.current_aq_id;
    v_end := least(a.deadline_at, coalesce(a.real_limit_at, 'infinity'::timestamptz));
    if aq.status = 'pending' and aq.question_deadline_at is not null
       and aq.question_deadline_at <= p_now and aq.question_deadline_at < v_end then
      perform public._apply_result(p_attempt, aq.id, null, false, aq.question_deadline_at, 'timeout', null);
      select * into a from public.attempts where id = p_attempt;
      if a.status <> 'active' then return; end if;
    end if;
  end if;
  v_end := least(a.deadline_at, coalesce(a.real_limit_at, 'infinity'::timestamptz));
  if p_now >= v_end then
    perform public._finalize(p_attempt, v_end,
      case when a.real_limit_at is not null and a.real_limit_at < a.deadline_at then 'real_limit' else 'time_up' end);
  end if;
end $$;

-- Zobrazí další otázku (nebo ukončí pokus při vyčerpání).
create or replace function public._advance(p_attempt uuid, p_now timestamptz)
returns void language plpgsql as $$
declare
  a public.attempts%rowtype;
  v_snap jsonb;
  v_plan jsonb; v_pos int; v_cycle int;
  v_item jsonb; v_cq uuid; v_opts jsonb; v_order uuid[]; v_aq uuid; v_qlim int;
begin
  select * into a from public.attempts where id = p_attempt;
  select snapshot into v_snap from public.competitions where id = a.competition_id;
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

-- Stav pokusu pro klienta. Klíč správné odpovědi jen u již vyhodnocené otázky.
create or replace function public._state(p_attempt uuid, p_now timestamptz)
returns jsonb language plpgsql stable as $$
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
      'shown_at', aq.shown_at, 'question_deadline_at', aq.question_deadline_at,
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
    'feedback_ms', (v_snap #>> '{settings,feedback_ms}')::int,
    'end_reason', a.end_reason, 'success', a.success, 'real_time_ms', a.real_time_ms, 'ended_at', a.ended_at,
    'question', v_q);
end $$;

-- Načte pokus hráče se zámkem. Vyvolá chybu, pokud nepatří volajícímu.
create or replace function public._lock_my_attempt(p_attempt uuid)
returns public.attempts language plpgsql as $$
declare a public.attempts%rowtype;
begin
  if auth.uid() is null then raise exception 'Nepřihlášený hráč.' using errcode = '42501'; end if;
  select at.* into a from public.attempts at
    join public.competition_players p on p.id = at.player_id
    where at.id = p_attempt and p.user_id = auth.uid()
    for update of at;
  if not found then raise exception 'Pokus nenalezen.' using errcode = 'P0001'; end if;
  return a;
end $$;

-- ---------------------------------------------------------------------
-- Veřejné herní funkce
-- ---------------------------------------------------------------------

-- current_question + resume: vrátí přesný stav, případně zobrazí další otázku.
create or replace function public.attempt_state(p_attempt uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype := public._lock_my_attempt(p_attempt);
  v_now timestamptz := public.app_now();
  aq public.attempt_questions%rowtype;
begin
  perform public._tick(a.id, v_now);
  select * into a from attempts where id = a.id;
  if a.status = 'active' and v_now >= a.started_at then
    if a.current_aq_id is null then
      perform public._advance(a.id, v_now);
    else
      select * into aq from attempt_questions where id = a.current_aq_id;
      if aq.status <> 'pending' and v_now >= aq.feedback_until then
        perform public._advance(a.id, v_now);
      end if;
    end if;
  end if;
  update attempts set last_seen_at = v_now where id = a.id;
  update competition_players set last_seen_at = v_now where id = a.player_id;
  return public._state(a.id, v_now);
end $$;

create or replace function public.submit_answer(p_attempt uuid, p_aq uuid, p_option uuid, p_key text)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype := public._lock_my_attempt(p_attempt);
  v_now timestamptz := public.app_now();
  aq public.attempt_questions%rowtype;
  v_correct uuid;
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
  if not (p_option = any(aq.option_order)) then perform public._err('Neplatná odpověď.'); end if;

  select correct_option_id into v_correct from competition_questions where id = aq.cq_id;
  perform public._apply_result(a.id, aq.id, p_option, p_option = v_correct, v_now, 'answer', p_key);
  update attempts set last_seen_at = v_now where id = a.id;
  return public._state(a.id, v_now);
end $$;

-- Výslovná finalizace (např. po vypršení na klientovi); jen zpracuje čas.
create or replace function public.finalize_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype := public._lock_my_attempt(p_attempt);
  v_now timestamptz := public.app_now();
begin
  perform public._tick(a.id, v_now);
  return public._state(a.id, v_now);
end $$;

-- Připojení hráče kódem PIN nebo tokenem z odkazu/QR.
create or replace function public.join_competition(p_code text, p_nickname text, p_access_code text default null)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := regexp_replace(coalesce(p_code, ''), '\s', '', 'g');
  v_ip text := public._client_ip();
  c public.competitions%rowtype;
  v_status text;
  v_nick text := left(public._clean_text(p_nickname), 30);
  v_player public.competition_players%rowtype;
  v_ac public.competition_access_codes%rowtype;
  v_other public.competition_players%rowtype;
begin
  if v_uid is null then raise exception 'Nejprve je potřeba anonymní relace.' using errcode = '42501'; end if;
  if public._rate_count('join_fail', v_uid::text, 600) >= 10
     or (v_ip is not null and public._rate_count('join_fail_ip', v_ip, 600) >= 60) then
    perform public._err('Příliš mnoho neúspěšných pokusů. Zkuste to znovu za 10 minut.');
  end if;
  if v_code ~ '^[0-9]{6}$' then
    select * into c from competitions where pin = v_code and status = 'published' and not is_test;
  elsif char_length(v_code) between 10 and 64 then
    select * into c from competitions where join_token = v_code;
  end if;
  if c.id is null then
    perform public._rate_hit('join_fail', v_uid::text);
    perform public._rate_hit('join_fail_ip', v_ip);
    -- zápis omezení musí přetrvat, proto chybu vracíme jako výsledek, ne výjimkou
    return jsonb_build_object('error', 'Soutěž s tímto kódem nebyla nalezena.');
  end if;
  v_status := public._comp_status(c);
  if v_status in ('ended', 'archived') then return jsonb_build_object('error', 'Soutěž je ukončená.'); end if;
  if v_status = 'draft' then return jsonb_build_object('error', 'Soutěž ještě není publikovaná.'); end if;

  select * into v_player from competition_players where competition_id = c.id and user_id = v_uid;

  if c.require_access_code and not (c.is_test and c.owner_id = v_uid) then
    select * into v_ac from competition_access_codes
      where competition_id = c.id and code_hash = public._code_hash(c.id, p_access_code);
    if v_ac.id is null then
      perform public._rate_hit('join_fail', v_uid::text);
      perform public._rate_hit('join_fail_ip', v_ip);
      return jsonb_build_object('error', 'Neplatný individuální kód.');
    end if;
    select * into v_other from competition_players where access_code_id = v_ac.id for update;
    if v_other.id is not null then
      if v_other.removed then return jsonb_build_object('error', 'Učitel vás z této soutěže odebral.'); end if;
      if v_other.user_id is distinct from v_uid then
        -- návrat z jiného zařízení: kód převezme nová relace, limity zůstávají vázané na kód
        if v_player.id is not null then
          if exists (select 1 from attempts where player_id = v_player.id) then
            return jsonb_build_object('error', 'Toto zařízení už v soutěži hraje pod jiným jménem.');
          end if;
          delete from competition_players where id = v_player.id;
        end if;
        update competition_players set user_id = v_uid where id = v_other.id;
      end if;
      v_player := v_other;
    else
      if c.start_mode = 'live' and c.live_state = 'started' then
        return jsonb_build_object('error', 'Živá soutěž už začala, nové hráče nelze přijmout.');
      end if;
      if v_player.id is not null then
        if exists (select 1 from attempts where player_id = v_player.id) then
          return jsonb_build_object('error', 'Toto zařízení už v soutěži hraje pod jiným jménem.');
        end if;
        delete from competition_players where id = v_player.id;
      end if;
      insert into competition_players (competition_id, user_id, nickname, access_code_id)
        values (c.id, v_uid, coalesce(v_nick, v_ac.label), v_ac.id) returning * into v_player;
    end if;
  else
    if v_player.id is not null then
      if v_player.removed then return jsonb_build_object('error', 'Učitel vás z této soutěže odebral.'); end if;
      if v_nick is not null and v_nick <> v_player.nickname
         and not exists (select 1 from attempts where player_id = v_player.id) then
        update competition_players set nickname = v_nick where id = v_player.id;
      end if;
    else
      if v_nick is null then return jsonb_build_object('error', 'Zadejte jméno nebo přezdívku.'); end if;
      if c.start_mode = 'live' and c.live_state = 'started' then
        return jsonb_build_object('error', 'Živá soutěž už začala, nové hráče nelze přijmout.');
      end if;
      if (select count(*) from competition_players where competition_id = c.id) >= 2000 then
        return jsonb_build_object('error', 'Soutěž dosáhla maximálního počtu hráčů.');
      end if;
      insert into competition_players (competition_id, user_id, nickname)
        values (c.id, v_uid, v_nick) returning * into v_player;
    end if;
  end if;
  return jsonb_build_object('competition_id', c.id, 'player_id', v_player.id);
end $$;

-- Veřejné informace o soutěži pro připojeného hráče (bez otázek a klíčů).
create or replace function public.competition_info(p_competition uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c public.competitions%rowtype;
  p public.competition_players%rowtype;
  v_used int; v_allowed int; v_active uuid; v_status text; v_best jsonb;
begin
  select * into c from competitions where id = p_competition;
  select * into p from competition_players where competition_id = p_competition and user_id = auth.uid();
  if c.id is null or p.id is null then perform public._err('Do této soutěže nejste připojeni.'); end if;
  v_status := public._comp_status(c);
  select count(*) into v_used from attempts where player_id = p.id;
  v_allowed := case when c.attempts_limit is null then null else c.attempts_limit + p.extra_attempts end;
  select id into v_active from attempts where player_id = p.id and status = 'active';
  select to_jsonb(b) into v_best from (
    select correct, wrong, real_time_ms, success, attempt_no from attempts
    where player_id = p.id and eligible
    order by case when c.snapshot ->> 'mode' = 'survive' then real_time_ms else 0 end,
             correct desc, wrong, real_time_ms, attempt_no limit 1) b;
  return jsonb_build_object(
    'competition_id', c.id, 'name', c.name, 'class_label', c.class_label, 'status', v_status,
    'start_mode', c.start_mode, 'live_state', c.live_state, 'live_start_at', c.live_start_at,
    'server_now', public.app_now(), 'opens_at', c.opens_at, 'closes_at', c.closes_at, 'is_test', c.is_test,
    'rules', jsonb_build_object('mode', c.snapshot ->> 'mode', 'settings', c.snapshot -> 'settings',
       'on_exhaust', c.snapshot ->> 'on_exhaust', 'question_count', (c.snapshot ->> 'question_count')::int),
    'theme', coalesce(c.snapshot -> 'theme', '{}'::jsonb),
    'player', jsonb_build_object('id', p.id, 'nickname', p.nickname, 'ready', p.ready, 'removed', p.removed),
    'attempts_used', v_used, 'attempts_allowed', v_allowed,
    'attempts_remaining', case when v_allowed is null then null else greatest(0, v_allowed - v_used) end,
    'active_attempt_id', v_active, 'visibility', c.visibility, 'results_published', c.results_published,
    'show_review', c.show_review, 'best', v_best);
end $$;

create or replace function public.set_ready(p_competition uuid, p_ready boolean)
returns void language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  update competition_players set ready = p_ready, last_seen_at = public.app_now()
    where competition_id = p_competition and user_id = auth.uid() and not removed;
end $$;

create or replace function public.start_attempt(p_competition uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  p public.competition_players%rowtype;
  c public.competitions%rowtype;
  v_status text; v_used int; v_allowed int; v_active uuid; v_now timestamptz; v_start timestamptz;
  s jsonb; v_id uuid;
begin
  select * into p from competition_players where competition_id = p_competition and user_id = auth.uid() for update;
  if p.id is null then perform public._err('Do této soutěže nejste připojeni.'); end if;
  if p.removed then perform public._err('Učitel vás z této soutěže odebral.'); end if;
  select * into c from competitions where id = p_competition;
  select id into v_active from attempts where player_id = p.id and status = 'active';
  if v_active is not null then
    return public.attempt_state(v_active);   -- obnova, nikoli nový pokus
  end if;
  v_status := public._comp_status(c);
  if v_status = 'published' then perform public._err('Soutěž ještě není otevřená.'); end if;
  if v_status = 'waiting' then perform public._err('Čeká se na spuštění soutěže učitelem.'); end if;
  if v_status <> 'running' then perform public._err('Soutěž je ukončená a nepřijímá nové pokusy.'); end if;
  select count(*) into v_used from attempts where player_id = p.id;
  v_allowed := case when c.attempts_limit is null then null else c.attempts_limit + p.extra_attempts end;
  if v_allowed is not null and v_used >= v_allowed then
    perform public._err('Vyčerpali jste povolený počet pokusů.');
  end if;
  v_now := public.app_now();
  v_start := v_now + interval '3 seconds';   -- odpočet 3–2–1
  s := c.snapshot -> 'settings';
  insert into attempts (competition_id, player_id, attempt_no, started_at, deadline_at, real_limit_at, last_seen_at)
    values (c.id, p.id, v_used + 1, v_start, v_start + make_interval(secs => (s ->> 'initial_time_s')::int),
      case when s ->> 'real_limit_s' is not null then v_start + make_interval(secs => (s ->> 'real_limit_s')::int) end,
      v_now)
    returning id into v_id;
  return public._state(v_id, v_now);
end $$;

-- Živý start: učitel spustí synchronizovaný odpočet pro všechny hráče v čekárně.
create or replace function public.start_live(p_competition uuid, p_lead_seconds int default 5)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c public.competitions%rowtype;
  v_now timestamptz := public.app_now();
  v_start timestamptz;
  s jsonb; v_n int;
begin
  perform public._require_teacher();
  select * into c from competitions where id = p_competition and owner_id = auth.uid() for update;
  if c.id is null then perform public._err('Soutěž nenalezena.'); end if;
  if c.status <> 'published' or c.start_mode <> 'live' then perform public._err('Soutěž není živá publikovaná soutěž.'); end if;
  if c.live_state = 'started' then perform public._err('Soutěž už byla spuštěna.'); end if;
  if public._comp_status(c) = 'published' then perform public._err('Soutěž ještě není otevřená (termín zahájení).'); end if;
  v_start := v_now + make_interval(secs => greatest(3, least(p_lead_seconds, 30)));
  s := c.snapshot -> 'settings';
  perform set_config('app.internal', 'on', true);
  update competitions set live_state = 'started', live_start_at = v_start where id = c.id;
  perform set_config('app.internal', 'off', true);
  insert into attempts (competition_id, player_id, attempt_no, started_at, deadline_at, real_limit_at)
    select c.id, p.id, (select count(*) from attempts x where x.player_id = p.id) + 1, v_start,
      v_start + make_interval(secs => (s ->> 'initial_time_s')::int),
      case when s ->> 'real_limit_s' is not null then v_start + make_interval(secs => (s ->> 'real_limit_s')::int) end
    from competition_players p
    where p.competition_id = c.id and not p.removed
      and not exists (select 1 from attempts x where x.player_id = p.id and x.status = 'active');
  get diagnostics v_n = row_count;
  return jsonb_build_object('live_start_at', v_start, 'server_now', v_now, 'players', v_n);
end $$;

-- Ruční ukončení soutěže; rozehrané pokusy se finalizují jako přerušené (mimo žebříček).
create or replace function public.end_competition(p_competition uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c public.competitions%rowtype;
  v_now timestamptz := public.app_now();
  r record; v_n int := 0;
begin
  perform public._require_teacher();
  select * into c from competitions where id = p_competition and owner_id = auth.uid() for update;
  if c.id is null then perform public._err('Soutěž nenalezena.'); end if;
  if c.status not in ('published', 'ended') then perform public._err('Soutěž neběží.'); end if;
  for r in select id from attempts where competition_id = c.id and status = 'active' order by id for update loop
    perform public._tick(r.id, v_now);       -- co už skončilo časem, skončí řádně
    if (select status from attempts where id = r.id) = 'active' then
      perform public._finalize(r.id, v_now, 'teacher_ended');
      v_n := v_n + 1;
    end if;
  end loop;
  perform set_config('app.internal', 'on', true);
  update competitions set status = 'ended', ended_at = coalesce(ended_at, v_now), pin = null where id = c.id;
  perform set_config('app.internal', 'off', true);
  return jsonb_build_object('interrupted', v_n);
end $$;

-- ---------------------------------------------------------------------
-- SCORE
-- ---------------------------------------------------------------------
create or replace function public._leaderboard_rows(p_competition uuid)
returns table (place bigint, player_id uuid, nickname text, attempt_id uuid, correct int, wrong int,
               accuracy numeric, real_time_ms bigint, user_id uuid)
language sql stable as $$
  with c as (select snapshot ->> 'mode' as mode from public.competitions where id = p_competition),
  best as (
    select distinct on (a.player_id) a.*
    from public.attempts a join public.competition_players p on p.id = a.player_id
    where a.competition_id = p_competition and a.eligible and not p.removed
    order by a.player_id,
      case when (select mode from c) = 'survive' then a.real_time_ms else 0 end,
      a.correct desc, a.wrong, a.real_time_ms, a.attempt_no
  )
  select
    case when (select mode from c) = 'survive'
      then rank() over (order by b.real_time_ms, b.wrong)
      else rank() over (order by b.correct desc, b.wrong) end,
    b.player_id, p.nickname, b.id, b.correct, b.wrong,
    case when b.correct + b.wrong = 0 then null else round(b.correct * 100.0 / (b.correct + b.wrong), 1) end,
    b.real_time_ms, p.user_id
  from best b join public.competition_players p on p.id = b.player_id
  order by 1, p.nickname
$$;

create or replace function public.leaderboard(p_competition uuid)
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
      'attempt_id', case when v_owner then r.attempt_id end)), '[]'::jsonb)
    into v_rows from public._leaderboard_rows(p_competition) r;
  return jsonb_build_object('visible', true, 'mode', c.snapshot ->> 'mode', 'competition_name', c.name,
    'class_label', c.class_label, 'status', public._comp_status(c), 'rows', v_rows, 'server_now', public.app_now());
end $$;

-- Individuální výsledek pokusu (hráč vlastní pokus, učitel libovolný ve své soutěži)
create or replace function public.attempt_result(p_attempt uuid)
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  a public.attempts%rowtype;
  p public.competition_players%rowtype;
  c public.competitions%rowtype;
  v_owner boolean;
  v_lb jsonb; v_place bigint; v_best jsonb; v_review jsonb := null; v_allowed int; v_used int;
begin
  select * into a from attempts where id = p_attempt;
  if a.id is null then perform public._err('Pokus nenalezen.'); end if;
  select * into p from competition_players where id = a.player_id;
  select * into c from competitions where id = a.competition_id;
  v_owner := public._owns_competition(c.id);
  if not v_owner and p.user_id is distinct from auth.uid() then perform public._err('Pokus nenalezen.'); end if;
  if a.status = 'active' then
    return jsonb_build_object('status', 'active');
  end if;
  v_lb := public.leaderboard(c.id);
  if (v_lb ->> 'visible')::boolean then
    select r.place into v_place from public._leaderboard_rows(c.id) r where r.player_id = p.id;
  end if;
  select to_jsonb(b) into v_best from (
    select id, correct, wrong, real_time_ms, success, attempt_no from attempts
    where player_id = p.id and eligible
    order by case when c.snapshot ->> 'mode' = 'survive' then real_time_ms else 0 end,
             correct desc, wrong, real_time_ms, attempt_no limit 1) b;
  if c.show_review or v_owner then
    select jsonb_agg(jsonb_build_object(
        'seq', aq.seq, 'text', cq.text, 'status', aq.status, 'explanation', cq.explanation,
        'image_path', cq.image_path,
        'options', (select jsonb_agg(jsonb_build_object('id', o ->> 'id', 'text', o ->> 'text') order by ord.n)
                    from unnest(aq.option_order) with ordinality as ord(oid, n)
                    join jsonb_array_elements(cq.options) o on (o ->> 'id')::uuid = ord.oid),
        'selected_option_id', ans.option_id, 'correct_option_id', cq.correct_option_id,
        'delta_ms', tt.applied_delta_ms) order by aq.seq)
      into v_review
      from attempt_questions aq
      join competition_questions cq on cq.id = aq.cq_id
      left join attempt_answers ans on ans.aq_id = aq.id
      left join time_transactions tt on tt.aq_id = aq.id
      where aq.attempt_id = a.id;
  end if;
  select count(*) into v_used from attempts where player_id = p.id;
  v_allowed := case when c.attempts_limit is null then null else c.attempts_limit + p.extra_attempts end;
  return jsonb_build_object(
    'attempt_id', a.id, 'competition_id', c.id, 'competition_name', c.name, 'nickname', p.nickname,
    'mode', c.snapshot ->> 'mode', 'target_correct', (c.snapshot #>> '{settings,target_correct}')::int,
    'status', a.status, 'attempt_no', a.attempt_no, 'correct', a.correct, 'wrong', a.wrong,
    'unanswered', a.unanswered, 'total', a.correct + a.wrong + a.unanswered,
    'accuracy', case when a.correct + a.wrong = 0 then null else round(a.correct * 100.0 / (a.correct + a.wrong), 1) end,
    'real_time_ms', a.real_time_ms, 'bonus_ms', a.bonus_ms, 'penalty_ms', a.penalty_ms,
    'end_reason', a.end_reason, 'success', a.success, 'eligible', a.eligible, 'abandoned', a.abandoned,
    'started_at', a.started_at, 'ended_at', a.ended_at,
    'personal_best', v_best, 'is_personal_best', (v_best ->> 'id')::uuid = a.id,
    'attempts_used', v_used, 'attempts_allowed', v_allowed,
    'attempts_remaining', case when v_allowed is null then null else greatest(0, v_allowed - v_used) end,
    'place', v_place, 'leaderboard_visible', (v_lb ->> 'visible')::boolean,
    'competition_status', public._comp_status(c), 'review', v_review);
end $$;

create or replace function public.my_attempts(p_competition uuid)
returns jsonb language sql stable security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('attempt_id', a.id, 'attempt_no', a.attempt_no, 'status', a.status,
      'correct', a.correct, 'wrong', a.wrong, 'real_time_ms', a.real_time_ms, 'success', a.success,
      'end_reason', a.end_reason, 'eligible', a.eligible, 'started_at', a.started_at) order by a.attempt_no), '[]'::jsonb)
  from attempts a join competition_players p on p.id = a.player_id
  where a.competition_id = p_competition and p.user_id = auth.uid()
$$;

-- ---------------------------------------------------------------------
-- Zkušební hra učitele (nezapočítává se do výsledků)
-- ---------------------------------------------------------------------
create or replace function public.test_quiz(p_quiz uuid)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_owner uuid := public._require_teacher();
  v_id uuid; v_res jsonb; v_name text;
begin
  select name into v_name from quizzes where id = p_quiz and owner_id = v_owner;
  if v_name is null then perform public._err('Kvíz nenalezen.'); end if;
  delete from competitions where owner_id = v_owner and is_test and quiz_id = p_quiz;
  insert into competitions (owner_id, quiz_id, name, visibility, is_test)
    values (v_owner, p_quiz, left('Zkouška: ' || v_name, 200), 'teacher_only', true)
    returning id into v_id;
  v_res := public._publish_snapshot(v_id, v_owner, p_quiz);
  perform set_config('app.internal', 'on', true);
  update competitions set status = 'published', snapshot = v_res -> 'snapshot',
    join_token = public._random_code(20, 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'),
    shared_seed = encode(gen_random_bytes(16), 'hex'), published_at = public.app_now()
  where id = v_id;
  perform set_config('app.internal', 'off', true);
  insert into competition_players (competition_id, user_id, nickname) values (v_id, v_owner, 'Učitel (zkouška)');
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- Statistiky (jen vlastník; zkušební soutěže se nepočítají)
-- ---------------------------------------------------------------------
create or replace function public.competition_stats(p_competition uuid)
returns jsonb language plpgsql stable security definer
set search_path = public, extensions, pg_temp
as $$
declare v jsonb; v_mode text;
begin
  if not public._owns_competition(p_competition) then perform public._err('Soutěž nenalezena.'); end if;
  select snapshot ->> 'mode' into v_mode from competitions where id = p_competition;
  select jsonb_build_object(
    'mode', v_mode,
    'players', (select count(*) from competition_players where competition_id = p_competition),
    'attempts', count(*),
    'finished', count(*) filter (where status = 'finished'),
    'interrupted', count(*) filter (where status = 'interrupted'),
    'active', count(*) filter (where status = 'active'),
    'abandoned', count(*) filter (where abandoned),
    'successful', case when v_mode = 'survive' then count(*) filter (where success) end,
    'unsuccessful', case when v_mode = 'survive' then count(*) filter (where status = 'finished' and not coalesce(success, false)) end,
    'avg_correct', round(avg(correct) filter (where status <> 'active'), 2),
    'avg_wrong', round(avg(wrong) filter (where status <> 'active'), 2),
    'avg_accuracy', round(avg(case when correct + wrong > 0 then correct * 100.0 / (correct + wrong) end) filter (where status <> 'active'), 1),
    'best_correct', max(correct) filter (where eligible),
    'best_time_ms', case when v_mode = 'survive' then min(real_time_ms) filter (where success) end)
  into v from attempts where competition_id = p_competition;
  return v;
end $$;

create or replace function public.question_stats(p_competition uuid)
returns table (cq_id uuid, custom_id text, text text, shown bigint, correct bigint, wrong bigint,
  timeouts bigint, unanswered bigint, accuracy numeric, option_counts jsonb, avg_response_ms numeric, category_ids uuid[])
language plpgsql stable security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not public._owns_competition(p_competition) then perform public._err('Soutěž nenalezena.'); end if;
  return query
  select cq.id, cq.custom_id, cq.text,
    count(aq.id), count(*) filter (where aq.status = 'correct'), count(*) filter (where aq.status = 'wrong'),
    count(*) filter (where aq.status = 'timeout'), count(*) filter (where aq.status = 'unanswered'),
    case when count(*) filter (where aq.status in ('correct', 'wrong', 'timeout')) = 0 then null
      else round(count(*) filter (where aq.status = 'correct') * 100.0
                 / count(*) filter (where aq.status in ('correct', 'wrong', 'timeout')), 1) end,
    (select jsonb_object_agg(o ->> 'letter', jsonb_build_object('text', o ->> 'text',
        'correct', (o ->> 'id')::uuid = cq.correct_option_id,
        'count', (select count(*) from attempt_answers x join attempt_questions y on y.id = x.aq_id
                  where y.cq_id = cq.id and x.option_id = (o ->> 'id')::uuid)))
       from jsonb_array_elements(cq.options) o),
    round(avg(ans.response_ms) filter (where ans.option_id is not null), 0),
    cq.category_ids
  from competition_questions cq
  left join attempt_questions aq on aq.cq_id = cq.id
  left join attempt_answers ans on ans.aq_id = aq.id
  where cq.competition_id = p_competition
  group by cq.id
  order by cq.seq;
end $$;

create or replace function public.category_stats(p_competition uuid)
returns table (category_id uuid, name text, shown bigint, correct bigint, wrong bigint, accuracy numeric, overlap boolean)
language plpgsql stable security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not public._owns_competition(p_competition) then perform public._err('Soutěž nenalezena.'); end if;
  return query
  with cats as (
    select (x ->> 'id')::uuid as id, x ->> 'name' as name
    from competitions c, jsonb_array_elements(coalesce(c.snapshot -> 'categories', '[]')) x
    where c.id = p_competition
  )
  select cats.id, cats.name,
    count(aq.id), count(*) filter (where aq.status = 'correct'),
    count(*) filter (where aq.status in ('wrong', 'timeout')),
    case when count(*) filter (where aq.status in ('correct', 'wrong', 'timeout')) = 0 then null
      else round(count(*) filter (where aq.status = 'correct') * 100.0
                 / count(*) filter (where aq.status in ('correct', 'wrong', 'timeout')), 1) end,
    bool_or(array_length(cq.category_ids, 1) > 1)
  from cats
  left join competition_questions cq on cq.competition_id = p_competition and cats.id = any(cq.category_ids)
  left join attempt_questions aq on aq.cq_id = cq.id
  group by cats.id, cats.name
  order by cats.name;
end $$;

-- ---------------------------------------------------------------------
-- Plánované úlohy (volá pg_cron nebo Edge Function se service role)
-- ---------------------------------------------------------------------
create or replace function public.finalize_expired()
returns integer language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare r record; v_n int := 0; v_now timestamptz := public.app_now();
begin
  for r in
    select a.id from attempts a
    left join attempt_questions aq on aq.id = a.current_aq_id
    where a.status = 'active'
      and (least(a.deadline_at, coalesce(a.real_limit_at, 'infinity'::timestamptz)) <= v_now
           or (aq.status = 'pending' and aq.question_deadline_at <= v_now))
    for update of a skip locked
  loop
    perform public._tick(r.id, v_now);
    v_n := v_n + 1;
  end loop;
  perform set_config('app.internal', 'on', true);
  update competitions set status = 'ended', ended_at = coalesce(ended_at, closes_at), pin = null
    where status = 'published' and closes_at is not null and closes_at <= v_now;
  perform set_config('app.internal', 'off', true);
  return v_n;
end $$;

create or replace function public.cleanup_retention()
returns jsonb language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare v_comp int; v_test int; v_anon int := 0; v_rl int;
begin
  delete from competitions c using profiles p
    where p.id = c.owner_id and c.status in ('ended', 'archived') and not c.is_test
      and coalesce(c.ended_at, c.updated_at) < public.app_now() - make_interval(days => p.retention_days);
  get diagnostics v_comp = row_count;
  delete from competitions where is_test and created_at < public.app_now() - interval '2 days';
  get diagnostics v_test = row_count;
  delete from rate_limits where window_start < public.app_now() - interval '1 day';
  get diagnostics v_rl = row_count;
  begin
    delete from auth.users u
      where u.is_anonymous and u.created_at < public.app_now() - interval '30 days'
        and not exists (select 1 from attempts a join competition_players p on p.id = a.player_id
                        where p.user_id = u.id and a.status = 'active');
    get diagnostics v_anon = row_count;
  exception when others then
    v_anon := -1;   -- bez oprávnění k auth.users: úklid anonymních účtů provede Edge Function
  end;
  return jsonb_build_object('competitions', v_comp, 'tests', v_test, 'anonymous_users', v_anon, 'rate_limits', v_rl);
end $$;
