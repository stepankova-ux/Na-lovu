import { describe, test, expect, beforeAll } from 'vitest';
import { createDb, createUser, rpc, sqlAs, sql, type Db } from './harness';

let db: Db;
beforeAll(async () => { db = await createDb(); });

const row = (n: number, over: Record<string, unknown> = {}) => ({
  row: n + 1, id: String(n).padStart(3, '0'), predmet: 'Čeština', okruhy: ['Česká literatura > Literatura 20. století', 'Maturitní opakování'],
  podokruh: '', stitky: ['maturita', 'próza'], otazka: `Kdo napsal dílo č. ${n}? Žluťoučký kůň úpěl ďábelské ódy.`,
  odpoved_a: 'Čapek', odpoved_b: 'Hašek', odpoved_c: 'Hrabal', odpoved_d: 'Škvorecký', spravna_odpoved: 'a',
  obtiznost: '2', rocnik: '4. ročník', vysvetleni: '', ...over,
});

describe('Import otázek', () => {
  test('nové okruhy, diakritika, ID 001, více okruhů bez duplikace', async () => {
    const t = await createUser(db, false);
    const bad = await rpc(db, t, 'import_questions', [row(1)], 'add', { create_categories: false });
    expect(bad.ok).toBe(false);
    expect(bad.errors[0].message).toMatch(/neexistuje/);
    const ok = await rpc(db, t, 'import_questions', [row(1), row(2)], 'add', { create_categories: true });
    expect(ok).toMatchObject({ ok: true, inserted: 2, updated: 0 });
    const qs = await sqlAs(db, t, 'select custom_id, text from questions order by custom_id');
    expect(qs.map((q: any) => q.custom_id)).toEqual(['001', '002']);
    expect(qs[0].text).toContain('Žluťoučký kůň úpěl ďábelské ódy');
    const cats = await sqlAs(db, t, 'select name, parent_id from categories order by name');
    expect(cats.map((c: any) => c.name).sort((a: string, b: string) => a.localeCompare(b, 'cs')))
      .toEqual(['Česká literatura', 'Literatura 20. století', 'Maturitní opakování']);
    const qc = await sqlAs(db, t, 'select count(*)::int n from question_categories');
    expect(qc[0].n).toBe(4);
    const tags = await sqlAs(db, t, 'select name from tags order by name');
    expect(tags.map((x: any) => x.name)).toEqual(['maturita', 'próza']);
  });

  test('chybný import nic nezapíše a vrátí chyby s čísly řádků', async () => {
    const t = await createUser(db, false);
    await rpc(db, t, 'import_questions', [row(1)], 'add', { create_categories: true });
    const res = await rpc(db, t, 'import_questions', [
      row(5),
      row(6, { spravna_odpoved: 'E' }),
      row(7, { odpoved_b: 'Čapek' }),
      row(8, { otazka: '' }),
      row(5, { otazka: 'jiná' }),
      row(1),
      row(9, { obtiznost: '7' }),
    ], 'add', { create_categories: true });
    expect(res.ok).toBe(false);
    const byRow = res.errors.map((e: any) => [e.row, e.message]);
    expect(byRow).toEqual(expect.arrayContaining([
      [7, expect.stringMatching(/Správná odpověď/)],
      [8, expect.stringMatching(/různé/)],
      [9, expect.stringMatching(/text otázky/)],
      [6, expect.stringMatching(/vícekrát/)],
      [2, expect.stringMatching(/už existuje/)],
      [10, expect.stringMatching(/Obtížnost/)],
    ]));
    expect((await sqlAs(db, t, 'select count(*)::int n from questions'))[0].n).toBe(1);
  });

  test('bezpečný reimport: aktualizace podle vlastního ID zachová ID otázky i možností', async () => {
    const t = await createUser(db, false);
    await rpc(db, t, 'import_questions', [row(1), row(2)], 'add', { create_categories: true });
    const [before] = await sqlAs(db, t, `select q.id, (select array_agg(o.id order by o.letter) from question_options o where o.question_id = q.id) opts from questions q where custom_id = '001'`);
    const res = await rpc(db, t, 'import_questions', [row(1, { otazka: 'Nové znění', spravna_odpoved: 'C' }), row(3)], 'upsert', { create_categories: true });
    expect(res).toMatchObject({ ok: true, inserted: 1, updated: 1 });
    const [after] = await sqlAs(db, t, `select q.id, q.text, (select array_agg(o.id order by o.letter) from question_options o where o.question_id = q.id) opts, (select letter from question_options o where o.question_id = q.id and is_correct) ok from questions q where custom_id = '001'`);
    expect(after.id).toBe(before.id);
    expect(after.opts).toEqual(before.opts);
    expect(after.text).toBe('Nové znění');
    expect(after.ok).toBe('C');
  });

  test('nahrazení vybrané části vyžaduje potvrzení', async () => {
    const t = await createUser(db, false);
    await rpc(db, t, 'import_questions', [row(1), row(2)], 'add', { create_categories: true });
    await rpc(db, t, 'import_questions', [row(10, { predmet: 'Zeměpis', okruhy: ['Evropa'] })], 'add', { create_categories: true });
    const [subj] = await sqlAs(db, t, `select id from subjects where name = 'Čeština'`);
    const no = await rpc(db, t, 'import_questions', [row(3)], 'replace', { create_categories: true, replace_scope: { subject_id: subj.id } });
    expect(no.ok).toBe(false);
    const yes = await rpc(db, t, 'import_questions', [row(3)], 'replace', { create_categories: true, replace_scope: { subject_id: subj.id }, confirm_replace: true });
    expect(yes).toMatchObject({ ok: true, deleted: 2, inserted: 1 });
    const ids = (await sqlAs(db, t, 'select custom_id from questions order by 1')).map((r: any) => r.custom_id);
    expect(ids).toEqual(['003', '010']);
  });
});

