import { describe, test, expect, beforeAll } from 'vitest';
import {
  createDb, createUser, rpc, sqlAs, sql, setupTeacherWithQuestions, createQuiz, createCompetition,
  begin, answer, answerAndNext, advance, correctOption, key, type Db, type User,
} from './harness';

let db: Db;
beforeAll(async () => { db = await createDb(); });

async function compWith(settings: Record<string, unknown>, extra: Record<string, unknown> = {}, count = 30, compExtra: Record<string, unknown> = {}) {
  const A = await setupTeacherWithQuestions(db, { count });
  const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, settings, ...extra });
  const comp = await createCompetition(db, A.teacher, quiz, compExtra);
  return { A, quiz, comp };
}

async function player(comp: { pin: string }, name = 'Hráč') {
  const p = await createUser(db, true);
  await rpc(db, p, 'join_competition', comp.pin, name, null);
  return p;
}

describe('Časová výzva (A)', () => {
  test('výchozí hodnoty: 60 s, bonus 0, trest 3 s, limit 300 s, zpětná vazba 1 s', async () => {
    const t = await createUser(db, false);
    const s = await rpc(db, t, 'normalize_settings', 'time_challenge', {});
    expect(s).toMatchObject({ initial_time_s: 60, bonus_s: 0, penalty_s: 3, cap_s: null, real_limit_s: 300, feedback_ms: 1000, question_limit_s: null, target_correct: null });
    const b = await rpc(db, t, 'normalize_settings', 'survive', {});
    expect(b).toMatchObject({ initial_time_s: 30, bonus_s: 5, penalty_s: 3, target_correct: 10, real_limit_s: 300 });
    await expect(rpc(db, t, 'normalize_settings', 'survive', { target_correct: 0 })).rejects.toThrow(/Cíl/);
    await expect(rpc(db, t, 'normalize_settings', 'time_challenge', { initial_time_s: 30, cap_s: 20 })).rejects.toThrow(/Strop/);
    await expect(rpc(db, t, 'normalize_settings', 'time_challenge', { bonus_s: -1 })).rejects.toThrow(/Bonus/);
  });

  test('odpočet 3–2–1, počítadla, trest a bonus, žádný minimální cíl', async () => {
    const { comp } = await compWith({ initial_time_s: 60, bonus_s: 2, penalty_s: 3 });
    const p = await player(comp);
    const st0 = await rpc(db, p, 'start_attempt', comp.id);
    expect(st0.phase).toBe('countdown');
    expect(st0.question).toBeNull();
    await advance(db, 1000);
    expect((await rpc(db, p, 'attempt_state', st0.attempt_id)).phase).toBe('countdown');
    await advance(db, 2000);
    let st = await rpc(db, p, 'attempt_state', st0.attempt_id);
    expect(st.phase).toBe('question');
    expect(st.remaining_ms).toBe(60000);
    await advance(db, 4000);
    const r1 = await answer(db, p, st, true);
    expect(r1.question.is_correct).toBe(true);
    expect(r1.question.delta_ms).toBe(2000);
    expect(r1.remaining_ms).toBe(58000);       // 60 - 4 + 2
    expect(r1.question.correct_option_id).toBeTruthy();
    await advance(db, 1000);
    st = await rpc(db, p, 'attempt_state', st0.attempt_id);
    await advance(db, 1000);
    const r2 = await answer(db, p, st, false);
    expect(r2.question.delta_ms).toBe(-3000);
    expect(r2.remaining_ms).toBe(58000 - 2000 - 3000);
    expect(r2.correct).toBe(1);
    expect(r2.wrong).toBe(1);
    // vypršení: čas běží i bez klienta
    await advance(db, 60_000);
    const end = await rpc(db, p, 'attempt_state', st0.attempt_id);
    expect(end.status).toBe('finished');
    expect(end.end_reason).toBe('time_up');
    const res = await rpc(db, p, 'attempt_result', st0.attempt_id);
    expect(res.eligible).toBe(true);           // bez minimálního počtu správných
    expect(res.success).toBeNull();
    expect(res.real_time_ms).toBe(4000 + 1000 + 1000 + 53000);
    expect(res.bonus_ms).toBe(2000);
    expect(res.penalty_ms).toBe(3000);
    expect(res.accuracy).toBe(50);
  });

  test('nulový bonus/trest a strop zbývajícího času', async () => {
    const { comp } = await compWith({ initial_time_s: 20, bonus_s: 10, penalty_s: 0, cap_s: 25 });
    const p = await player(comp);
    let st = await begin(db, p, comp.id);
    await advance(db, 1000);
    const r = await answer(db, p, st, true);
    expect(r.remaining_ms).toBe(25000);         // 19 + 10 = 29 → strop 25
    expect(r.question.capped).toBe(true);
    expect(r.question.delta_ms).toBe(6000);
    await advance(db, 1000);
    st = await rpc(db, p, 'attempt_state', st.attempt_id);
    await advance(db, 1000);
    const w = await answer(db, p, st, false);
    expect(w.question.delta_ms).toBe(0);
    expect(w.remaining_ms).toBe(23000);
  });

  test('limit otázky: vypršení počítá chybu a trest; vyhodnoceno serverovým časem', async () => {
    const { comp } = await compWith({ initial_time_s: 60, penalty_s: 5, question_limit_s: 10 });
    const p = await player(comp);
    const st = await begin(db, p, comp.id);
    await advance(db, 10_500);
    // pozdní odpověď (po limitu otázky) je odmítnuta jako vypršení
    const ok = await correctOption(db, st.question.aq_id);
    const r = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, ok, key());
    expect(r.duplicate).toBe(true);
    expect(r.correct).toBe(0);
    expect(r.wrong).toBe(1);
    expect(r.question.status).toBe('timeout');
    expect(r.remaining_ms).toBe(60000 - 10500 - 5000);
    const [tt] = await sql(db, 'select reason, applied_delta_ms from time_transactions where aq_id = $1', [st.question.aq_id]);
    expect(tt).toMatchObject({ reason: 'timeout_penalty', applied_delta_ms: -5000 });
  });

  test('konec celého pokusu během otázky ji jen eviduje jako nezodpovězenou', async () => {
    const { comp } = await compWith({ initial_time_s: 8, question_limit_s: 10 });
    const p = await player(comp);
    const st = await begin(db, p, comp.id);
    await advance(db, 30_000);
    const end = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(end).toMatchObject({ status: 'finished', wrong: 0, unanswered: 1, end_reason: 'time_up', real_time_ms: 8000 });
  });

  test('limit skutečné délky ukončí pokus i při bonusech', async () => {
    const { comp } = await compWith({ initial_time_s: 10, bonus_s: 20, real_limit_s: 15, feedback_ms: 0 });
    const p = await player(comp);
    let st = await begin(db, p, comp.id);
    for (let i = 0; i < 3; i++) st = await answerAndNext(db, p, st, true, 4000);
    await advance(db, 5000);
    st = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(st.status).toBe('finished');
    expect(st.end_reason).toBe('real_limit');
    expect(st.real_time_ms).toBe(15000);
  });

  test('vyčerpání databáze bez opakování ukončí pokus (bez smyčky)', async () => {
    const { comp } = await compWith({ initial_time_s: 600 }, {}, 3);
    const p = await player(comp);
    let st = await begin(db, p, comp.id);
    for (let i = 0; i < 3; i++) st = await answerAndNext(db, p, st, i !== 1);
    expect(st.status).toBe('finished');
    expect(st.end_reason).toBe('exhausted');
    expect(st).toMatchObject({ correct: 2, wrong: 1 });
  });

  test('SCORE: správné sestupně, chybné vzestupně, sdílené umístění (1, 2, 2, 4)', async () => {
    const { A, comp } = await compWith({ initial_time_s: 600, feedback_ms: 0 }, {}, 40, { visibility: 'immediate' });
    const plan: [string, number, number][] = [
      ['Eliška', 21, 1], ['Petr', 24, 5], ['Anna', 24, 2], ['Tomáš', 20, 3], ['Lucie', 20, 3], ['Karel', 20, 4],
    ];
    const players: Record<string, User> = {};
    for (const [name, c, w] of plan) {
      const p = await player(comp, name);
      players[name] = p;
      let st = await begin(db, p, comp.id);
      for (let i = 0; i < c; i++) st = await answerAndNext(db, p, st, true, 10);
      for (let i = 0; i < w; i++) st = await answerAndNext(db, p, st, false, 10);
      await advance(db, 700_000);
      await rpc(db, p, 'attempt_state', st.attempt_id);
    }
    const lb = await rpc(db, players['Anna'], 'leaderboard', comp.id);
    const rows = lb.rows.map((r: any) => [r.place, r.nickname, r.correct, r.wrong]);
    expect(rows).toEqual([
      [1, 'Anna', 24, 2], [2, 'Petr', 24, 5], [3, 'Eliška', 21, 1],
      [4, 'Lucie', 20, 3], [4, 'Tomáš', 20, 3], [6, 'Karel', 20, 4],
    ]);
    expect(lb.rows[0].is_me).toBe(true);
    expect(lb.rows[0].accuracy).toBe(92.3);
    expect(lb.rows[0].player_id).toBeNull();      // hráč nevidí interní ID
    const t = await rpc(db, A.teacher, 'leaderboard', comp.id);
    expect(t.rows[0].player_id).toBeTruthy();
  });

  test('nejlepší pokus hráče: další pokus má nové ID, nulová počítadla a nové losování', async () => {
    const { comp } = await compWith({ initial_time_s: 100, feedback_ms: 0 }, {}, 20, { visibility: 'immediate', attempts_limit: 2 });
    const p = await player(comp, 'Opakovač');
    let st = await begin(db, p, comp.id);
    const first = st.attempt_id;
    for (let i = 0; i < 5; i++) st = await answerAndNext(db, p, st, true, 10);
    await advance(db, 200_000);
    await rpc(db, p, 'attempt_state', first);
    // obnova stránky = stejný pokus; nový pokus až po skončení
    let st2 = await begin(db, p, comp.id);
    expect(st2.attempt_id).not.toBe(first);
    expect(st2.correct).toBe(0);
    expect(st2.attempt_no).toBe(2);
    const again = await rpc(db, p, 'start_attempt', comp.id);
    expect(again.attempt_id).toBe(st2.attempt_id);
    for (let i = 0; i < 2; i++) st2 = await answerAndNext(db, p, st2, true, 10);
    await advance(db, 200_000);
    await rpc(db, p, 'attempt_state', st2.attempt_id);
    const lb = await rpc(db, p, 'leaderboard', comp.id);
    expect(lb.rows).toHaveLength(1);
    expect(lb.rows[0].correct).toBe(5);
    const res = await rpc(db, p, 'attempt_result', st2.attempt_id);
    expect(res.personal_best.correct).toBe(5);
    expect(res.is_personal_best).toBe(false);
    expect(res.attempts_remaining).toBe(0);
    await expect(rpc(db, p, 'start_attempt', comp.id)).rejects.toThrow(/Vyčerpali/);
  });
});

