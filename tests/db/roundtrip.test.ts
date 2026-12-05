import { describe, test, expect, beforeAll } from 'vitest';
import { createDb, createUser, rpc, sqlAs, type Db, type User } from './harness';
import { questionRows, EXPORT_HEADER } from '../../src/features/import-export/questionsExport';
import { toCsv } from '../../src/utils/csv';
import { buildXlsx } from '../../src/utils/exportFile';
import { autoMap, buildRows, parseCsv, parseXlsx, validateRows } from '../../src/utils/importParse';
import { categoryPath, type Taxonomy } from '../../src/features/categories/useTaxonomy';
import type { Question } from '../../src/types';

let db: Db;
beforeAll(async () => { db = await createDb(); });

async function snapshot(u: User): Promise<{ qs: Question[]; tax: Taxonomy }> {
  const qs = await sqlAs(db, u, `
    select q.*, (select json_agg(o) from question_options o where o.question_id = q.id) as question_options,
      coalesce((select json_agg(json_build_object('category_id', category_id)) from question_categories where question_id = q.id), '[]') as question_categories,
      coalesce((select json_agg(json_build_object('tag_id', tag_id)) from question_tags where question_id = q.id), '[]') as question_tags
    from questions q order by custom_id`);
  const tax: Taxonomy = {
    subjects: await sqlAs(db, u, 'select * from subjects'),
    categories: await sqlAs(db, u, 'select * from categories'),
    tags: await sqlAs(db, u, 'select * from tags'),
    counts: {},
  };
  return { qs: qs as Question[], tax };
}

function canonical({ qs, tax }: { qs: Question[]; tax: Taxonomy }) {
  return qs.map((q) => ({
    id: q.custom_id, subject: tax.subjects.find((s) => s.id === q.subject_id)?.name, text: q.text,
    options: q.question_options.sort((a, b) => a.letter.localeCompare(b.letter)).map((o) => o.text),
    correct: q.question_options.find((o) => o.is_correct)?.letter, difficulty: q.difficulty, grade: q.grade, explanation: q.explanation,
    cats: q.question_categories.map((c) => categoryPath(tax, c.category_id)).sort(),
    tags: q.question_tags.map((t) => tax.tags.find((x) => x.id === t.tag_id)?.name).sort(),
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

describe('Export a zpětný import otázek', () => {
  test('CSV i XLSX: bezeztrátový přenos včetně záludných hodnot', async () => {
    const A = await createUser(db, false);
    await rpc(db, A, 'create_demo_content');
    const [s] = await sqlAs(db, A, `select id from subjects where name = 'Matematika'`);
    const [cat] = await sqlAs(db, A, `insert into categories (owner_id, subject_id, name) values ($1, $2, 'Výrazy | vzorce') returning id`, [A.id, s.id]);
    await rpc(db, A, 'save_question', {
      custom_id: '001', text: '=1+1 je vzorec? Uvozovky "takto"; středník a\nnový řádek', options: ['-2', '+2', '@2', "'2"],
      correct: 'B', category_ids: [cat.id], tag_names: ['a|b', 'zpětné \\ lomítko'], explanation: '=SUM(A1:A2)', grade: '007',
    });
    const src = await snapshot(A);
    const expected = canonical(src);

    for (const format of ['csv', 'xlsx'] as const) {
      const B = await createUser(db, false);
      const rows = questionRows(src.qs, src.tax);
      const table = format === 'csv'
        ? parseCsv(toCsv([EXPORT_HEADER, ...rows], ';'))
        : await parseXlsx(await buildXlsx([{ name: 'Otázky', header: EXPORT_HEADER, rows }]));
      const mapping = autoMap(table.headers);
      const parsed = buildRows(table, mapping);
      expect(validateRows(parsed, mapping).errors).toEqual([]);
      const res = await rpc(db, B, 'import_questions', parsed, 'upsert', { create_categories: true });
      expect(res.ok).toBe(true);
      expect(res.inserted).toBe(29);
      expect(canonical(await snapshot(B))).toEqual(expected);
      // opakovaný import stejného souboru = jen aktualizace, žádné duplicity
      const again = await rpc(db, B, 'import_questions', parsed, 'upsert', { create_categories: true });
      expect(again).toMatchObject({ ok: true, inserted: 0, updated: 29 });
      expect(canonical(await snapshot(B))).toEqual(expected);
    }
  });
});
