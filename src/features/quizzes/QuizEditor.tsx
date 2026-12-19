import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import type { DrawMode, GameMode, PoolPreview, QuizConfig } from '../../types';
import { ErrorBox, Field, NumberField, Spinner, Tabs, Warnings, useAction } from '../../components/ui';
import { flatTree, useTaxonomy } from '../categories/useTaxonomy';
import { loadQuestions } from '../questions/loadQuestions';
import { ThemeEditor } from '../theme-editor/ThemeEditor';
import { defaultSettings, emptyQuiz, poolCfg } from './defaults';
import { normalizeText } from '../../utils/importParse';
import { downloadJson, safeName } from '../../utils/exportFile';

type Tab = 'basic' | 'questions' | 'timer' | 'theme';

export function QuizEditor() {
  const { quizId } = useParams();
  const nav = useNavigate();
  const [searchParams] = useSearchParams();
  const isNew = !quizId || quizId === 'novy';
  const tax = useTaxonomy();
  const questions = useAsync(loadQuestions, []);
  const loaded = useAsync(async () => (isNew ? emptyQuiz() : await api.quizConfig(quizId!)), [quizId]);
  const [q, setQ] = useState<QuizConfig | null>(null);
  const [tab, setTab] = useState<Tab>(() => searchParams.get('tab') === 'timer' ? 'timer' : 'basic');
  const [preview, setPreview] = useState<PoolPreview | null>(null);
  const [basePool, setBasePool] = useState<Set<string>>(new Set());
  const [manualSearch, setManualSearch] = useState('');
  const [dirty, setDirty] = useState(false);
  const { busy, run } = useAction();

  useEffect(() => { if (loaded.data) setQ({ ...emptyQuiz(), ...loaded.data, settings: { ...defaultSettings(loaded.data.mode), ...loaded.data.settings } }); }, [loaded.data]);

  const cfgKey = q ? JSON.stringify([poolCfg(q), q.draw_mode]) : '';
  useEffect(() => {
    if (!q) return;
    const h = setTimeout(async () => {
      try {
        const [p, base] = await Promise.all([api.poolPreview(poolCfg(q), q.draw_mode), api.poolQuestions(poolCfg(q, false))]);
        setPreview(p);
        setBasePool(new Set(base.map((x) => x.question_id)));
      } catch { /* náhled není kritický */ }
    }, 350);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfgKey]);

  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [dirty]);

  const manualList = useMemo(() => {
    const s = normalizeText(manualSearch);
    return (questions.data ?? []).filter((x) => x.status === 'active' && (!s || normalizeText(`${x.custom_id ?? ''} ${x.text}`).includes(s)));
  }, [questions.data, manualSearch]);

  if (!q || !tax.data) return loaded.error || tax.error ? <ErrorBox error={loaded.error ?? tax.error} /> : <Spinner />;
  const t = tax.data;
  const upd = (patch: Partial<QuizConfig>) => { setQ({ ...q, ...patch }); setDirty(true); };
  const setS = (patch: Partial<QuizConfig['settings']>) => upd({ settings: { ...q.settings, ...patch } });
  const weightSum = q.category_ids.reduce((s, c) => s + (Number(q.weights[c]) || 0), 0);
  const inPool = (id: string) => (basePool.has(id) && !q.exclude_ids.includes(id)) || q.include_ids.includes(id);
  const toggleManual = (id: string, on: boolean) => {
    if (basePool.has(id)) upd({ exclude_ids: on ? q.exclude_ids.filter((x) => x !== id) : [...new Set([...q.exclude_ids, id])] });
    else upd({ include_ids: on ? [...new Set([...q.include_ids, id])] : q.include_ids.filter((x) => x !== id) });
  };
  const setManualAll = (on: boolean) => {
    const ids = manualList.map((x) => x.id);
    const inc = new Set(q.include_ids); const exc = new Set(q.exclude_ids);
    for (const id of ids) {
      if (basePool.has(id)) { if (on) exc.delete(id); else exc.add(id); } else if (on) inc.add(id); else inc.delete(id);
    }
    upd({ include_ids: [...inc], exclude_ids: [...exc] });
  };

  async function save(): Promise<string | undefined> {
    const id = await run(() => api.saveQuiz({ ...q!, id: isNew ? undefined : quizId }), 'Kvíz uložen.');
    if (id) { setDirty(false); if (isNew) nav(`/ucitel/kvizy/${id}`, { replace: true }); }
    return id;
  }

  return (
    <div>
      <div className="row between wrap">
        <h1>{isNew ? 'Nový kvíz' : q.name || 'Kvíz'}</h1>
        <div className="row gap-s wrap">
          <span className="badge badge-info" aria-live="polite">Dostupných otázek: {preview?.total ?? '…'}</span>
          {!isNew && <button className="btn" onClick={() => downloadJson(`kviz_${safeName(q.name)}.json`, q)}>Exportovat</button>}
          {!isNew && (
            <button className="btn" disabled={busy} onClick={async () => {
              const id = dirty ? await save() : quizId;
              if (!id) return;
              const comp = await run(() => api.testQuiz(id));
              if (comp) nav(`/hra/${comp}`);
            }}>Vyzkoušet</button>
          )}
          <button className="btn btn-primary" disabled={busy || !q.name.trim()} onClick={save}>{busy ? 'Ukládám…' : 'Uložit'}</button>
        </div>
      </div>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { id: 'basic', label: 'Základ a režim' }, { id: 'questions', label: 'Výběr a losování' },
        { id: 'timer', label: 'Časomíra' }, { id: 'theme', label: 'Vzhled' },
      ]} />

      {tab === 'basic' && (
        <div className="card">
          <Field label="Název kvízu"><input value={q.name} onChange={(e) => upd({ name: e.target.value })} maxLength={200} /></Field>
          <Field label="Popis"><textarea rows={2} value={q.description} onChange={(e) => upd({ description: e.target.value })} /></Field>
          <fieldset className="fieldset">
            <legend>Herní režim</legend>
            {(['time_challenge', 'survive'] as GameMode[]).map((m) => (
              <label key={m} className="radio-card">
                <input type="radio" name="mode" checked={q.mode === m} onChange={() => upd({ mode: m, settings: defaultSettings(m) })} />
                <span>
                  <strong>{m === 'time_challenge' ? 'Časová výzva' : 'Přežij čas'}</strong><br />
                  <span className="small muted">{m === 'time_challenge'
                    ? 'Co nejvíce správných odpovědí za čas. Pořadí: správné ↓, chybné ↑. Bez minimálního cíle.'
                    : 'Dosáhnout cíle správných odpovědí dřív, než vyprší čas. Pořadí úspěšných podle skutečného času.'}</span>
                </span>
              </label>
            ))}
            <p className="small muted">Změna režimu nastaví výchozí hodnoty časomíry pro daný režim.</p>
          </fieldset>
        </div>
      )}

      {tab === 'questions' && (
        <div className="grid-side">
          <div className="card">
            <h2>Okruhy a filtry</h2>
            <Field label="Předmět (bez výběru okruhů se použije celý předmět)">
              <select value={q.subject_id ?? ''} onChange={(e) => upd({ subject_id: e.target.value || null })}>
                <option value="">—</option>{t.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <div className="checklist">
              {t.subjects.filter((s) => !q.subject_id || s.id === q.subject_id).map((s) => (
                <div key={s.id}>
                  <strong>{s.name}</strong>
                  {flatTree(t, s.id).map(({ cat, depth }) => {
                    const on = q.category_ids.includes(cat.id);
                    const cnt = preview?.categories.find((c) => c.id === cat.id)?.count;
                    return (
                      <div key={cat.id} className="row gap-s" style={{ paddingLeft: depth * 18 }}>
                        <label className="check grow">
                          <input type="checkbox" checked={on} onChange={(e) => upd({ category_ids: e.target.checked ? [...q.category_ids, cat.id] : q.category_ids.filter((x) => x !== cat.id) })} />
                          {cat.name} <span className="muted small">({on && cnt !== undefined ? `${cnt} ve výběru` : `${t.counts[cat.id]?.total ?? 0} aktivních`})</span>
                        </label>
                        {on && q.draw_mode === 'weighted' && (
                          <span className="row gap-xs"><input type="number" min={0} max={100} className="w-num" value={q.weights[cat.id] ?? 0}
                            onChange={(e) => upd({ weights: { ...q.weights, [cat.id]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } })} aria-label={`Váha ${cat.name}`} /> %</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <p className="small muted">Výběr nadřazeného okruhu zahrnuje i jeho podokruhy.</p>
            <div className="grid-3">
              <Field label="Ročník">
                <select multiple value={q.filters.grades ?? []} onChange={(e) => upd({ filters: { ...q.filters, grades: [...e.target.selectedOptions].map((o) => o.value) } })}>
                  {[...new Set((questions.data ?? []).map((x) => x.grade).filter(Boolean))].map((g) => <option key={g!} value={g!}>{g}</option>)}
                </select>
              </Field>
              <Field label="Obtížnost">
                <select multiple value={(q.filters.difficulties ?? []).map(String)} onChange={(e) => upd({ filters: { ...q.filters, difficulties: [...e.target.selectedOptions].map((o) => Number(o.value)) } })}>
                  {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </Field>
              <Field label="Štítky (libovolný)">
                <select multiple value={q.filters.tag_ids ?? []} onChange={(e) => upd({ filters: { ...q.filters, tag_ids: [...e.target.selectedOptions].map((o) => o.value) } })}>
                  {t.tags.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </Field>
            </div>
            <button className="btn btn-small" onClick={() => upd({ filters: {} })}>Zrušit filtry</button>
          </div>

          <div className="card">
            <h2>Losování</h2>
            {(['random', 'balanced', 'weighted'] as DrawMode[]).map((m) => (
              <label key={m} className="radio-card">
                <input type="radio" name="draw" checked={q.draw_mode === m} onChange={() => upd({ draw_mode: m })} />
                <span><strong>{{ random: 'A – náhodně', balanced: 'B – rovnoměrně mezi okruhy', weighted: 'C – váženě podle procent' }[m]}</strong><br />
                  <span className="small muted">{{
                    random: 'Každá otázka ze sjednocené množiny má stejnou pravděpodobnost.',
                    balanced: 'Průběžně vyrovnává zastoupení vybraných okruhů.',
                    weighted: 'Zastoupení okruhů podle vámi zadaných procent (součet 100 %, 0 = vyloučit).',
                  }[m]}</span></span>
              </label>
            ))}
            {q.draw_mode === 'weighted' && <p className={weightSum === 100 ? 'small ok-text' : 'field-error'}>Součet vah: {weightSum} %</p>}
            <p className="small muted">U krátkých her nelze přesné poměry zaručit.</p>
            <Field label="Pořadí otázek">
              <select value={q.order_mode} onChange={(e) => upd({ order_mode: e.target.value as QuizConfig['order_mode'] })}>
                <option value="individual">Individuální losování pro každého hráče</option>
                <option value="shared">Společná neměnná posloupnost pro všechny</option>
              </select>
            </Field>
            <label className="check"><input type="checkbox" checked={q.shuffle_options} onChange={(e) => upd({ shuffle_options: e.target.checked })} /> Promíchat pořadí odpovědí</label>
            <Field label="Po vyčerpání otázek">
              <select value={q.on_exhaust} onChange={(e) => upd({ on_exhaust: e.target.value as QuizConfig['on_exhaust'] })}>
                <option value="end">Hra skončí</option>
                <option value="cycle">Další promíchaný cyklus (bez opakování uvnitř cyklu)</option>
              </select>
            </Field>
            <Warnings items={preview?.warnings} />
          </div>

          <div className="card span-2">
            <div className="row between wrap">
              <h2>Ruční zahrnutí a vyloučení</h2>
              <span className="small muted">Zahrnuto ručně: {q.include_ids.length} · vyloučeno: {q.exclude_ids.length}</span>
            </div>
            <div className="row gap-s wrap">
              <input type="search" placeholder="Hledat otázku…" value={manualSearch} onChange={(e) => setManualSearch(e.target.value)} aria-label="Hledat otázku" />
              <button className="btn btn-small" onClick={() => setManualAll(true)}>Vybrat vše zobrazené</button>
              <button className="btn btn-small" onClick={() => setManualAll(false)}>Zrušit výběr zobrazených</button>
              <button className="btn btn-small" onClick={() => upd({ include_ids: [], exclude_ids: [] })}>Zrušit ruční úpravy</button>
            </div>
            <div className="manual-list">
              {manualList.slice(0, 300).map((x) => (
                <label key={x.id} className={`check manual-item ${q.include_ids.includes(x.id) ? 'inc' : q.exclude_ids.includes(x.id) ? 'exc' : ''}`}>
                  <input type="checkbox" checked={inPool(x.id)} onChange={(e) => toggleManual(x.id, e.target.checked)} />
                  <span className="mono small">{x.custom_id ?? ''}</span> {x.text}
                  {q.include_ids.includes(x.id) && <span className="badge badge-ok">ručně zahrnuto</span>}
                  {q.exclude_ids.includes(x.id) && <span className="badge badge-warn">vyloučeno</span>}
                </label>
              ))}
              {manualList.length > 300 && <p className="small muted">Zobrazeno prvních 300 – upřesněte hledání.</p>}
            </div>
          </div>
        </div>
      )}

      {tab === 'timer' && (
        <div className="card grid-2">
          <NumberField label="Počáteční čas" value={q.settings.initial_time_s} min={1} onChange={(v) => setS({ initial_time_s: v ?? 1 })} />
          {q.mode === 'survive' && <NumberField label="Cíl – počet správných odpovědí" suffix="" value={q.settings.target_correct} min={1} onChange={(v) => setS({ target_correct: v ?? 1 })} />}
          <NumberField label="Bonus za správnou odpověď" value={q.settings.bonus_s} onChange={(v) => setS({ bonus_s: v ?? 0 })} hint="0 vypíná" />
          <NumberField label="Penalizace za chybnou odpověď" value={q.settings.penalty_s} onChange={(v) => setS({ penalty_s: v ?? 0 })} hint="0 vypíná" />
          <NumberField label="Strop zbývajícího času" nullable value={q.settings.cap_s} min={q.settings.initial_time_s} onChange={(v) => setS({ cap_s: v })} hint="Nejméně počáteční čas" />
          <NumberField label="Limit skutečné délky hry" nullable value={q.settings.real_limit_s} min={1} onChange={(v) => setS({ real_limit_s: v })} hint="Ukončí hru bez ohledu na bonusy" />
          <NumberField label="Maximum otázek v jednom kole" nullable suffix="otázek" min={1} max={10000} value={q.settings.max_questions ?? null} onChange={(v) => setS({ max_questions: v })} hint="Po dosažení tohoto počtu hra skončí i se zbývajícím časem. Platí také při opakování otázek." />
          <NumberField label="Minimální čas před odpovědí" value={q.settings.min_read_s ?? 0} min={0} max={3600} onChange={(v) => setS({ min_read_s: v ?? 0 })} hint="Např. 3 s. Otázka i odpovědi jsou viditelné, ale tlačítka se odemknou až po uplynutí této doby. 0 = vypnuto." />
          <NumberField label="Limit na jednu otázku" nullable value={q.settings.question_limit_s} min={1} onChange={(v) => setS({ question_limit_s: v })} hint="Vypršení = chyba a penalizace" />
          <NumberField label="Délka zpětné vazby" suffix="ms" value={q.settings.feedback_ms} max={10000} onChange={(v) => setS({ feedback_ms: v ?? 0 })} hint="Čas běží i během zpětné vazby" />
          {q.mode === 'time_challenge' && <div className="field">
            <label><input type="checkbox" checked={q.settings.reward_correct != null} onChange={e => setS({ reward_correct: e.target.checked ? 8 : null })} /> Odměna za dosažený výsledek</label>
            {q.settings.reward_correct != null && <>
              <NumberField label="Minimum správných odpovědí pro odměnu" suffix="" min={1} max={10000} value={q.settings.reward_correct} onChange={v => setS({ reward_correct: v ?? 1 })} />
              <label>Text při získání odměny<input maxLength={300} value={q.settings.reward_success_text ?? 'Gratulujeme! Získáváš drobnou odměnu.'} onChange={e => setS({ reward_success_text: e.target.value })} /></label>
              <label>Text při nezískání odměny<input maxLength={300} value={q.settings.reward_failure_text ?? 'Nevadí, zkus to ještě jednou!'} onChange={e => setS({ reward_failure_text: e.target.value })} /></label>
            </>}
          </div>}
          <button className="btn btn-small" onClick={() => upd({ settings: defaultSettings(q.mode) })}>Obnovit výchozí hodnoty</button>
        </div>
      )}

      {tab === 'theme' && (
        <div className="card">
          <ThemeEditor value={q.theme} onChange={(th) => upd({ theme: th })} mode={q.mode} settings={q.settings} onExhaust={q.on_exhaust} />
        </div>
      )}
    </div>
  );
}