describe('Přežij čas (B)', () => {
  test('dosažení cíle okamžitě ukončí pokus úspěchem; skutečný čas bez bonusů', async () => {
    const { comp } = await compWith({ target_correct: 3, initial_time_s: 30, bonus_s: 5 }, { mode: 'survive' }, 10, { visibility: 'immediate' });
    const p = await player(comp, 'Rychlík');
    let st = await begin(db, p, comp.id);
    st = await answerAndNext(db, p, st, true, 2000);
    st = await answerAndNext(db, p, st, false, 2000);
    st = await answerAndNext(db, p, st, true, 2000);
    await advance(db, 1500);
    const r = await answer(db, p, st, true);
    expect(r.status).toBe('finished');
    expect(r.end_reason).toBe('target_reached');
    expect(r.success).toBe(true);
    // 2000 + 1000 fb + 2000 + 1000 + 2000 + 1000 + 1500 = 10500 ms skutečného času
    expect(r.real_time_ms).toBe(10500);
    const res = await rpc(db, p, 'attempt_result', r.attempt_id);
    expect(res.bonus_ms).toBe(15000);
    expect(res.real_time_ms).toBe(10500);
  });

  test('vypršení před cílem = neúspěch, mimo žebříček, ale ve statistikách', async () => {
    const { A, comp } = await compWith({ target_correct: 5, initial_time_s: 10, bonus_s: 0 }, { mode: 'survive' }, 10, { visibility: 'immediate' });
    const p = await player(comp, 'Pomalý');
    let st = await begin(db, p, comp.id);
    st = await answerAndNext(db, p, st, true, 3000);
    await advance(db, 20_000);
    st = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(st).toMatchObject({ status: 'finished', success: false, end_reason: 'time_up' });
    const lb = await rpc(db, p, 'leaderboard', comp.id);
    expect(lb.rows).toHaveLength(0);
    const stats = await rpc(db, A.teacher, 'competition_stats', comp.id);
    expect(stats).toMatchObject({ attempts: 1, successful: 0, unsuccessful: 1 });
  });

  test('pořadí: nejkratší skutečný čas, při shodě méně chyb, pak sdílené místo', async () => {
    const { comp } = await compWith({ target_correct: 2, initial_time_s: 60, feedback_ms: 0 }, { mode: 'survive' }, 10, { visibility: 'immediate' });
    const runs: [string, number[], boolean[]][] = [
      ['Pomalá', [5000, 5000], [true, true]],
      ['Rychlá', [1000, 1000], [true, true]],
      ['Chybující', [500, 500, 1000], [false, true, true]],
      ['Stejná', [1000, 1000], [true, true]],
    ];
    let last: User | null = null;
    for (const [name, waits, oks] of runs) {
      const p = await player(comp, name);
      let st = await begin(db, p, comp.id);
      for (let i = 0; i < waits.length; i++) st = await answerAndNext(db, p, st, oks[i], waits[i]);
      expect(st.success).toBe(true);
      last = p;
    }
    const lb = await rpc(db, last!, 'leaderboard', comp.id);
    expect(lb.rows.map((r: any) => [r.place, r.nickname, r.real_time_ms, r.wrong])).toEqual([
      [1, 'Rychlá', 2000, 0], [1, 'Stejná', 2000, 0], [3, 'Chybující', 2000, 1], [4, 'Pomalá', 10000, 0],
    ]);
  });
});

