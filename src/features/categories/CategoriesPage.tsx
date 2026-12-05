import { useState } from 'react';
import { supabase } from '../../services/supabase';
import { errorMessage } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { Empty, ErrorBox, Spinner, useConfirm, useToast } from '../../components/ui';
import { flatTree, useTaxonomy } from './useTaxonomy';

export function CategoriesPage() {
  const tax = useTaxonomy();
  const { session } = useAuth();
  const uid = session!.user.id;
  const toast = useToast();
  const confirm = useConfirm();
  const [newSubject, setNewSubject] = useState('');
  const [newCat, setNewCat] = useState<Record<string, string>>({});
  const [newTag, setNewTag] = useState('');
  const [editing, setEditing] = useState<{ id: string; table: 'subjects' | 'categories' | 'tags'; name: string } | null>(null);

  async function exec(p: PromiseLike<{ error: unknown }>, ok: string) {
    const { error } = await p;
    if (error) toast(errorMessage(error), 'error');
    else { toast(ok); void tax.reload(); }
  }

  if (tax.loading && !tax.data) return <Spinner />;
  if (!tax.data) return <ErrorBox error={tax.error} onRetry={tax.reload} />;
  const t = tax.data;

  const nameCell = (table: 'subjects' | 'categories' | 'tags', id: string, name: string) =>
    editing?.id === id ? (
      <form className="row gap-s" onSubmit={(e) => { e.preventDefault(); void exec(supabase.from(table).update({ name: editing.name.trim() }).eq('id', id), 'Přejmenováno.'); setEditing(null); }}>
        <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus maxLength={200} />
        <button className="btn btn-small btn-primary">Uložit</button>
        <button type="button" className="btn btn-small" onClick={() => setEditing(null)}>Zrušit</button>
      </form>
    ) : <button className="btn-link" onClick={() => setEditing({ id, table, name })} title="Přejmenovat">{name}</button>;

  return (
    <div>
      <h1>Předměty a okruhy</h1>
      <p className="muted">Okruhy mohou mít podokruhy. Jedna otázka může patřit do více okruhů zároveň bez kopírování. Čísla udávají počet aktivních otázek (přímo / včetně podokruhů).</p>

      <form className="row gap-s card" onSubmit={(e) => { e.preventDefault(); if (!newSubject.trim()) return; void exec(supabase.from('subjects').insert({ owner_id: uid, name: newSubject.trim() }), 'Předmět vytvořen.'); setNewSubject(''); }}>
        <input placeholder="Nový předmět, např. Český jazyk" value={newSubject} onChange={(e) => setNewSubject(e.target.value)} maxLength={200} aria-label="Název nového předmětu" />
        <button className="btn btn-primary">Přidat předmět</button>
      </form>

      {!t.subjects.length && <Empty>Zatím nemáte žádný předmět. Přidejte první nebo vložte ukázková data v Přehledu.</Empty>}

      {t.subjects.map((s) => (
        <section key={s.id} className="card">
          <div className="row between">
            <h2>{nameCell('subjects', s.id, s.name)}</h2>
            <button className="btn btn-small btn-danger-ghost" onClick={async () => {
              if (await confirm({ title: 'Smazat předmět', danger: true, message: `Smazat předmět „${s.name}“ včetně všech jeho okruhů? Otázky zůstanou, ale ztratí zařazení do těchto okruhů.`, confirmLabel: 'Smazat' }))
                void exec(supabase.from('subjects').delete().eq('id', s.id), 'Předmět smazán.');
            }}>Smazat</button>
          </div>
          <table className="tbl">
            <thead><tr><th>Okruh</th><th className="num">Aktivní otázky</th><th></th></tr></thead>
            <tbody>
              {flatTree(t, s.id).map(({ cat, depth }) => (
                <tr key={cat.id}>
                  <td style={{ paddingLeft: 8 + depth * 22 }}>{depth > 0 && <span className="muted">↳ </span>}{nameCell('categories', cat.id, cat.name)}</td>
                  <td className="num">{t.counts[cat.id]?.direct ?? 0}{(t.counts[cat.id]?.total ?? 0) !== (t.counts[cat.id]?.direct ?? 0) && <span className="muted"> / {t.counts[cat.id]?.total}</span>}</td>
                  <td className="actions">
                    <button className="btn btn-small" onClick={() => setNewCat({ ...newCat, [s.id]: newCat[s.id] ?? '', [`parent:${s.id}`]: cat.id })}>+ podokruh</button>
                    <button className="btn btn-small btn-danger-ghost" onClick={async () => {
                      if (await confirm({ title: 'Smazat okruh', danger: true, message: `Smazat okruh „${cat.name}“ i s podokruhy? Otázky zůstanou v databázi; otázka, která by nepatřila do žádného okruhu, se nebude dát použít v kvízu, dokud ji znovu nezařadíte.`, confirmLabel: 'Smazat' }))
                        void exec(supabase.from('categories').delete().eq('id', cat.id), 'Okruh smazán.');
                    }}>Smazat</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <form className="row gap-s" onSubmit={(e) => {
            e.preventDefault();
            const name = (newCat[s.id] ?? '').trim();
            if (!name) return;
            const parent = newCat[`parent:${s.id}`] || null;
            void exec(supabase.from('categories').insert({ owner_id: uid, subject_id: s.id, parent_id: parent, name }), 'Okruh vytvořen.');
            setNewCat({ ...newCat, [s.id]: '', [`parent:${s.id}`]: '' });
          }}>
            <select value={newCat[`parent:${s.id}`] ?? ''} onChange={(e) => setNewCat({ ...newCat, [`parent:${s.id}`]: e.target.value })} aria-label="Nadřazený okruh">
              <option value="">(hlavní okruh)</option>
              {flatTree(t, s.id).map(({ cat, depth }) => <option key={cat.id} value={cat.id}>{'— '.repeat(depth)}{cat.name}</option>)}
            </select>
            <input placeholder="Název okruhu" value={newCat[s.id] ?? ''} onChange={(e) => setNewCat({ ...newCat, [s.id]: e.target.value })} maxLength={200} aria-label="Název nového okruhu" />
            <button className="btn">Přidat okruh</button>
          </form>
        </section>
      ))}

      <section className="card">
        <h2>Štítky</h2>
        <div className="row wrap gap-s">
          {t.tags.map((tag) => (
            <span key={tag.id} className="chip">
              {nameCell('tags', tag.id, tag.name)}
              <button className="chip-x" aria-label={`Smazat štítek ${tag.name}`} onClick={async () => {
                if (await confirm({ title: 'Smazat štítek', message: `Smazat štítek „${tag.name}“? Otázky zůstanou.`, danger: true }))
                  void exec(supabase.from('tags').delete().eq('id', tag.id), 'Štítek smazán.');
              }}>✕</button>
            </span>
          ))}
          {!t.tags.length && <span className="muted">Žádné štítky.</span>}
        </div>
        <form className="row gap-s" onSubmit={(e) => { e.preventDefault(); if (!newTag.trim()) return; void exec(supabase.from('tags').insert({ owner_id: uid, name: newTag.trim() }), 'Štítek vytvořen.'); setNewTag(''); }}>
          <input placeholder="Nový štítek" value={newTag} onChange={(e) => setNewTag(e.target.value)} maxLength={100} aria-label="Nový štítek" />
          <button className="btn">Přidat štítek</button>
        </form>
      </section>
    </div>
  );
}
