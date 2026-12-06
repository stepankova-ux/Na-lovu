begin;
create or replace function public.normalize_settings(p_mode text, p jsonb)
returns jsonb language plpgsql immutable security definer
set search_path = public, pg_temp
as $$
declare
  d jsonb := public.default_settings(p_mode);
  s jsonb := d || coalesce(p, '{}'::jsonb);
  v_initial int; v_bonus int; v_penalty int; v_cap int; v_real int; v_qlim int; v_fb int; v_target int;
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
    'target_correct', v_target) || case when p_mode = 'time_challenge' and public._int_or_null(s, 'reward_correct') is not null then jsonb_build_object('reward_correct', public._int_or_null(s, 'reward_correct'), 'reward_success_text', left(coalesce(s->>'reward_success_text', 'Gratulujeme! Získáváš drobnou odměnu.'),300), 'reward_failure_text', left(coalesce(s->>'reward_failure_text', 'Nevadí, zkus to ještě jednou!'),300)) else '{}'::jsonb end;
end $$;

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
    'next_player_token', case when not c.require_access_code and not c.is_test and c.start_mode = 'self' and c.snapshot ->> 'mode' = 'time_challenge' and c.snapshot #>> '{settings,reward_correct}' is not null and v_status = 'running' then c.join_token else null end,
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
commit;