describe('Soutěže, viditelnost a živý start', () => {
  test('viditelnost „po ukončení“: skryto, po ukončení a zveřejnění viditelné', async () => {
    const { A, comp } = await compWith({ initial_time_s: 5 }, {}, 5, { visibility: 'after_close' });
    const p = await player(comp);
    const st = await begin(db, p, comp.id);
    await advance(db, 6000);
    await rpc(db, p, 'attempt_state', st.attempt_id);
    expect((await rpc(db, p, 'leaderboard', comp.id)).visible).toBe(false);
    await rpc(db, A.teacher, 'end_competition', comp.id);
    expect((await rpc(db, p, 'leaderboard', comp.id)).visible).toBe(false);
    await rpc(db, A.teacher, 'publish_results', comp.id, true);
    expect((await rpc(db, p, 'leaderboard', comp.id)).visible).toBe(true);
    // ukončená soutěž nepřijímá nové pokusy ani hráče
    await expect(rpc(db, p, 'start_attempt', comp.id)).rejects.toThrow(/ukončená/);
    const p2 = await createUser(db, true);
    expect((await rpc(db, p2, 'join_competition', comp.token, 'Nový', null)).error).toMatch(/ukončená/);
  });

  test('ruční ukončení finalizuje rozehrané pokusy jako přerušené mimo žebříček', async () => {
    const { A, comp } = await compWith({ initial_time_s: 100, feedback_ms: 0 }, {}, 10, { visibility: 'immediate' });
    const p = await player(comp);
    let st = await begin(db, p, comp.id);
    st = await answerAndNext(db, p, st, true);
    const active = await sqlAs(db, A.teacher, `select count(*)::int n from attempts where competition_id = $1 and status = 'active'`, [comp.id]);
    expect(active[0].n).toBe(1);        // učitel vidí počet před potvrzením
    const r = await rpc(db, A.teacher, 'end_competition', comp.id);
    expect(r.interrupted).toBe(1);
    const s = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(s).toMatchObject({ status: 'interrupted', end_reason: 'teacher_ended' });
    expect((await rpc(db, p, 'leaderboard', comp.id)).rows).toHaveLength(0);
    await expect(sqlAs(db, A.teacher, `update competitions set status = 'published' where id = $1`, [comp.id])).rejects.toThrow();
  });

  test('živá čekárna: synchronizovaný start, po startu nepřijímá nové hráče, návrat povolen', async () => {
    const { A, comp } = await compWith({ initial_time_s: 30 }, {}, 10, { start_mode: 'live' });
    const p1 = await player(comp, 'Ája');
    const p2 = await player(comp, 'Nevhodná přezdívka');
    let info = await rpc(db, p1, 'competition_info', comp.id);
    expect(info.status).toBe('waiting');
    await rpc(db, p1, 'set_ready', comp.id, true);
    await expect(rpc(db, p1, 'start_attempt', comp.id)).rejects.toThrow(/Čeká se/);
    const lobby = (await sqlAs(db, A.teacher, 'select id, nickname, ready from competition_players where competition_id = $1', [comp.id]))
      .sort((a: any, b: any) => a.nickname.localeCompare(b.nickname, 'cs'));
    expect(lobby.map((r: any) => [r.nickname, r.ready])).toEqual([['Ája', true], ['Nevhodná přezdívka', false]]);
    await rpc(db, A.teacher, 'remove_player', lobby[1].id, true);
    const live = await rpc(db, A.teacher, 'start_live', comp.id, 5);
    expect(live.players).toBe(1);
    info = await rpc(db, p1, 'competition_info', comp.id);
    expect(info.status).toBe('running');
    expect(info.active_attempt_id).toBeTruthy();
    const s = await rpc(db, p1, 'attempt_state', info.active_attempt_id);
    expect(s.phase).toBe('countdown');
    expect(new Date(s.started_at).getTime()).toBe(new Date(live.live_start_at).getTime());
    // nový hráč po startu
    const late = await createUser(db, true);
    expect((await rpc(db, late, 'join_competition', comp.pin, 'Pozdě', null)).error).toMatch(/začala/);
    // odebraný hráč
    await expect(rpc(db, p2, 'start_attempt', comp.id)).rejects.toThrow(/odebral/);
    // návrat již připojeného (obnova)
    expect((await rpc(db, p1, 'join_competition', comp.pin, 'Ája', null)).player_id).toBeTruthy();
    await advance(db, 5000);
    const s2 = await rpc(db, p1, 'start_attempt', comp.id);
    expect(s2.attempt_id).toBe(info.active_attempt_id);
    expect(s2.phase).toBe('question');
  });

  test('neměnný snapshot: smazání a úprava zdrojových otázek neovlivní soutěž', async () => {
    const { A, quiz, comp } = await compWith({ initial_time_s: 600, feedback_ms: 0 }, {}, 4, { visibility: 'immediate' });
    await rpc(db, A.teacher, 'save_question', {
      id: A.questions[0], text: 'ZMĚNĚNO', options: ['1', '2', '3', '4'], correct: 'D', category_ids: [A.cats[0]],
    });
    await rpc(db, A.teacher, 'bulk_update_questions', A.questions.slice(1), { action: 'delete' });
    await sqlAs(db, A.teacher, 'delete from quizzes where id = $1', [quiz]);
    const p = await player(comp);
    let st = await begin(db, p, comp.id);
    const texts: string[] = [];
    while (st.status === 'active') { texts.push(st.question.text); st = await answerAndNext(db, p, st, true); }
    expect(texts).toHaveLength(4);
    expect(texts).not.toContain('ZMĚNĚNO');
    expect(st.correct).toBe(4);
    const [c] = await sql(db, 'select snapshot, quiz_id from competitions where id = $1', [comp.id]);
    expect(c.quiz_id).toBeNull();
    expect(c.snapshot.settings.initial_time_s).toBe(600);
  });

  test('finalizace bez aktivního klienta (plánovaná úloha)', async () => {
    const { A, comp } = await compWith({ initial_time_s: 10, question_limit_s: 4, penalty_s: 3 }, {}, 5);
    const p = await player(comp);
    const st = await begin(db, p, comp.id);
    await advance(db, 4500);
    await rpc(db, A.teacher, 'competition_stats', comp.id);
    expect((await sql(db, 'select public.finalize_expired() n'))[0].n).toBeGreaterThanOrEqual(1);
    let [a] = await sql(db, 'select status, wrong from attempts where id = $1', [st.attempt_id]);
    expect(a).toMatchObject({ status: 'active', wrong: 1 });
    await advance(db, 10_000);
    await sql(db, 'select public.finalize_expired()');
    [a] = await sql(db, 'select status, end_reason, real_time_ms from attempts where id = $1', [st.attempt_id]);
    expect(a).toMatchObject({ status: 'finished', end_reason: 'time_up', real_time_ms: 7000 });
    // obnova stránky po vypršení zobrazí výsledek beze změny
    const s = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(s).toMatchObject({ phase: 'ended', wrong: 1 });
  });

  test('zkouška kvízu učitelem se nezapočítá do soutěží', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 4 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats });
    const testComp = await rpc<string>(db, A.teacher, 'test_quiz', quiz);
    const st = await rpc(db, A.teacher, 'start_attempt', testComp);
    expect(st.phase).toBe('countdown');
    const [c] = await sql(db, 'select is_test, pin from competitions where id = $1', [testComp]);
    expect(c).toEqual({ is_test: true, pin: null });
  });

  test('statistiky otázek a okruhů', async () => {
    const { A, comp } = await compWith({ initial_time_s: 600, feedback_ms: 0 }, {}, 4);
    const p = await player(comp);
    let st = await begin(db, p, comp.id);
    st = await answerAndNext(db, p, st, true, 2000);
    st = await answerAndNext(db, p, st, false, 4000);
    const qs = await sqlAs(db, A.teacher, 'select * from question_stats($1)', [comp.id]);
    expect(qs).toHaveLength(4);
    const shown = qs.filter((q: any) => Number(q.shown) > 0);
    expect(shown).toHaveLength(3);
    const answered = qs.filter((q: any) => Number(q.correct) + Number(q.wrong) > 0);
    expect(answered.map((q: any) => Number(q.avg_response_ms)).sort()).toEqual([2000, 4000]);
    const wrongQ = qs.find((q: any) => Number(q.wrong) === 1);
    const counts = Object.values(wrongQ.option_counts as Record<string, any>);
    expect(counts.reduce((s: number, o: any) => s + o.count, 0)).toBe(1);
    const cs = await sqlAs(db, A.teacher, 'select * from category_stats($1)', [comp.id]);
    expect(cs).toHaveLength(2);
    // cizí učitel statistiky nevidí
    const B = await createUser(db, false);
    await expect(rpc(db, B, 'competition_stats', comp.id)).rejects.toThrow();
  });
});
