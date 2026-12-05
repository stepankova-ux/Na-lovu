import type { Question } from '../../types';
import { joinMulti } from '../../utils/csv';
import { categoryPath, type Taxonomy } from '../categories/useTaxonomy';
import type { Cell } from '../../utils/exportFile';

export const EXPORT_HEADER = ['id', 'predmet', 'okruhy', 'podokruh', 'stitky', 'otazka', 'odpoved_a', 'odpoved_b', 'odpoved_c', 'odpoved_d', 'spravna_odpoved', 'obtiznost', 'rocnik', 'vysvetleni'];

export function questionRows(qs: Question[], tax: Taxonomy): Cell[][] {
  return qs.map((q) => {
    const opt = (l: string) => q.question_options.find((o) => o.letter === l)?.text ?? '';
    return [
      q.custom_id ?? '',
      tax.subjects.find((s) => s.id === q.subject_id)?.name ?? '',
      joinMulti(q.question_categories.map((c) => categoryPath(tax, c.category_id))),
      q.subcategory ?? '',
      joinMulti(q.question_tags.map((t) => tax.tags.find((x) => x.id === t.tag_id)?.name ?? '').filter(Boolean)),
      q.text, opt('A'), opt('B'), opt('C'), opt('D'),
      q.question_options.find((o) => o.is_correct)?.letter ?? '',
      q.difficulty === null ? '' : String(q.difficulty),
      q.grade ?? '', q.explanation ?? '',
    ];
  });
}
