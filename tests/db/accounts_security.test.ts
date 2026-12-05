import { describe, test, expect, beforeAll } from 'vitest';
import {
  createDb, createUser, rpc, sqlAs, sql, setupTeacherWithQuestions, createQuiz, createCompetition,
  begin, answer, correctOption, key, advance, type Db,
} from './harness';

let db: Db;
beforeAll(async () => { db = await createDb(); });

describe('Účty a izolace učitelů', () => {
  test('profil se vytvoří jen učiteli, ne anonymnímu hráči', async () => {
    const t = await createUser(db, false, 'ucitel@skola.cz');
    const a = await createUser(db, true);
    const rows = await sql(db, 'select id, display_name from profiles where id = any($1)', [[t.id, a.id]]);
    expect(rows).toHaveLength(1);
    expect(rows[0].display_name).toBe('ucitel');
  });

  test('učitel nevidí ani nemění data jiného učitele', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 3 });
    const B = await createUser(db, false);
    expect(await sqlAs(db, B, 'select * from questions')).toHaveLength(0);
    expect(await sqlAs(db, B, 'select * from subjects')).toHaveLength(0);
    expect(await sqlAs(db, B, 'select * from question_options')).toHaveLength(0);
    // pokus vložit okruh do cizího předmětu
    await expect(sqlAs(db, B, 'insert into categories (owner_id, subject_id, name) values ($1, $2, $3)',
      [B.id, A.subjectId, 'X'])).rejects.toThrow();
    // pokus vložit záznam za cizího vlastníka
    await expect(sqlAs(db, B, `insert into subjects (owner_id, name) values ($1, 'Cizí')`, [A.teacher.id])).rejects.toThrow();
    // úprava cizí otázky přes RPC
    await expect(rpc(db, B, 'save_question', {
      id: A.questions[0], text: 'Hack', options: ['a', 'b', 'c', 'd'], correct: 'A', category_ids: [A.cats[0]],
    })).rejects.toThrow();
    const upd = await sqlAs(db, B, `update questions set text = 'x' where id = $1 returning id`, [A.questions[0]]);
    expect(upd).toHaveLength(0);
  });

  test('anonymní hráč nečte žádnou tabulku a nevolá učitelské funkce', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 3 });
    const p = await createUser(db, true);
    for (const t of ['questions', 'question_options', 'competitions', 'competition_questions', 'attempts', 'profiles']) {
      expect(await sqlAs(db, p, `select * from ${t}`)).toHaveLength(0);
    }
    await expect(rpc(db, p, 'save_question', { text: 'x', options: ['a', 'b', 'c', 'd'], correct: 'A', category_ids: [A.cats[0]] }))
      .rejects.toThrow(/učitele/);
    await expect(sqlAs(db, p, `insert into subjects (owner_id, name) values ($1, 'x')`, [p.id])).rejects.toThrow();
  });

  test('nepřihlášený (role anon) nemá přístup k ničemu', async () => {
    await expect(sqlAs(db, null, 'select * from questions')).rejects.toThrow();
    await expect(rpc(db, null, 'join_competition', '123456', 'X', null)).rejects.toThrow();
  });
});