describe('Zálohy a ukázková data', () => {
  test('JSON záloha a obnova do jiného účtu', async () => {
    const t = await createUser(db, false);
    const demo = await rpc(db, t, 'create_demo_content');
    expect(demo.questions).toBe(28);
    expect((await rpc(db, t, 'create_demo_content')).questions).toBe(0);   // idempotentní
    const backup = await rpc(db, t, 'backup_export');
    expect(backup.format).toBe('na-lovu-backup');
    expect(backup.questions).toHaveLength(28);
    expect(backup.quizzes).toHaveLength(2);
    const t2 = await createUser(db, false);
    const r = await rpc(db, t2, 'backup_restore', backup);
    expect(r).toMatchObject({ questions: 28, quizzes: 2, skipped_existing: 0 });
    const multi = await sqlAs(db, t2, `select count(*)::int n from question_categories qc join questions q on q.id = qc.question_id where q.custom_id = 'D001'`);
    expect(multi[0].n).toBe(3);
    const quizzes = await sqlAs(db, t2, `select q.draw_mode, (select sum(weight)::int from quiz_categories qc where qc.quiz_id = q.id) w from quizzes q order by name`);
    expect(quizzes.find((q: any) => q.draw_mode === 'weighted').w).toBe(100);
    // opakovaná obnova nepřidá duplicitní otázky
    const r2 = await rpc(db, t2, 'backup_restore', backup);
    expect(r2.skipped_existing).toBe(28);
    // data prvního učitele zůstala oddělená
    expect((await sqlAs(db, t, 'select count(*)::int n from questions'))[0].n).toBe(28);
    // ukázkový kvíz jde publikovat a hrát
    const quizId = (await sqlAs(db, t2, `select id from quizzes where mode = 'time_challenge' limit 1`))[0].id;
    const [c] = await sqlAs(db, t2, `insert into competitions (owner_id, quiz_id, name) values ($1, $2, 'Demo') returning id`, [t2.id, quizId]);
    const pub = await rpc(db, t2, 'publish_competition', c.id);
    expect(pub.question_count).toBe(28);
    const exp = await rpc(db, t2, 'account_export');
    expect(exp.account.id).toBe(t2.id);
    const rows = await sql(db, 'select count(*)::int n from questions where owner_id = $1', [t2.id]);
    expect(rows[0].n).toBe(28);
  });
});
