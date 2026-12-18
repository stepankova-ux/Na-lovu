import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { api, errorMessage } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useAsync, useInterval } from '../../hooks/useAsync';
import type { Competition } from '../../types';
import { Badge, ErrorBox, Field, Modal, Spinner, useAction, useConfirm, useToast, Warnings } from '../../components/ui';
import { QrCode, downloadQr } from '../../components/QrCode';
import { MODE_LABEL, STATUS_LABEL, formatDuration, rulesText } from '../../utils/format';
import { joinUrl, pinUrl } from '../../utils/config';
import { downloadCsv, safeName } from '../../utils/exportFile';
import { STATUS_KIND, effectiveStatus } from './CompetitionsPage';

const toLocal = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

interface PlayerRow {
  id: string; nickname: string; ready: boolean; removed: boolean; extra_attempts: number; joined_at: string; last_seen_at: string | null;
  access_code_id: string | null;
  attempts: { id: string; status: string; correct: number; wrong: number; real_time_ms: number | null; success: boolean | null; eligible: boolean }[];
}

// Vytvoření konceptu musí proběhnout jen jednou pro danou navigaci, i když se komponenta
// namontuje opakovaně (např. při obnovení relace) – jinak by vznikly duplicitní koncepty.
const creating = new Map<string, Promise<string | null>>();