describe('Bezpečnost hry', () => {
  test('hráč nezíská klíče ani snapshot, nemůže podvrhnout skóre', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats });
    const comp = await createCompetition(db, A.teacher, quiz, { visibility: 'teacher_only' });
    const p = await createUser(db, true);
    const j = await rpc(db, p, 'join_competition', comp.pin, 'Hráč', null);
    expect(j.competition_id).toBe(comp.id);
    const st = await begin(db, p, comp.id);
    expect(st.phase).toBe('question');
    expect(JSON.stringify(st)).not.toContain('correct_option_id');
    expect(st.question.options).toHaveLength(4);
    // přímé čtení snapshotu a pokusů
    expect(await sqlAs(db, p, 'select * from competition_questions')).toHaveLength(0);
    expect(await sqlAs(db, p, 'select * from attempts')).toHaveLength(0);
    // přímý zápis skóre
    await expect(sqlAs(db, p, 'update attempts set correct = 999')).rejects.toThrow();
    // info o soutěži neobsahuje otázky ani klíče
    const info = await rpc(db, p, 'competition_info', comp.id);
    expect(JSON.stringify(info)).not.toContain('Správně');
    // skrytý žebříček
    const lb = await rpc(db, p, 'leaderboard', comp.id);
    expect(lb.visible).toBe(false);
    expect(lb.rows).toBeUndefined();
    // neplatná odpověď (cizí ID možnosti)
    await expect(rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, A.questions[0], key())).rejects.toThrow(/Neplatná/);
  });

  test('cizí pokus nelze číst ani hrát', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p1 = await createUser(db, true);
    const p2 = await createUser(db, true);
    await rpc(db, p1, 'join_competition', comp.pin, 'Jedna', null);
    await rpc(db, p2, 'join_competition', comp.pin, 'Dva', null);
    const st = await begin(db, p1, comp.id);
    await expect(rpc(db, p2, 'attempt_state', st.attempt_id)).rejects.toThrow(/nenalezen/);
    await expect(rpc(db, p2, 'submit_answer', st.attempt_id, st.question.aq_id, st.question.options[0].id, key())).rejects.toThrow();
    await expect(rpc(db, p2, 'attempt_result', st.attempt_id)).rejects.toThrow();
  });

  test('dvojklik, opakovaný požadavek a souběh nezapočtou odpověď dvakrát', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, settings: { bonus_s: 2 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'Hráč', null);
    const st = await begin(db, p, comp.id);
    const ok = await correctOption(db, st.question.aq_id);
    const k = key();
    const r1 = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, ok, k);
    const r2 = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, ok, k);           // stejný klíč
    const r3 = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, ok, key());       // dvojklik, nový klíč
    const wrong = st.question.options.find((o: any) => o.id !== ok).id;
    const r4 = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, wrong, key());    // jiná volba po vyhodnocení
    expect(r1.correct).toBe(1);
    expect(r2.duplicate).toBe(true);
    expect(r3.duplicate).toBe(true);
    expect(r4.duplicate).toBe(true);
    expect(r4.correct).toBe(1);
    expect(r4.wrong).toBe(0);
    const tt = await sql(db, 'select count(*)::int n from time_transactions where attempt_id = $1', [st.attempt_id]);
    expect(tt[0].n).toBe(1);
    const aa = await sql(db, 'select count(*)::int n from attempt_answers where attempt_id = $1', [st.attempt_id]);
    expect(aa[0].n).toBe(1);
  });

  test('server vynucuje prodlevu zpětné vazby a odpověď na neaktuální otázku odmítne', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, settings: { feedback_ms: 2000 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'Hráč', null);
    const st = await begin(db, p, comp.id);
    await answer(db, p, st, true);
    await advance(db, 500);
    const s2 = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(s2.phase).toBe('feedback');
    expect(s2.question.aq_id).toBe(st.question.aq_id);
    await advance(db, 1600);
    const s3 = await rpc(db, p, 'attempt_state', st.attempt_id);
    expect(s3.phase).toBe('question');
    expect(s3.question.aq_id).not.toBe(st.question.aq_id);
    await expect(rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, st.question.options[0].id, key()))
      .resolves.toMatchObject({ duplicate: true });
  });

  test('odpověď po termínu se nepřijme a pokus se ukončí', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 5 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, settings: { initial_time_s: 10 } });
    const comp = await createCompetition(db, A.teacher, quiz);
    const p = await createUser(db, true);
    await rpc(db, p, 'join_competition', comp.pin, 'Pozdní', null);
    const st = await begin(db, p, comp.id);
    await advance(db, 10_001);
    const ok = await correctOption(db, st.question.aq_id);
    const r = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, ok, key());
    expect(r.status).toBe('finished');
    expect(r.correct).toBe(0);
    expect(r.end_reason).toBe('time_up');
    expect(r.unanswered).toBe(1);
  });

  test('ochrana PIN: po 10 neúspěších je hádání zablokováno', async () => {
    const p = await createUser(db, true);
    for (let i = 0; i < 10; i++) {
      const r = await rpc(db, p, 'join_competition', String(100000 + i), 'X', null);
      expect(r.error).toBeTruthy();
    }
    await expect(rpc(db, p, 'join_competition', '999999', 'X', null)).rejects.toThrow(/Příliš mnoho/);
  });
});

