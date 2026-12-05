import { useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import type { ImportRow } from '../../types';
import { ErrorBox, Field, Spinner, Tabs, useAction, useConfirm, useToast } from '../../components/ui';
import { flatTree, useTaxonomy, categoryPath } from '../categories/useTaxonomy';
import { loadQuestions } from '../questions/loadQuestions';
import {
  IMPORT_COLUMNS, autoMap, buildRows, readImportFile, similarToExisting, validateRows, type Issue, type Mapping, type Table,
} from '../../utils/importParse';
import { downloadCsv, downloadJson, downloadXlsx, fileStamp } from '../../utils/exportFile';
import { EXPORT_HEADER, questionRows } from './questionsExport';
import { mediaUrl } from '../../utils/config';

type Tab = 'import' | 'export' | 'backup';

export function ImportExportPage() {
  const [tab, setTab] = useState<Tab>('import');
  return (
    <div>
      <h1>Import, export a zálohy</h1>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'import', label: 'Import otázek' }, { id: 'export', label: 'Export otázek' }, { id: 'backup', label: 'Záloha JSON' }]} />
      {tab === 'import' && <ImportPanel />}
      {tab === 'export' && <ExportPanel />}
      {tab === 'backup' && <BackupPanel />}
    </div>
  );
}

function ImportPanel() {
  const tax = useTaxonomy();
  const existing = useAsync(loadQuestions, []);
  const toast = useToast();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [file, setFile] = useState<string>('');
  const [table, setTable] = useState<Table | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [mode, setMode] = useState<'add' | 'upsert' | 'replace'>('upsert');
  const [createCats, setCreateCats] = useState(false);
  const [scope, setScope] = useState('');
  const [serverErrors, setServerErrors] = useState<Issue[]>([]);
  const [result, setResult] = useState<string | null>(null);
  const [readErr, setReadErr] = useState<string | null>(null);

  const rows: ImportRow[] = useMemo(() => (table ? buildRows(table, mapping) : []), [table, mapping]);
  const check = useMemo(() => validateRows(rows, mapping), [rows, mapping]);
  const similar = useMemo(() => (existing.data ? similarToExisting(rows, existing.data) : []), [rows, existing.data]);
  const existingIds = useMemo(() => new Set((existing.data ?? []).map((q) => q.custom_id).filter(Boolean)), [existing.data]);
  const updates = rows.filter((r) => r.id && existingIds.has(r.id)).length;
  const addConflicts = mode === 'add' ? rows.filter((r) => r.id && existingIds.has(r.id)).map((r) => ({ row: r.row, message: `ID „${r.id}“ už existuje – v režimu „Přidat“ nelze přepsat.` })) : [];

  const missingCats = useMemo(() => {
    if (!tax.data) return [];
    const known = new Set(tax.data.categories.map((c) => {
      const subj = tax.data!.subjects.find((s) => s.id === c.subject_id)?.name ?? '';
      return `${subj.toLowerCase()}|${categoryPath(tax.data!, c.id).toLowerCase()}`;
    }));
    const knownPaths = new Set(tax.data.categories.map((c) => categoryPath(tax.data!, c.id).toLowerCase()));
    const out = new Set<string>();
    for (const r of rows) for (const p of r.okruhy) {
      const ok = r.predmet ? known.has(`${r.predmet.toLowerCase()}|${p.toLowerCase()}`) : knownPaths.has(p.toLowerCase());
      if (!ok) out.add(`${r.predmet || '(podle okruhu / Obecné)'} / ${p}`);
    }
    return [...out];
  }, [rows, tax.data]);

  const errors = [...check.errors, ...addConflicts, ...(missingCats.length && !createCats ? [{ row: 0, message: 'Soubor obsahuje okruhy, které neexistují. Povolte jejich vytvoření.' }] : [])];
  const errorRows = new Set(errors.map((e) => e.row));

  async function doImport() {
    setServerErrors([]); setResult(null);
    if (mode === 'replace') {
      const ok = await confirm({ title: 'Nahradit otázky', danger: true, requireText: 'NAHRADIT', confirmLabel: 'Nahradit',
        message: 'Všechny otázky ve vybrané části databáze budou smazány a nahrazeny obsahem souboru. Již publikované soutěže zůstanou beze změny.' });
      if (!ok) return;
    }
    const [kind, id] = scope.split(':');
    const r = await run(() => api.importQuestions(rows, mode, {
      create_categories: createCats, confirm_replace: mode === 'replace',
      replace_scope: mode === 'replace' ? (kind === 's' ? { subject_id: id } : { category_id: id }) : undefined,
    }));
    if (!r) return;
    if (!r.ok) { setServerErrors(r.errors ?? []); toast('Import nebyl proveden – opravte chyby. Žádná data nebyla změněna.', 'error'); return; }
    setResult(`Hotovo: přidáno ${r.inserted}, aktualizováno ${r.updated}${r.deleted ? `, smazáno ${r.deleted}` : ''}, nových okruhů ${r.created_categories ?? 0}.`);
    setTable(null); setFile('');
    void existing.reload(); void tax.reload();
  }

  if (!tax.data) return tax.error ? <ErrorBox error={tax.error} /> : <Spinner />;

  return (
    <div className="card">
      <p>Podporované formáty: <strong>XLSX</strong> a <strong>CSV v UTF-8</strong> (oddělovač čárka nebo středník). Stáhněte si šablonu:
        {' '}<a href="./templates/na-lovu-sablona-prazdna.xlsx" download>prázdná XLSX</a> ·
        {' '}<a href="./templates/na-lovu-sablona-vyplnena.xlsx" download>vyplněná XLSX</a> ·
        {' '}<a href="./templates/na-lovu-sablona-prazdna.csv" download>prázdná CSV</a> ·
        {' '}<a href="./templates/na-lovu-sablona-vyplnena.csv" download>vyplněná CSV</a></p>
      <details className="small">
        <summary>Pravidla zápisu</summary>
        <ul>
          <li>Povinné: <code>okruhy</code>, <code>otazka</code>, <code>odpoved_a</code>–<code>odpoved_d</code>, <code>spravna_odpoved</code> (A/B/C/D). Ostatní sloupce jsou volitelné.</li>
          <li>Více okruhů nebo štítků oddělte svislou čarou <code>|</code>. Hierarchii okruhů zapište <code>Rodič &gt; Dítě</code>.</li>
          <li>Svislou čáru uvnitř textu zapište jako <code>\|</code>, zpětné lomítko jako <code>\\</code>.</li>
          <li>ID je text – „001“ zůstane „001“. Podle ID se otázky aktualizují.</li>
          <li>Hodnota začínající <code>= + - @</code> nebo apostrofem se při exportu chrání apostrofem na začátku; při importu se jeden úvodní apostrof odstraní.</li>
        </ul>
      </details>

      <label className="btn btn-primary">Vybrat soubor…
        <input type="file" hidden accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={async (e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (!f) return;
          setReadErr(null); setResult(null); setServerErrors([]);
          try { const t = await readImportFile(f); setTable(t); setMapping(autoMap(t.headers)); setFile(f.name); }
          catch (err) { setReadErr((err as Error).message); setTable(null); }
        }} />
      </label>
      {file && <span className="muted"> {file} – {rows.length} řádků</span>}
      <ErrorBox error={readErr} />
      {result && <div className="alert alert-ok">{result}</div>}

      {table && (
        <>
          <h3>Mapování sloupců</h3>
          <div className="grid-4">
            {IMPORT_COLUMNS.map((c) => (
              <Field key={c.key} label={`${c.label}${c.required ? ' *' : ''}`} hint={c.help}>
                <select value={mapping[c.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [c.key]: e.target.value === '' ? undefined : Number(e.target.value) })}>
                  <option value="">— nepoužít —</option>
                  {table.headers.map((h, i) => <option key={i} value={i}>{h || `sloupec ${i + 1}`}</option>)}
                </select>
              </Field>
            ))}
          </div>

          <h3>Způsob importu</h3>
          <div className="row gap wrap">
            <label className="radio-card"><input type="radio" checked={mode === 'add'} onChange={() => setMode('add')} /><span><strong>Přidat</strong><br /><span className="small muted">Jen nové otázky; existující ID je chyba.</span></span></label>
            <label className="radio-card"><input type="radio" checked={mode === 'upsert'} onChange={() => setMode('upsert')} /><span><strong>Přidat a aktualizovat podle ID</strong><br /><span className="small muted">Otázky se stejným ID se přepíší ({updates}), ostatní přidají.</span></span></label>
            <label className="radio-card"><input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} /><span><strong>Nahradit vybranou část</strong><br /><span className="small muted">Smaže otázky vybraného předmětu/okruhu a vloží soubor.</span></span></label>
          </div>
          {mode === 'replace' && (
            <Field label="Nahradit otázky v">
              <select value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="">— vyberte —</option>
                {tax.data.subjects.map((s) => (
                  <optgroup key={s.id} label={s.name}>
                    <option value={`s:${s.id}`}>celý předmět {s.name}</option>
                    {flatTree(tax.data!, s.id).map(({ cat, depth }) => <option key={cat.id} value={`c:${cat.id}`}>{'— '.repeat(depth + 1)}{cat.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </Field>
          )}
          {missingCats.length > 0 && (
            <div className="alert alert-warn">
              <p>Soubor obsahuje {missingCats.length} okruhů, které zatím neexistují:</p>
              <ul className="small">{missingCats.slice(0, 20).map((m) => <li key={m}>{m}</li>)}{missingCats.length > 20 && <li>…</li>}</ul>
              <label className="check"><input type="checkbox" checked={createCats} onChange={(e) => setCreateCats(e.target.checked)} /> Vytvořit nové okruhy (a případně předměty)</label>
            </div>
          )}

          {(errors.length > 0 || serverErrors.length > 0) && (
            <div className="alert alert-error">
              <strong>Chyby ({errors.length + serverErrors.length}) – import nelze provést:</strong>
              <ul className="small">{[...errors, ...serverErrors].slice(0, 50).map((e, i) => <li key={i}>{e.row > 0 ? `Řádek ${e.row}: ` : ''}{e.message}</li>)}</ul>
            </div>
          )}
          {(check.warnings.length > 0 || similar.length > 0) && (
            <div className="alert alert-warn">
              <strong>Upozornění (import je možný):</strong>
              <ul className="small">{[...check.warnings, ...similar].slice(0, 30).map((e, i) => <li key={i}>Řádek {e.row}: {e.message}</li>)}</ul>
            </div>
          )}

          <h3>Náhled</h3>
          <div className="table-wrap preview-table">
            <table className="tbl small">
              <thead><tr><th>Řádek</th><th>ID</th><th>Okruhy</th><th>Otázka</th><th>A</th><th>B</th><th>C</th><th>D</th><th>Správně</th><th>Stav</th></tr></thead>
              <tbody>{rows.slice(0, 100).map((r) => (
                <tr key={r.row} className={errorRows.has(r.row) ? 'row-error' : ''}>
                  <td>{r.row}</td><td className="mono">{r.id}</td><td>{r.okruhy.join(' | ')}</td><td>{r.otazka}</td>
                  <td>{r.odpoved_a}</td><td>{r.odpoved_b}</td><td>{r.odpoved_c}</td><td>{r.odpoved_d}</td><td>{r.spravna_odpoved}</td>
                  <td>{r.id && existingIds.has(r.id) ? 'aktualizace' : 'nová'}</td>
                </tr>
              ))}</tbody>
            </table>
            {rows.length > 100 && <p className="small muted">Zobrazeno prvních 100 z {rows.length} řádků.</p>}
          </div>
          <button className="btn btn-primary btn-big" disabled={busy || errors.length > 0 || !rows.length || (mode === 'replace' && !scope)} onClick={doImport}>
            {busy ? 'Importuji…' : `Importovat ${rows.length} otázek`}
          </button>
          <p className="small muted">Import proběhne jako jedna transakce – při jakékoli chybě se nezmění žádná existující data.</p>
        </>
      )}
    </div>
  );
}

function ExportPanel() {
  const tax = useTaxonomy();
  const qs = useAsync(loadQuestions, []);
  const { run } = useAction();
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<'active' | 'archived' | 'all'>('all');
  const [delim, setDelim] = useState<';' | ','>(';');
  if (!tax.data || !qs.data) return <Spinner />;
  const t = tax.data;
  const filtered = qs.data.filter((q) => (status === 'all' || q.status === status) && (!subject || q.subject_id === subject)
    && (!category || q.question_categories.some((c) => c.category_id === category)));
  return (
    <div className="card">
      <div className="grid-4">
        <Field label="Předmět"><select value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">Vše</option>{t.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Okruh"><select value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Vše</option>{t.categories.map((c) => <option key={c.id} value={c.id}>{categoryPath(t, c.id, true)}</option>)}</select></Field>
        <Field label="Stav"><select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}><option value="all">Aktivní i archivované</option><option value="active">Aktivní</option><option value="archived">Archivované</option></select></Field>
        <Field label="Oddělovač CSV"><select value={delim} onChange={(e) => setDelim(e.target.value as ';' | ',')}><option value=";">středník (český Excel)</option><option value=",">čárka</option></select></Field>
      </div>
      <p>Bude exportováno <strong>{filtered.length}</strong> otázek.</p>
      <div className="row gap-s">
        <button className="btn btn-primary" onClick={() => run(() => downloadXlsx(`otazky_${fileStamp()}.xlsx`, [{ name: 'Otázky', header: EXPORT_HEADER, rows: questionRows(filtered, t) }]))}>Stáhnout XLSX</button>
        <button className="btn" onClick={() => downloadCsv(`otazky_${fileStamp()}.csv`, EXPORT_HEADER, questionRows(filtered, t), delim)}>Stáhnout CSV</button>
      </div>
      <p className="small muted">Exportovaný soubor lze bez úprav znovu importovat (režim „Přidat a aktualizovat podle ID“).</p>
    </div>
  );
}

function BackupPanel() {
  const { busy, run } = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  return (
    <div className="card">
      <h3>Záloha</h3>
      <p>JSON záloha obsahuje předměty, okruhy, štítky, otázky, kvízy, šablony vzhledu a seznam soutěží (bez výsledků žáků) a manifest obrázků.</p>
      <button className="btn btn-primary" disabled={busy} onClick={() => run(async () => {
        const b = await api.backupExport();
        const imgs = (b.images as string[] | undefined) ?? [];
        downloadJson(`na-lovu-zaloha_${fileStamp()}.json`, { ...b, images_manifest: imgs.map((p) => ({ path: p, url: mediaUrl(p) })) });
      }, 'Záloha stažena.')}>Stáhnout zálohu</button>
      <p className="small muted">Obrázky zůstávají v Supabase Storage; manifest obsahuje jejich adresy. Při přesunu do jiného projektu je stáhněte a nahrajte znovu (viz README).</p>
      <h3>Obnova</h3>
      <p>Obnova data <strong>přidá</strong> do vašeho účtu. Předměty, okruhy a štítky se spárují podle názvu, otázky podle vlastního ID (existující se přeskočí). Nic se nesmaže.</p>
      <label className="btn">Obnovit ze zálohy…
        <input type="file" accept=".json,application/json" hidden onChange={async (e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (!f) return;
          let data: unknown;
          try { data = JSON.parse(await f.text()); } catch { toast('Soubor není platný JSON.', 'error'); return; }
          if (!(await confirm({ title: 'Obnovit zálohu', message: `Obnovit data ze souboru ${f.name}?`, confirmLabel: 'Obnovit' }))) return;
          const r = await run(() => api.backupRestore(data));
          if (r) toast(`Obnoveno: ${r.questions} otázek (přeskočeno ${r.skipped_existing}), ${r.quizzes} kvízů, ${r.themes} šablon.`);
        }} />
      </label>
    </div>
  );
}
