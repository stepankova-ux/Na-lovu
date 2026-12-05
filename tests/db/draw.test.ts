import { describe, test, expect, beforeAll } from 'vitest';
import {
  createDb, createUser, rpc, sqlAs, sql, setupTeacherWithQuestions, createQuiz, createCompetition,
  begin, answerAndNext, type Db,
} from './harness';

let db: Db;
beforeAll(async () => { db = await createDb(); });

/** Odehraje celý pokus (všechny odpovědi správně) a vrátí sekvenci cq_id + okruhů. */
async function playAll(compId: string, player: any, maxQ = 200) {
  let st = await begin(db, player, compId);
  let n = 0;
  while (st.status === 'active' && n < maxQ) {
    st = await answerAndNext(db, player, st, true, 10);
    n++;
  }
  const rows = await sql(db,
    `select aq.cq_id, aq.category_id, aq.cycle, aq.option_order from attempt_questions aq where aq.attempt_id = $1 order by aq.seq`,
    [st.attempt_id]);
  return { st, rows };
}

describe('Výběr otázek a náhled', () => {
  test('otázka ve více okruzích je jen jednou, archivované se nepoužijí', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 6, cats: 3 });
    // otázka 1 i do okruhu 2 a 3 (bez kopírování)
    await rpc(db, A.teacher, 'bulk_update_questions', [A.questions[0]], { action: 'add_categories', category_ids: [A.cats[1], A.cats[2]] });
    const qc = await sql(db, 'select count(*)::int n from question_categories where question_id = $1', [A.questions[0]]);
    expect(qc[0].n).toBe(3);
    expect((await sql(db, 'select count(*)::int n from questions where owner_id = $1', [A.teacher.id]))[0].n).toBe(6);
    const prev = await rpc(db, A.teacher, 'pool_preview', { category_ids: A.cats }, 'balanced');
    expect(prev.total).toBe(6);
    expect(prev.warnings.join(' ')).toMatch(/více vybraných okruhů/);
    await rpc(db, A.teacher, 'bulk_update_questions', [A.questions[1]], { action: 'archive' });
    expect((await rpc(db, A.teacher, 'pool_preview', { category_ids: A.cats }, 'random')).total).toBe(5);
    // ruční vyloučení a zahrnutí
    const p2 = await rpc(db, A.teacher, 'pool_preview', { category_ids: [A.cats[0]], exclude_ids: [A.questions[0]], include_ids: [A.questions[2]] }, 'random');
    // okruh 1: otázky 1,4 (2 archivována je v okruhu 2); vyloučena 1, zahrnuta 3
    expect(p2.total).toBe(2);
    const counts = await sqlAs(db, A.teacher, 'select * from category_counts()');
    expect(counts.find((c: any) => c.category_id === A.cats[1]).total_active).toBe(2);
  });

  test('filtry ročníku, obtížnosti a štítků', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 6, cats: 1 });
    await rpc(db, A.teacher, 'bulk_update_questions', A.questions.slice(0, 2), { action: 'set_grade', grade: '3. ročník' });
    await rpc(db, A.teacher, 'bulk_update_questions', A.questions.slice(1, 4), { action: 'set_difficulty', difficulty: 4 });
    await rpc(db, A.teacher, 'bulk_update_questions', [A.questions[5]], { action: 'add_tags', tag_names: ['Maturita'] });
    const [tag] = await sql(db, `select id from tags where owner_id = $1`, [A.teacher.id]);
    expect((await rpc(db, A.teacher, 'pool_preview', { category_ids: A.cats, filters: { grades: ['3. ročník'] } })).total).toBe(2);
    expect((await rpc(db, A.teacher, 'pool_preview', { category_ids: A.cats, filters: { grades: ['3. ročník'], difficulties: [4] } })).total).toBe(1);
    expect((await rpc(db, A.teacher, 'pool_preview', { category_ids: A.cats, filters: { tag_ids: [tag.id] } })).total).toBe(1);
    expect((await rpc(db, A.teacher, 'pool_preview', { subject_id: A.subjectId })).total).toBe(6);
  });
});

