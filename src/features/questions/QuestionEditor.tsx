import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { supabase } from '../../services/supabase';
import type { Question } from '../../types';
import { Field, Modal, useAction } from '../../components/ui';
import { ImageField } from '../../components/ImageField';
import { categoryPath, flatTree, type Taxonomy } from '../categories/useTaxonomy';

const LETTERS = ['A', 'B', 'C', 'D'] as const;

export function QuestionEditor({ question, tax, onClose, onSaved }: {
  question: Question | null; tax: Taxonomy; onClose: () => void; onSaved: () => void;
}) {
  const q = question;
  const [text, setText] = useState(q?.text ?? '');
  const [customId, setCustomId] = useState(q?.custom_id ?? '');
  const [opts, setOpts] = useState<string[]>(LETTERS.map((l) => q?.question_options.find((o) => o.letter === l)?.text ?? ''));
  const [correct, setCorrect] = useState<string>(q?.question_options.find((o) => o.is_correct)?.letter ?? 'A');
  const [cats, setCats] = useState<string[]>(q?.question_categories.map((c) => c.category_id) ?? []);
  const [subjectId, setSubjectId] = useState<string>(q?.subject_id ?? '');
  const [subcategory, setSubcategory] = useState(q?.subcategory ?? '');
  const [tags, setTags] = useState<string>(q?.question_tags.map((t) => tax.tags.find((x) => x.id === t.tag_id)?.name).filter(Boolean).join(', ') ?? '');
  const [difficulty, setDifficulty] = useState<string>(q?.difficulty ? String(q.difficulty) : '');
  const [grade, setGrade] = useState(q?.grade ?? '');
  const [explanation, setExplanation] = useState(q?.explanation ?? '');
  const [image, setImage] = useState<string | null>(q?.image_path ?? null);
  const [catFilter, setCatFilter] = useState(q?.subject_id ?? '');
  const [usage, setUsage] = useState<{ competitions: number; shown: number; correct: number } | null>(null);
  const { busy, run } = useAction();

  useEffect(() => {
    if (!q) return;
    supabase.from('competition_questions').select('competition_id, attempt_questions(status)').eq('source_question_id', q.id).then(({ data }) => {
      if (!data) return;
      const aqs = data.flatMap((d) => (d.attempt_questions as { status: string }[]) ?? []);
      setUsage({ competitions: new Set(data.map((d) => d.competition_id)).size, shown: aqs.length, correct: aqs.filter((a) => a.status === 'correct').length });
    });
  }, [q]);

  const dupOpts = new Set(opts.map((o) => o.trim().toLowerCase()).filter(Boolean)).size !== opts.filter((o) => o.trim()).length;
  const valid = text.trim() && opts.every((o) => o.trim()) && !dupOpts && cats.length > 0;

  async function save() {
    const id = await run(() => api.saveQuestion({
      id: q?.id, custom_id: customId, text, options: opts, correct, category_ids: cats,
      subject_id: subjectId || null, subcategory, difficulty: difficulty || null, grade, explanation, image_path: image,
      tag_names: tags.split(',').map((s) => s.trim()).filter(Boolean),
    }), 'Otázka uložena.');
    if (id) { onSaved(); onClose(); }
  }

  return (
    <Modal title={q ? 'Upravit otázku' : 'Nová otázka'} onClose={onClose} wide footer={
      <>
        <button className="btn" onClick={onClose}>Zrušit</button>
        <button className="btn btn-primary" disabled={!valid || busy} onClick={save}>{busy ? 'Ukládám…' : 'Uložit'}</button>
      </>
    }>
      <div className="grid-2">
        <Field label="Vlastní ID (volitelné)" hint="Textové, např. 001. Slouží k aktualizaci importem.">
          <input value={customId} onChange={(e) => setCustomId(e.target.value)} maxLength={64} />
        </Field>
        <Field label="Předmět">
          <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">(podle prvního okruhu)</option>
            {tax.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Text otázky">
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={5000} />
      </Field>
      <fieldset className="fieldset">
        <legend>Odpovědi – označte právě jednu správnou</legend>
        {LETTERS.map((l, i) => (
          <div key={l} className="row gap-s opt-row">
            <label className="check" title="Správná odpověď">
              <input type="radio" name="correct" checked={correct === l} onChange={() => setCorrect(l)} aria-label={`Odpověď ${l} je správná`} />
              <strong>{l}</strong>
            </label>
            <input className={correct === l ? 'input-correct' : ''} value={opts[i]} maxLength={1000}
              onChange={(e) => setOpts(opts.map((o, j) => (j === i ? e.target.value : o)))} aria-label={`Odpověď ${l}`} />
          </div>
        ))}
        {dupOpts && <p className="field-error">Odpovědi musí být navzájem různé.</p>}
      </fieldset>
      <fieldset className="fieldset">
        <legend>Okruhy (alespoň jeden)</legend>
        <div className="row gap-s wrap">
          {cats.map((c) => (
            <span key={c} className="chip">{categoryPath(tax, c, true)}<button className="chip-x" aria-label="Odebrat" onClick={() => setCats(cats.filter((x) => x !== c))}>✕</button></span>
          ))}
        </div>
        <div className="row gap-s">
          <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Předmět pro výběr okruhu">
            {tax.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value="" onChange={(e) => { if (e.target.value && !cats.includes(e.target.value)) setCats([...cats, e.target.value]); }} aria-label="Přidat okruh">
            <option value="">+ přidat okruh…</option>
            {flatTree(tax, catFilter || tax.subjects[0]?.id).map(({ cat, depth }) => <option key={cat.id} value={cat.id}>{'— '.repeat(depth)}{cat.name}</option>)}
          </select>
        </div>
      </fieldset>
      <div className="grid-3">
        <Field label="Podokruh (text)"><input value={subcategory} onChange={(e) => setSubcategory(e.target.value)} maxLength={200} /></Field>
        <Field label="Obtížnost">
          <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
            <option value="">neuvedeno</option>{[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </Field>
        <Field label="Ročník"><input value={grade} onChange={(e) => setGrade(e.target.value)} maxLength={50} placeholder="např. 3. ročník" /></Field>
      </div>
      <Field label="Štítky" hint="Oddělte čárkou."><input value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
      <Field label="Vysvětlení (zobrazí se v přehledu po hře)"><textarea rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} maxLength={5000} /></Field>
      <ImageField label="Obrázek k otázce" value={image} onChange={setImage} />
      {q && (
        <p className="small muted">
          Vytvořeno {new Date(q.created_at).toLocaleString('cs-CZ')}, změněno {new Date(q.updated_at).toLocaleString('cs-CZ')}.
          {usage && <> Použito v {usage.competitions} soutěžích, zobrazeno {usage.shown}×, správně {usage.shown ? Math.round((usage.correct / usage.shown) * 100) : 0} %.</>}
        </p>
      )}
    </Modal>
  );
}