/** Vytvoření konceptu soutěže (z odkazu „Vytvořit soutěž“ u kvízu). */
export function NewCompetition() {
  const [sp] = useSearchParams();
  const loc = useLocation();
  const nav = useNavigate();
  const { session } = useAuth();
  const toast = useToast();
  useEffect(() => {
    let alive = true;
    const key = loc.key;
    if (!creating.has(key)) {
      creating.set(key, (async () => {
        const quizId = sp.get('kviz');
        let name = 'Nová soutěž';
        if (quizId) {
          const { data } = await supabase.from('quizzes').select('name').eq('id', quizId).maybeSingle();
          if (data) name = data.name;
        }
        const { data, error } = await supabase.from('competitions')
          .insert({ owner_id: session!.user.id, quiz_id: quizId, name }).select('id').single();
        if (error) { toast(errorMessage(error), 'error'); return null; }
        return data.id as string;
      })());
    }
    void creating.get(key)!.then((id) => {
      if (!alive) return;
      nav(id ? `/ucitel/souteze/${id}` : '/ucitel/souteze', { replace: true });
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <Spinner label="Vytvářím koncept soutěže…" />;
}

export function CompetitionDetail() {
  const { competitionId = '' } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const comp = useAsync(async () => {
    const { data, error } = await supabase.from('competitions').select('*').eq('id', competitionId).single();
    if (error) throw error;
    return data as Competition;
  }, [competitionId]);
  const quizzes = useAsync(async () => {
    const { data } = await supabase.from('quizzes').select('id, name, mode').eq('status', 'active').order('name');
    return (data ?? []) as { id: string; name: string; mode: string }[];
  }, []);
  const players = useAsync(async () => {
    const { data, error } = await supabase.from('competition_players')
      .select('id, nickname, ready, removed, extra_attempts, joined_at, last_seen_at, access_code_id, attempts(id, status, correct, wrong, real_time_ms, success, eligible)')
      .eq('competition_id', competitionId).order('joined_at');
    if (error) throw error;
    return data as PlayerRow[];
  }, [competitionId]);
  const codes = useAsync(async () => {
    const { data } = await supabase.from('competition_access_codes').select('id, label, created_at').eq('competition_id', competitionId).order('label');
    return (data ?? []) as { id: string; label: string }[];
  }, [competitionId]);

  const [form, setForm] = useState<Partial<Competition>>({});
  const [pinFull, setPinFull] = useState(false);
  const [newCodes, setNewCodes] = useState<{ label: string; code: string }[] | null>(null);
  const [codeLabels, setCodeLabels] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  useEffect(() => { if (comp.data) setForm(comp.data); }, [comp.data]);

  const c = comp.data;
  const st = c ? effectiveStatus(c) : 'draft';
  const live = c?.start_mode === 'live' && c.status === 'published';
  useInterval(() => { void players.reload(); }, c?.status === 'published' ? (live && c.live_state !== 'started' ? 3000 : 10000) : null);

  // Realtime: nové a připravené hráče v čekárně vidí učitel okamžitě
  useEffect(() => {
    if (!live) return;
    const ch = supabase.channel(`teacher-lobby:${competitionId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'competition_players', filter: `competition_id=eq.${competitionId}` }, () => { void players.reload(); })
      .subscribe();
    return () => { void supabase.removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, competitionId]);

  const link = c?.join_token ? joinUrl(c.join_token) : '';
  const activeCount = useMemo(() => (players.data ?? []).reduce((n, p) => n + p.attempts.filter((a) => a.status === 'active').length, 0), [players.data]);

  if (comp.loading && !c) return <Spinner />;
  if (!c) return <ErrorBox error={comp.error} onRetry={comp.reload} />;
  const draft = c.status === 'draft';
  const f = form;
  const upd = (p: Partial<Competition>) => setForm({ ...form, ...p });

  async function saveSettings() {
    const patch: Record<string, unknown> = {
      name: f.name, custom_id: f.custom_id || null, class_label: f.class_label ?? '', attempts_limit: f.attempts_limit ?? null,
      visibility: f.visibility, show_review: f.show_review, closes_at: f.closes_at ?? null,
    };
    if (draft) Object.assign(patch, { quiz_id: f.quiz_id, start_mode: f.start_mode, require_access_code: f.require_access_code, opens_at: f.opens_at ?? null });
    const { error } = await supabase.from('competitions').update(patch).eq('id', c!.id);
    if (error) { toast(errorMessage(error), 'error'); return false; }
    toast('Uloženo.'); void comp.reload(); return true;
  }

  async function broadcastStart() {
    const ch = supabase.channel(`lobby:${c!.id}`);
    await new Promise<void>((resolve) => ch.subscribe((s) => { if (s === 'SUBSCRIBED') resolve(); }));
    await ch.send({ type: 'broadcast', event: 'start', payload: {} });
    void supabase.removeChannel(ch);
  }

  return (
    <div>
      <div className="row between wrap">
        <div>
          <h1>{c.name}</h1>
          <p className="muted">{c.class_label}{c.snapshot && <> · {MODE_LABEL[c.snapshot.mode]} · {c.snapshot.question_count} otázek · kvíz „{c.snapshot.quiz_name}“</>}</p>
        </div>
        <Badge kind={STATUS_KIND[st]}>{STATUS_LABEL[st]}</Badge>
      </div>

      <div className="row gap-s wrap">
        {c.status !== 'draft' && <Link className="btn" to={`/ucitel/souteze/${c.id}/statistiky`}>Výsledky a statistiky</Link>}
        {c.status !== 'draft' && <Link className="btn" to={`/ucitel/souteze/${c.id}/projekce`}>SCORE – režim promítání</Link>}
        <button className="btn" onClick={async () => { const id = await run(() => api.duplicateCompetition(c.id), 'Soutěž zkopírována.'); if (id) nav(`/ucitel/souteze/${id}`); }}>Duplikovat</button>
        {c.status === 'published' && (
          <button className="btn btn-danger" disabled={busy} onClick={async () => {
            await players.reload();
            const ok = await confirm({
              title: 'Ukončit soutěž', danger: true, confirmLabel: 'Ukončit',
              message: activeCount > 0
                ? <p>Právě probíhá <strong>{activeCount}</strong> rozehraných pokusů. Budou ukončeny jako <strong>přerušené</strong> a nezapočítají se do žebříčku. Soutěž poté nepřijme nové pokusy.</p>
                : <p>Soutěž nepřijme žádné další pokusy ani hráče.</p>,
            });
            if (ok) { const r = await run(() => api.endCompetition(c.id)); if (r) { toast(`Soutěž ukončena. Přerušeno pokusů: ${r.interrupted}.`); void comp.reload(); void players.reload(); } }
          }}>Ukončit soutěž</button>
        )}
        {c.status === 'ended' && c.visibility === 'after_close' && (
          <button className="btn btn-primary" onClick={async () => { await run(() => api.publishResults(c.id, !c.results_published), c.results_published ? 'Výsledky skryty.' : 'Výsledky zveřejněny.'); void comp.reload(); }}>
            {c.results_published ? 'Skrýt výsledky' : 'Zveřejnit výsledky'}
          </button>
        )}
        {(c.status === 'ended' || c.status === 'draft') && (
          <button className="btn" onClick={async () => { await run(() => api.archiveCompetition(c.id, true), 'Archivováno.'); void comp.reload(); }}>Archivovat</button>
        )}
        {c.status === 'archived' && <button className="btn" onClick={async () => { await run(() => api.archiveCompetition(c.id, false), 'Obnoveno.'); void comp.reload(); }}>Obnovit z archivu</button>}
        <button className="btn btn-danger-ghost" onClick={async () => {
          if (!(await confirm({ title: 'Smazat soutěž', danger: true, requireText: 'SMAZAT', confirmLabel: 'Smazat', message: 'Smaže soutěž včetně všech hráčů, pokusů a výsledků. Akci nelze vrátit.' }))) return;
          const { error } = await supabase.from('competitions').delete().eq('id', c.id);
          if (error) toast(errorMessage(error), 'error'); else { toast('Soutěž smazána.'); nav('/ucitel/souteze'); }
        }}>Smazat</button>
      </div>

      {c.status === 'published' && link && (
        <section className="card share">
          <div className="share-qr"><QrCode value={link} size={200} /></div>
          <div className="share-info">
            <h2>Připojení žáků</h2>
            <p>PIN: <span className="pin-small">{c.pin}</span> na adrese <span className="mono">{pinUrl()}</span></p>
            <div className="row gap-s"><input readOnly value={link} className="mono" onFocus={(e) => e.target.select()} aria-label="Odkaz" />
              <button className="btn" onClick={async () => { await navigator.clipboard.writeText(link); toast('Odkaz zkopírován.'); }}>Kopírovat</button></div>
            <div className="row gap-s wrap">
              <button className="btn" onClick={() => setPinFull(true)}>PIN na celou obrazovku</button>
              <button className="btn" onClick={() => downloadQr(link, `qr_${safeName(c.name)}.png`)}>Stáhnout QR</button>
              <button className="btn" onClick={() => window.print()}>Tisk</button>
            </div>
            {c.require_access_code && <p className="small">Žáci navíc zadají svůj individuální kód.</p>}
          </div>
        </section>
      )}

      {live && c.live_state !== 'started' && (
        <section className="card lobby-teacher">
          <div className="row between wrap">
            <h2>Živá čekárna</h2>
            <span>Připojeno: <strong>{players.data?.filter((p) => !p.removed).length ?? 0}</strong> · připraveno: <strong>{players.data?.filter((p) => p.ready && !p.removed).length ?? 0}</strong></span>
          </div>
          <div className="lobby-players">
            {players.data?.filter((p) => !p.removed).map((p) => (
              <span key={p.id} className={`chip ${p.ready ? 'chip-ok' : ''}`}>{p.ready ? '✓ ' : ''}{p.nickname}
                <button className="chip-x" aria-label={`Odebrat ${p.nickname}`} onClick={async () => { await run(() => api.removePlayer(p.id, true)); void players.reload(); }}>✕</button>
              </span>
            ))}
            {!players.data?.length && <span className="muted">Zatím nikdo…</span>}
          </div>
          <button className="btn btn-primary btn-big" disabled={busy || st === 'published'} onClick={async () => {
            if (!(await confirm({ title: 'Spustit hru', message: 'Po spuštění se nepřipojí žádní noví hráči. Všem připojeným se spustí synchronizovaný odpočet.', confirmLabel: 'Spustit' }))) return;
            const r = await run(() => api.startLive(c.id, 5));
            if (r) { void broadcastStart(); toast(`Hra spuštěna pro ${r.players} hráčů.`); void comp.reload(); }
          }}>Spustit hru pro všechny</button>
          {st === 'published' && <p className="small muted">Soutěž se otevře až v nastaveném čase zahájení.</p>}
        </section>
      )}

      <section className="card">
        <h2>Nastavení soutěže</h2>
        {!draft && <p className="small muted">Po publikaci lze měnit jen název, třídu, ID, počet pokusů, viditelnost výsledků, přehled odpovědí a termín ukončení. Pravidla a otázky jsou uloženy ve snapshotu.</p>}
        <div className="grid-2">
          <Field label="Název"><input value={f.name ?? ''} onChange={(e) => upd({ name: e.target.value })} maxLength={200} /></Field>
          <Field label="Označení třídy"><input value={f.class_label ?? ''} onChange={(e) => upd({ class_label: e.target.value })} maxLength={100} placeholder="např. 4.A" /></Field>
          <Field label="Vlastní ID soutěže (volitelné)"><input value={f.custom_id ?? ''} onChange={(e) => upd({ custom_id: e.target.value })} maxLength={64} /></Field>
          <Field label="Kvíz">
            <select disabled={!draft} value={f.quiz_id ?? ''} onChange={(e) => upd({ quiz_id: e.target.value || null })}>
              <option value="">— vyberte kvíz —</option>
              {quizzes.data?.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
            </select>
          </Field>
          {draft && f.quiz_id && <p><Link className="btn btn-small" to={`/ucitel/kvizy/${f.quiz_id}`}>Upravit nastavení a otázky kvízu</Link></p>}
          <Field label="Start">
            <select disabled={!draft} value={f.start_mode ?? 'self'} onChange={(e) => upd({ start_mode: e.target.value as Competition['start_mode'] })}>
              <option value="self">Samostatný – každý začne, kdy chce</option>
              <option value="live">Živá čekárna – spustím společně</option>
            </select>
          </Field>
          <Field label="Počet pokusů">
            <div className="row gap-s">
              <select value={f.attempts_limit === null || f.attempts_limit === undefined ? 'inf' : f.attempts_limit === 1 ? '1' : 'n'}
                onChange={(e) => upd({ attempts_limit: e.target.value === 'inf' ? null : e.target.value === '1' ? 1 : Math.max(2, f.attempts_limit ?? 3) })}>
                <option value="1">Jeden pokus</option><option value="n">N pokusů</option><option value="inf">Neomezeně</option>
              </select>
              {f.attempts_limit !== null && f.attempts_limit !== undefined && f.attempts_limit > 1 && (
                <input type="number" min={2} max={100} className="w-num" value={f.attempts_limit} onChange={(e) => upd({ attempts_limit: Math.max(2, Number(e.target.value) || 2) })} aria-label="Počet pokusů" />
              )}
            </div>
          </Field>
          <Field label="Viditelnost výsledků pro žáky">
            <select value={f.visibility ?? 'after_close'} onChange={(e) => upd({ visibility: e.target.value as Competition['visibility'] })}>
              <option value="immediate">Ihned po dokončení pokusu</option>
              <option value="after_close">Až po ukončení a zveřejnění</option>
              <option value="teacher_only">Pouze učitel</option>
            </select>
          </Field>
          <Field label="Zahájení (volitelné)"><input type="datetime-local" disabled={!draft} value={toLocal(f.opens_at ?? null)} onChange={(e) => upd({ opens_at: fromLocal(e.target.value) })} /></Field>
          <Field label="Automatické ukončení (volitelné)"><input type="datetime-local" value={toLocal(f.closes_at ?? null)} onChange={(e) => upd({ closes_at: fromLocal(e.target.value) })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={Boolean(f.show_review)} onChange={(e) => upd({ show_review: e.target.checked })} /> Po hře zobrazit žákům přehled otázek a správných odpovědí</label>
        <label className="check"><input type="checkbox" disabled={!draft} checked={Boolean(f.require_access_code)} onChange={(e) => upd({ require_access_code: e.target.checked })} /> Vyžadovat individuální přístupové kódy (limit pokusů platí napříč zařízeními)</label>
        {!f.require_access_code && f.attempts_limit && <p className="small muted">Bez individuálních kódů nelze zabránit obejití limitu pokusů novým prohlížečem nebo zařízením.</p>}
        <div className="row gap-s">
          <button className="btn" onClick={saveSettings}>Uložit nastavení</button>
          {draft && (
            <button className="btn btn-primary" disabled={busy || !f.quiz_id} onClick={async () => {
              if (!(await saveSettings())) return;
              if (!(await confirm({ title: 'Publikovat soutěž', message: 'Uloží se neměnná kopie pravidel, otázek, odpovědí a vzhledu. Pozdější úpravy kvízu ani otázek tuto soutěž neovlivní.', confirmLabel: 'Publikovat' }))) return;
              const r = await run(() => api.publishCompetition(c.id));
              if (r) { setWarnings(r.warnings ?? []); toast(`Publikováno, PIN ${r.pin}.`); void comp.reload(); }
            }}>Publikovat</button>
          )}
        </div>
        <Warnings items={warnings} />
        {c.snapshot && (
          <details className="small">
            <summary>Pravidla ve snapshotu</summary>
            <ul>{rulesText(c.snapshot.mode, c.snapshot.settings, c.snapshot.on_exhaust).map((x, i) => <li key={i}>{x}</li>)}</ul>
          </details>
        )}
      </section>

      {c.require_access_code && (
        <section className="card">
          <h2>Individuální přístupové kódy</h2>
          <p className="small muted">Kódy se ukládají jen jako hash – čitelné jsou pouze jednou, hned po vytvoření. Žák s kódem může pokračovat i z jiného zařízení.</p>
          <p>Vytvořeno kódů: {codes.data?.length ?? 0}{!!codes.data?.length && <> ({codes.data.map((x) => x.label).join(', ')})</>}</p>
          <Field label="Jména/přezdívky žáků (každé na nový řádek)">
            <textarea rows={4} value={codeLabels} onChange={(e) => setCodeLabels(e.target.value)} />
          </Field>
          <button className="btn" disabled={busy || !codeLabels.trim()} onClick={async () => {
            const r = await run(() => api.createAccessCodes(c.id, codeLabels.split('\n').map((s) => s.trim()).filter(Boolean)));
            if (r) { setNewCodes(r); setCodeLabels(''); void codes.reload(); }
          }}>Vytvořit kódy</button>
        </section>
      )}

      <section className="card">
        <div className="row between"><h2>Hráči ({players.data?.length ?? 0})</h2><button className="btn btn-small" onClick={players.reload}>Obnovit</button></div>
        {players.data && players.data.length > 0 ? (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Přezdívka</th><th className="num">Pokusy</th><th className="num">Nejlepší</th><th className="num">Pokusy navíc</th><th></th></tr></thead>
              <tbody>
                {players.data.map((p) => {
                  const done = p.attempts.filter((a) => a.eligible);
                  const best = c.snapshot?.mode === 'survive'
                    ? done.sort((a, b) => (a.real_time_ms ?? 0) - (b.real_time_ms ?? 0))[0]
                    : done.sort((a, b) => b.correct - a.correct || a.wrong - b.wrong)[0];
                  return (
                    <tr key={p.id} className={p.removed ? 'archived' : ''}>
                      <td>{p.nickname}{p.access_code_id && <span className="muted small"> · kód</span>}{p.removed && <Badge kind="error">odebrán</Badge>}</td>
                      <td className="num">{p.attempts.length}{p.attempts.some((a) => a.status === 'active') && <Badge kind="ok">hraje</Badge>}</td>
                      <td className="num">{best ? `✓${best.correct} ✗${best.wrong}${c.snapshot?.mode === 'survive' ? ` · ${formatDuration(best.real_time_ms)}` : ''}` : '–'}</td>
                      <td className="num">
                        <input type="number" min={0} max={100} className="w-num" defaultValue={p.extra_attempts} aria-label={`Pokusy navíc pro ${p.nickname}`}
                          onBlur={async (e) => { const n = Number(e.target.value) || 0; if (n !== p.extra_attempts) { await run(() => api.grantExtraAttempts(p.id, n), 'Uloženo.'); void players.reload(); } }} />
                      </td>
                      <td className="actions">
                        <button className="btn btn-small" onClick={async () => {
                          const n = window.prompt('Nová přezdívka', p.nickname);
                          if (n && n.trim()) { await run(() => api.renamePlayer(p.id, n), 'Přejmenováno.'); void players.reload(); }
                        }}>Přejmenovat</button>
                        <button className="btn btn-small" onClick={async () => { await run(() => api.removePlayer(p.id, !p.removed)); void players.reload(); }}>{p.removed ? 'Vrátit' : 'Odebrat'}</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">Zatím se nikdo nepřipojil.</p>}
      </section>

      {pinFull && c.pin && (
        <div className="pin-full" role="dialog" aria-label="PIN soutěže" onClick={() => setPinFull(false)}>
          <p>Připojte se na <strong>{pinUrl()}</strong></p>
          <div className="pin-huge">{c.pin.slice(0, 3)} {c.pin.slice(3)}</div>
          <QrCode value={link} size={260} />
          <p className="small">Kliknutím zavřete</p>
        </div>
      )}

      {newCodes && (
        <Modal title="Nové přístupové kódy" onClose={() => setNewCodes(null)} footer={
          <>
            <button className="btn" onClick={() => downloadCsv(`kody_${safeName(c.name)}.csv`, ['jmeno', 'kod'], newCodes.map((x) => [x.label, x.code]))}>Stáhnout CSV</button>
            <button className="btn" onClick={() => window.print()}>Tisk</button>
            <button className="btn btn-primary" onClick={() => setNewCodes(null)}>Hotovo</button>
          </>
        }>
          <p className="alert alert-warn">Kódy si nyní stáhněte nebo vytiskněte – později už je nebude možné zobrazit.</p>
          <table className="tbl print-codes"><thead><tr><th>Žák</th><th>Kód</th></tr></thead>
            <tbody>{newCodes.map((x) => <tr key={x.code}><td>{x.label}</td><td className="mono big">{x.code}</td></tr>)}</tbody></table>
        </Modal>
      )}

      {/* Tisková verze */}
      {c.status === 'published' && link && !newCodes && (
        <div className="print-only print-sheet">
          <h1>{c.name}</h1>
          <p>{c.class_label}</p>
          <QrCode value={link} size={320} />
          <p className="pin-huge">{c.pin}</p>
          <p>{pinUrl()}</p>
        </div>
      )}
    </div>
  );
}