describe('Režimy losování', () => {
  test('A: náhodně, celý cyklus bez opakování, pak konec', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 8 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, settings: { initial_time_s: 600, real_limit_s: 3600 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'X', null);
    const { st, rows } = await playAll(comp.id, p);
    expect(st.end_reason).toBe('exhausted');
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((r) => r.cq_id)).size).toBe(8);
  });

  test('A: rovnoměrná pravděpodobnost první otázky (statisticky)', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 4, cats: 1 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats });
    const comp = await createCompetition(db, A.teacher, quiz);
    // přímo z plánovací funkce pro 400 semínek
    const r = await sql(db,
      `select p ->> 'q' as q, count(*)::int n from generate_series(1, 400) g,
         lateral (select public._plan_cycle($1, 'seed' || g, 1, null) -> 0 as p) x group by 1`, [comp.id]);
    expect(r).toHaveLength(4);
    for (const row of r) expect(row.n).toBeGreaterThan(60);   // očekáváno 100 ± šum
  });

  test('cyklus: bez okamžitého opakování poslední otázky a bez opakování v cyklu', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 3, cats: 1 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, on_exhaust: 'cycle', settings: { initial_time_s: 600, real_limit_s: 3600 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    for (let i = 0; i < 6; i++) {
      const p = await createUser(db, true);
      await rpc(db, p, 'join_competition', comp.pin, 'C' + i, null);
      const all = await playAll(comp.id, p, 12);
      const rows = all.rows.slice(0, 12);
      expect(rows).toHaveLength(12);
      for (let c = 1; c <= 4; c++) {
        expect(new Set(rows.filter((r) => r.cycle === c).map((r) => r.cq_id)).size).toBe(3);
      }
      for (let k = 1; k < rows.length; k++) expect(rows[k].cq_id).not.toBe(rows[k - 1].cq_id);
    }
  });

  test('B: přibližně rovnoměrně mezi okruhy, vyčerpaný okruh se přerozdělí', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 0, cats: 3 });
    // okruh 1: 10 otázek, okruh 2: 10, okruh 3: 2
    let n = 0;
    for (const [ci, cnt] of [[0, 10], [1, 10], [2, 2]] as const) {
      for (let i = 0; i < cnt; i++) {
        await rpc(db, A.teacher, 'save_question', { text: `B${n++}`, options: ['a', 'b', 'c', 'd'], correct: 'A', category_ids: [A.cats[ci]] });
      }
    }
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, draw_mode: 'balanced', settings: { initial_time_s: 600, real_limit_s: 3600 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'B', null);
    const { rows } = await playAll(comp.id, p);
    expect(rows).toHaveLength(22);
    const first6 = rows.slice(0, 6).map((r) => r.category_id);
    for (const c of A.cats) expect(first6.filter((x) => x === c)).toHaveLength(2);
    // po vyčerpání okruhu 3 se střídají okruhy 1 a 2
    const tail = rows.slice(6).map((r) => r.category_id);
    expect(tail.filter((x) => x === A.cats[0]).length).toBe(8);
    expect(tail.filter((x) => x === A.cats[1]).length).toBe(8);
  });

  test('B: otázka z více okruhů se započte jednomu okruhu a v cyklu se neopakuje', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 6, cats: 2 });
    await rpc(db, A.teacher, 'bulk_update_questions', A.questions, { action: 'add_categories', category_ids: A.cats });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, draw_mode: 'balanced', settings: { initial_time_s: 600, real_limit_s: 3600 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'M', null);
    const { rows } = await playAll(comp.id, p);
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((r) => r.cq_id)).size).toBe(6);
    expect(rows.filter((r) => r.category_id === A.cats[0])).toHaveLength(3);
  });

  test('C: váženě podle procent, nulová váha vylučuje', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 0, cats: 3 });
    for (let ci = 0; ci < 3; ci++) {
      for (let i = 0; i < 20; i++) {
        await rpc(db, A.teacher, 'save_question', { text: `W${ci}-${i}`, options: ['a', 'b', 'c', 'd'], correct: 'A', category_ids: [A.cats[ci]] });
      }
    }
    await expect(createQuiz(db, A.teacher, { category_ids: A.cats, draw_mode: 'weighted', weights: { [A.cats[0]]: 50, [A.cats[1]]: 30 } }))
      .rejects.toThrow(/100/);
    const quiz = await createQuiz(db, A.teacher, {
      category_ids: A.cats, draw_mode: 'weighted',
      weights: { [A.cats[0]]: 75, [A.cats[1]]: 25, [A.cats[2]]: 0 },
      settings: { initial_time_s: 600, real_limit_s: 3600 },
    });
    const comp = await createCompetition(db, A.teacher, quiz);
    const [{ n }] = await sql(db, 'select count(*)::int n from competition_questions where competition_id = $1', [comp.id]);
    expect(n).toBe(40);   // okruh s vahou 0 vyloučen
    const plan = (await sql(db, `select public._plan_cycle($1, 'x', 1, null) p`, [comp.id]))[0].p;
    const first20 = plan.slice(0, 20).map((x: any) => x.c);
    expect(first20.filter((c: string) => c === A.cats[0])).toHaveLength(15);
    expect(first20.filter((c: string) => c === A.cats[1])).toHaveLength(5);
    // průběžné vyrovnání: v každém úseku 4 otázek je 3 : 1
    for (let i = 0; i < 20; i += 4) {
      expect(plan.slice(i, i + 4).filter((x: any) => x.c === A.cats[0])).toHaveLength(3);
    }
    // po vyčerpání okruhu 1 (20 otázek) zbývá jen okruh 2
    expect(plan.slice(-10).every((x: any) => x.c === A.cats[1])).toBe(true);
  });

  test('společná posloupnost je stejná pro všechny hráče i v dalších cyklech', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const quiz = await createQuiz(db, A.teacher, {
      category_ids: A.cats, order_mode: 'shared', on_exhaust: 'cycle', shuffle_options: true,
      settings: { initial_time_s: 600, real_limit_s: 3600 },
    });
    const comp = await createCompetition(db, A.teacher, quiz);
    const seqs: string[][] = [];
    const orders: string[][] = [];
    for (let i = 0; i < 3; i++) {
      const p = await createUser(db, true);
      await rpc(db, p, 'join_competition', comp.pin, 'S' + i, null);
      const rows = (await playAll(comp.id, p, 12)).rows.slice(0, 12);
      seqs.push(rows.map((r) => r.cq_id));
      orders.push(rows.map((r) => r.option_order.join(',')));
    }
    expect(seqs[1]).toEqual(seqs[0]);
    expect(seqs[2]).toEqual(seqs[0]);
    // promíchání odpovědí je nezávislé
    expect(orders[1]).not.toEqual(orders[0]);
  });

  test('promíchání odpovědí nemění klíč (správnost podle ID)', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 6 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, shuffle_options: true, settings: { initial_time_s: 600 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'K', null);
    const { st, rows } = await playAll(comp.id, p);
    expect(st.correct).toBe(6);
    const positions = new Set<number>();
    for (const r of rows) {
      const [cq] = await sql(db, 'select correct_option_id from competition_questions where id = $1', [r.cq_id]);
      positions.add(r.option_order.indexOf(cq.correct_option_id));
    }
    expect(positions.size).toBeGreaterThan(1);
  });

  test('publikace ověří neprázdnou množinu a dosažitelnost cíle Přežij čas', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const empty = await createQuiz(db, A.teacher, { category_ids: A.cats, filters: { grades: ['neexistuje'] } });
    await expect(createCompetition(db, A.teacher, empty)).rejects.toThrow(/žádnou/);
    const surv = await createQuiz(db, A.teacher, { category_ids: A.cats, mode: 'survive', settings: { target_correct: 10 } });
    await expect(createCompetition(db, A.teacher, surv)).rejects.toThrow(/nelze bez opakování/);
    const survCycle = await createQuiz(db, A.teacher, { category_ids: A.cats, mode: 'survive', on_exhaust: 'cycle', settings: { target_correct: 10 } });
    await expect(createCompetition(db, A.teacher, survCycle)).resolves.toBeTruthy();
  });
});
