import { useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import type { Question } from '../../types';
import { Badge, Empty, ErrorBox, Modal, Spinner, useAction, useConfirm } from '../../components/ui';
import { categoryPath, flatTree, useTaxonomy } from '../categories/useTaxonomy';
import { QuestionEditor } from './QuestionEditor';
import { loadQuestions } from './loadQuestions';
import { normalizeText } from '../../utils/importParse';

export function QuestionsPage() {
  const tax = useTaxonomy();
  const qs = useAsync(loadQuestions, []);
  const [search, setSearch] = useState('');
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const [grade, setGrade] = useState('');
  const [status, setStatus] = useState<'active' | 'archived' | 'all'>('active');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Question | null | 'new'>(null);
  const [bulk, setBulk] = useState<null | 'add_categories' | 'remove_categories' | 'set_categories' | 'add_tags' | 'remove_tags'>(null);
  const [bulkCats, setBulkCats] = useState<string[]>([]);
  const [bulkTags, setBulkTags] = useState('');
  const [limit, setLimit] = useState(100);
  const confirm = useConfirm();
  const { busy, run } = useAction();

  const descendants = useMemo(() => {
    if (!tax.data || !category) return null;
    const set = new Set([category]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of tax.data.categories) if (c.parent_id && set.has(c.parent_id) && !set.has(c.id)) { set.add(c.id); grew = true; }
    }
    return set;
  }, [tax.data, category]);

  const filtered = useMemo(() => {
    const s = normalizeText(search);
    return (qs.data ?? []).filter((q) => {
      if (status !== 'all' && q.status !== status) return false;
      if (subject && q.subject_id !== subject) return false;
      if (descendants && !q.question_categories.some((c) => descendants.has(c.category_id))) return false;
      if (tag && !q.question_tags.some((t) => t.tag_id === tag)) return false;
      if (difficulty && String(q.difficulty ?? '') !== difficulty) return false;
      if (grade && (q.grade ?? '') !== grade) return false;
      if (s) {
        const hay = normalizeText([q.custom_id, q.text, q.explanation, ...q.question_options.map((o) => o.text)].join(' '));
        if (!hay.includes(s)) return false;
      }
      return true;
    });
  }, [qs.data, search, subject, descendants, tag, difficulty, grade, status]);

  if ((tax.loading && !tax.data) || (qs.loading && !qs.data)) return <Spinner />;
  if (!tax.data || !qs.data) return <ErrorBox error={tax.error ?? qs.error} onRetry={() => { void tax.reload(); void qs.reload(); }} />;
  const t = tax.data;
  const grades = [...new Set(qs.data.map((q) => q.grade).filter(Boolean))] as string[];
  const ids = [...selected];
  const allShownSelected = filtered.length > 0 && filtered.every((q) => selected.has(q.id));
  const reloadAll = () => { void qs.reload(); void tax.reload(); };

  async function bulkAction(action: string, extra: Record<string, unknown> = {}, msg = 'Hotovo.') {
    const n = await run(() => api.bulkQuestions(ids, { action, ...extra }), msg);
    if (n !== undefined) { if (action === 'delete') setSelected(new Set()); reloadAll(); }
  }

  return (
    <div>
      <div className="row between wrap">
        <h1>Databáze otázek</h1>
        <button className="btn btn-primary" onClick={() => setEditing('new')} disabled={!t.categories.length}
          title={!t.categories.length ? 'Nejprve vytvořte předmět a okruh' : ''}>+ Nová otázka</button>
      </div>
      {!t.categories.length && <p className="alert alert-info">Nejprve vytvořte předmět a alespoň jeden okruh v sekci Předměty a okruhy.</p>}

      <div className="filters card">
        <input type="search" placeholder="Hledat v textu, odpovědích, ID…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Hledat" />
        <select value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Předmět"><option value="">Všechny předměty</option>{t.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Okruh">
          <option value="">Všechny okruhy</option>
          {t.subjects.map((s) => (
            <optgroup key={s.id} label={s.name}>
              {flatTree(t, s.id).map(({ cat, depth }) => <option key={cat.id} value={cat.id}>{'— '.repeat(depth)}{cat.name} ({t.counts[cat.id]?.total ?? 0})</option>)}
            </optgroup>
          ))}
        </select>
        <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Štítek"><option value="">Všechny štítky</option>{t.tags.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)} aria-label="Obtížnost"><option value="">Obtížnost</option>{[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d}</option>)}</select>
        <select value={grade} onChange={(e) => setGrade(e.target.value)} aria-label="Ročník"><option value="">Ročník</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select>
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Stav">
          <option value="active">Aktivní</option><option value="archived">Archivované</option><option value="all">Vše</option>
        </select>
      </div>

      <div className="row between wrap bulkbar">
        <span>{filtered.length} otázek{selected.size > 0 && <> · vybráno <strong>{selected.size}</strong></>}</span>
        <div className="row gap-s wrap">
          <button className="btn btn-small" onClick={() => setSelected(new Set([...selected, ...filtered.map((q) => q.id)]))}>Vybrat vše ({filtered.length})</button>
          <button className="btn btn-small" onClick={() => setSelected(new Set())} disabled={!selected.size}>Zrušit výběr</button>
          {selected.size > 0 && (
            <>
              <button className="btn btn-small" onClick={() => { setBulk('add_categories'); setBulkCats([]); }}>Přidat do okruhu</button>
              <button className="btn btn-small" onClick={() => { setBulk('set_categories'); setBulkCats([]); }}>Přesunout do okruhu</button>
              <button className="btn btn-small" onClick={() => { setBulk('remove_categories'); setBulkCats([]); }}>Odebrat z okruhu</button>
              <button className="btn btn-small" onClick={() => { setBulk('add_tags'); setBulkTags(''); }}>Přidat štítky</button>
              <button className="btn btn-small" onClick={() => { setBulk('remove_tags'); setBulkTags(''); }}>Odebrat štítky</button>
              <button className="btn btn-small" disabled={busy} onClick={() => bulkAction('archive', {}, 'Archivováno.')}>Archivovat</button>
              <button className="btn btn-small" disabled={busy} onClick={() => bulkAction('activate', {}, 'Aktivováno.')}>Aktivovat</button>
              <button className="btn btn-small btn-danger-ghost" disabled={busy} onClick={async () => {
                if (await confirm({ title: 'Smazat otázky', danger: true, confirmLabel: 'Smazat', message: `Trvale smazat ${selected.size} otázek? Již publikované soutěže nejsou dotčeny (mají vlastní kopii).` }))
                  void bulkAction('delete', {}, 'Smazáno.');
              }}>Smazat</button>
            </>
          )}
        </div>
      </div>

      {!filtered.length ? <Empty>Žádné otázky neodpovídají filtru.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="Vybrat zobrazené" checked={allShownSelected} onChange={(e) => {
                  const n = new Set(selected);
                  filtered.forEach((q) => (e.target.checked ? n.add(q.id) : n.delete(q.id)));
                  setSelected(n);
                }} /></th>
                <th>ID</th><th>Otázka</th><th>Okruhy</th><th>Obt.</th><th>Ročník</th><th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, limit).map((q) => (
                <tr key={q.id} className={q.status === 'archived' ? 'archived' : ''}>
                  <td><input type="checkbox" aria-label="Vybrat" checked={selected.has(q.id)} onChange={(e) => {
                    const n = new Set(selected); if (e.target.checked) n.add(q.id); else n.delete(q.id); setSelected(n);
                  }} /></td>
                  <td className="mono">{q.custom_id ?? '–'}</td>
                  <td>
                    <button className="btn-link text-left" onClick={() => setEditing(q)}>{q.text}</button>
                    <div className="small muted">✓ {q.question_options.find((o) => o.is_correct)?.text}
                      {q.question_tags.length > 0 && <> · {q.question_tags.map((x) => t.tags.find((tt) => tt.id === x.tag_id)?.name).join(', ')}</>}
                      {q.image_path && ' · 🖼'}
                    </div>
                  </td>
                  <td className="small">{q.question_categories.map((c) => categoryPath(t, c.category_id)).join('; ')}</td>
                  <td>{q.difficulty ?? ''}</td>
                  <td className="small">{q.grade ?? ''}</td>
                  <td className="actions">
                    {q.status === 'archived' && <Badge>archiv</Badge>}
                    <button className="btn btn-small" onClick={async () => { await run(() => api.duplicateQuestion(q.id), 'Otázka zkopírována.'); reloadAll(); }}>Duplikovat</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length > limit && <button className="btn btn-block" onClick={() => setLimit(limit + 200)}>Zobrazit další ({filtered.length - limit})</button>}
        </div>
      )}

      {editing && <QuestionEditor question={editing === 'new' ? null : editing} tax={t} onClose={() => setEditing(null)} onSaved={reloadAll} />}

      {bulk && (
        <Modal title={{ add_categories: 'Přidat do okruhů', set_categories: 'Přesunout do okruhů', remove_categories: 'Odebrat z okruhů', add_tags: 'Přidat štítky', remove_tags: 'Odebrat štítky' }[bulk]}
          onClose={() => setBulk(null)} footer={
            <>
              <button className="btn" onClick={() => setBulk(null)}>Zrušit</button>
              <button className="btn btn-primary" disabled={busy || (bulk.includes('categories') ? !bulkCats.length : !bulkTags.trim())} onClick={async () => {
                await bulkAction(bulk, bulk.includes('categories') ? { category_ids: bulkCats } : { tag_names: bulkTags.split(',').map((s) => s.trim()).filter(Boolean) });
                setBulk(null);
              }}>Použít na {selected.size} otázek</button>
            </>
          }>
          {bulk.includes('categories') ? (
            <div className="checklist">
              {t.subjects.map((s) => (
                <div key={s.id}><strong>{s.name}</strong>
                  {flatTree(t, s.id).map(({ cat, depth }) => (
                    <label key={cat.id} className="check" style={{ paddingLeft: depth * 18 }}>
                      <input type="checkbox" checked={bulkCats.includes(cat.id)} onChange={(e) => setBulkCats(e.target.checked ? [...bulkCats, cat.id] : bulkCats.filter((x) => x !== cat.id))} /> {cat.name}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <label className="field"><span className="field-label">Štítky oddělené čárkou</span><input value={bulkTags} onChange={(e) => setBulkTags(e.target.value)} autoFocus /></label>
          )}
        </Modal>
      )}
    </div>
  );
}