describe('Hráči a přístupové kódy', () => {
  test('dva hráči stejného jména jsou rozlišeni stabilním ID', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 4 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats });
    const comp = await createCompetition(db, A.teacher, quiz, { visibility: 'immediate' });
    const p1 = await createUser(db, true);
    const p2 = await createUser(db, true);
    const j1 = await rpc(db, p1, 'join_competition', comp.pin, 'Jan', null);
    const j2 = await rpc(db, p2, 'join_competition', comp.token, 'Jan', null);
    expect(j1.player_id).not.toBe(j2.player_id);
    const s1 = await begin(db, p1, comp.id);
    await answer(db, p1, s1, true);
    await advance(db, 120_000);
    await rpc(db, p1, 'attempt_state', s1.attempt_id);
    const lb = await rpc(db, p2, 'leaderboard', comp.id);
    expect(lb.rows.filter((r: any) => r.nickname === 'Jan')).toHaveLength(1);
    expect(lb.rows[0].is_me).toBe(false);
    expect((await rpc(db, p1, 'leaderboard', comp.id)).rows[0].is_me).toBe(true);
  });

  test('individuální kód vynutí limit pokusů napříč zařízeními', async () => {
    const A = await setupTeacherWithQuestions(db, { count: 4 });
    const quiz = await createQuiz(db, A.teacher, { category_ids: A.cats, settings: { initial_time_s: 5 } });
    const [c] = await sqlAs(db, A.teacher,
      `insert into competitions (owner_id, quiz_id, name, require_access_code, attempts_limit) values ($1, $2, 'Kódy', true, 1) returning id`,
      [A.teacher.id, quiz]);
    const codes = await sqlAs(db, A.teacher, `select * from create_access_codes($1, $2)`, [c.id, ['Anna Nováková', 'Petr']]);
    expect(codes).toHaveLength(2);
    const hashes = await sql(db, 'select code_hash from competition_access_codes where competition_id = $1', [c.id]);
    expect(hashes.map((h) => h.code_hash)).not.toContain(codes[0].code);
    // učitel nesmí číst hash
    await expect(sqlAs(db, A.teacher, 'select code_hash from competition_access_codes')).rejects.toThrow();
    await rpc(db, A.teacher, 'publish_competition', c.id);
    const [{ pin }] = await sql(db, 'select pin from competitions where id = $1', [c.id]);

    const phone = await createUser(db, true);
    expect((await rpc(db, phone, 'join_competition', pin, 'Anna', 'SPATNY1')).error).toMatch(/kód/);
    const j = await rpc(db, phone, 'join_competition', pin, '', codes[0].code.toLowerCase());
    expect(j.player_id).toBeTruthy();
    const st = await begin(db, phone, c.id);
    await advance(db, 6000);
    await rpc(db, phone, 'attempt_state', st.attempt_id);

    // jiné zařízení (nový prohlížeč) se stejným kódem = stejný hráč, limit platí
    const laptop = await createUser(db, true);
    const j2 = await rpc(db, laptop, 'join_competition', pin, 'Anna', codes[0].code);
    expect(j2.player_id).toBe(j.player_id);
    await expect(rpc(db, laptop, 'start_attempt', c.id)).rejects.toThrow(/Vyčerpali/);
    // původní zařízení už přístup nemá
    await expect(rpc(db, phone, 'competition_info', c.id)).rejects.toThrow();
    // učitel přidělí další pokus
    await rpc(db, A.teacher, 'grant_extra_attempts', j.player_id, 1);
    const st2 = await rpc(db, laptop, 'start_attempt', c.id);
    expect(st2.attempt_no).toBe(2);
  });
});
