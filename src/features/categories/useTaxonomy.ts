import { supabase } from '../../services/supabase';
import { api, errorMessage } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import type { Category, Subject, Tag } from '../../types';

export interface Taxonomy {
  subjects: Subject[];
  categories: Category[];
  tags: Tag[];
  counts: Record<string, { direct: number; total: number }>;
}

export async function loadTaxonomy(): Promise<Taxonomy> {
  const [s, c, t, n] = await Promise.all([
    supabase.from('subjects').select('*').order('name'),
    supabase.from('categories').select('*').order('sort_order').order('name'),
    supabase.from('tags').select('*').order('name'),
    api.categoryCounts(),
  ]);
  for (const r of [s, c, t]) if (r.error) throw new Error(errorMessage(r.error));
  const counts: Taxonomy['counts'] = {};
  for (const x of n) counts[x.category_id] = { direct: x.direct_active, total: x.total_active };
  return { subjects: s.data as Subject[], categories: c.data as Category[], tags: t.data as Tag[], counts };
}

export function useTaxonomy() {
  return useAsync(loadTaxonomy, []);
}

/** Cesta okruhu „Předmět / Rodič > Dítě“. */
export function categoryPath(tax: Taxonomy, id: string, withSubject = false): string {
  const byId = new Map(tax.categories.map((c) => [c.id, c]));
  const parts: string[] = [];
  let cur = byId.get(id);
  let guard = 0;
  while (cur && guard++ < 50) { parts.unshift(cur.name); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined; }
  const path = parts.join(' > ');
  if (!withSubject) return path;
  const subj = tax.subjects.find((s) => s.id === byId.get(id)?.subject_id);
  return subj ? `${subj.name} / ${path}` : path;
}

/** Strom okruhů v pořadí pro zobrazení s odsazením. */
export function flatTree(tax: Taxonomy, subjectId?: string): { cat: Category; depth: number }[] {
  const out: { cat: Category; depth: number }[] = [];
  const children = new Map<string | null, Category[]>();
  for (const c of tax.categories) {
    if (subjectId && c.subject_id !== subjectId) continue;
    const k = c.parent_id;
    children.set(k, [...(children.get(k) ?? []), c]);
  }
  const walk = (parent: string | null, depth: number) => {
    for (const c of (children.get(parent) ?? []).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'cs'))) {
      out.push({ cat: c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
