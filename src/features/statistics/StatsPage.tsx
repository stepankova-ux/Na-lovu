import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { api, fetchAll, type QuestionStat } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import type { AttemptResult, Competition } from '../../types';
import { ErrorBox, Modal, Spinner, Tabs, useAction } from '../../components/ui';
import { LeaderboardTable } from '../leaderboard/LeaderboardTable';
import { RankingSelect, RankingHint, useLeaderboard } from '../leaderboard/useLeaderboard';
import { END_REASON_LABEL, MODE_LABEL, formatDateTime, formatDuration, formatPercent } from '../../utils/format';
import { downloadCsv, downloadXlsx, fileStamp, safeName, type Cell } from '../../utils/exportFile';

type Tab = 'score' | 'attempts' | 'questions' | 'categories';

const letters = ['A', 'B', 'C', 'D'];
const evaluated = (q: QuestionStat) => q.correct + q.wrong + q.timeouts;
const errors = (q: QuestionStat) => q.wrong + q.timeouts;
const errorRate = (q: QuestionStat) => evaluated(q) ? Math.round(errors(q) * 1000 / evaluated(q)) / 10 : null;
const choices = (q: QuestionStat) => letters.reduce((sum, l) => sum + (q.option_counts?.[l]?.count ?? 0), 0);
const choicePct = (q: QuestionStat, l: string) => choices(q) ? Math.round((q.option_counts?.[l]?.count ?? 0) * 1000 / choices(q)) / 10 : null;

interface AttemptRow {
  id: string; attempt_no: number; status: string; correct: number; wrong: number; unanswered: number; real_time_ms: number | null;
  bonus_ms: number; penalty_ms: number; success: boolean | null; eligible: boolean; abandoned: boolean; end_reason: string | null;
  started_at: string; ended_at: string | null; player_id: string; competition_players: { nickname: string } | null;
}

export function StatsPage() {
  const { competitionId = '' } = useParams();
  const [tab, setTab] = useState<Tab>('score');
  const [playerFilter, setPlayerFilter] = useState('');
  const nav = useNavigate();
  const [qSearch, setQSearch] = useState('');
  const [qCategory, setQCategory] = useState('');
  const [qSort, setQSort] = useState('rate');
  const [qMin, setQMin] = useState(1);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [detail, setDetail] = useState<AttemptResult | null>(null);
  const { run, busy } = useAction();
  const comp = useAsync(async () => {
    const { data, error } = await supabase.from('competitions').select('*').eq('id', competitionId).single();
    if (error) throw error;
    return data as Competition;
  }, [competitionId]);
  const summary = useAsync(() => api.competitionStats(competitionId), [competitionId]);
  const lb = useLeaderboard(competitionId);
  const attempts = useAsync(async () => {
    return fetchAll<AttemptRow>((from, to) => supabase.from('attempts')
      .select('id, attempt_no, status, correct, wrong, unanswered, real_time_ms, bonus_ms, penalty_ms, success, eligible, abandoned, end_reason, started_at, ended_at, player_id, competition_players(nickname)')
      .eq('competition_id', competitionId).order('started_at', { ascending: false }).order('id').range(from, to) as unknown as PromiseLike<{ data: AttemptRow[] | null; error: unknown }>);
  }, [competitionId]);
  const qstats = useAsync(async () => ({
    key: competitionId + ":" + playerFilter,
    rows: await api.questionStatsFiltered(competitionId, playerFilter || null),
  }), [competitionId, playerFilter]);
  const cstats = useAsync(() => api.categoryStats(competitionId), [competitionId]);

  const shownAttempts = useMemo(() => (attempts.data ?? []).filter((a) => !playerFilter || a.player_id === playerFilter), [attempts.data, playerFilter]);
  const qReady = !qstats.loading && !qstats.error && qstats.data?.key === competitionId + ":" + playerFilter;
  const questionRows = useMemo(() => {
    const rows = qstats.data?.key === competitionId + ":" + playerFilter ? qstats.data.rows : [];
    const search = qSearch.toLocaleLowerCase('cs').trim();
    return rows.filter(q => (!search || (q.text + ' ' + (q.custom_id ?? '')).toLocaleLowerCase('cs').includes(search))
      && (!qCategory || q.category_ids.includes(qCategory))
      && evaluated(q) >= qMin && (!onlyErrors || errors(q) > 0))
      .sort((a,b) => qSort === 'count' ? errors(b) - errors(a) || (errorRate(b) ?? -1) - (errorRate(a) ?? -1)
        : qSort === 'shown' ? b.shown - a.shown
        : (errorRate(b) ?? -1) - (errorRate(a) ?? -1) || errors(b) - errors(a));
  }, [qstats.data, competitionId, playerFilter, qSearch, qCategory, qMin, onlyErrors, qSort]);
  const c = comp.data;
  if (!c) return comp.error ? <ErrorBox error={comp.error} /> : <Spinner />;
  const mode = c.snapshot?.mode ?? 'time_challenge';
  const s = summary.data ?? {};
  const name = safeName(c.name);

  const reviewIds = questionRows.filter(q => errors(q) > 0).map(q => q.cq_id);
  const sheets = () => {
    const lbRows: Cell[][] = (lb.data?.rows ?? []).map((r) => [r.place, r.nickname, r.correct, r.wrong, r.accuracy, r.real_time_ms, lb.ranking === 'accuracy' ? 'Úspěšnost' : 'Původní']);
    const atRows: Cell[][] = shownAttempts.map((a) => [a.competition_players?.nickname ?? '', a.attempt_no, a.status, a.correct, a.wrong, a.unanswered,
      a.real_time_ms, a.bonus_ms, a.penalty_ms, a.success === null ? '' : a.success ? 'ano' : 'ne', a.eligible ? 'ano' : 'ne', a.end_reason ?? '', a.started_at, a.ended_at ?? '']);
    const qRows: Cell[][] = questionRows.map((q) => [q.custom_id ?? '', q.text, q.shown, q.correct, q.wrong, q.timeouts, q.unanswered, q.accuracy, errorRate(q),
      ...letters.flatMap(l => [q.option_counts?.[l]?.text ?? '', q.option_counts?.[l]?.correct ? 'ano' : 'ne', q.option_counts?.[l]?.count ?? 0, choicePct(q,l)]), q.avg_response_ms]);
    const cRows: Cell[][] = (cstats.data ?? []).map((x) => [x.name, x.shown, x.correct, x.wrong, x.accuracy, x.overlap ? 'ano' : 'ne']);
    return [
      { name: 'SCORE', header: ['poradi', 'hrac', 'spravne', 'chybne', 'uspesnost_pct', 'skutecny_cas_ms', 'razeni'], rows: lbRows, widths: [10, 25, 16, 16, 18, 19, 18], filter: true },
      { name: 'Pokusy', header: ['hrac', 'pokus', 'stav', 'spravne', 'chybne', 'nezodpovezeno', 'skutecny_cas_ms', 'bonusy_ms', 'penalizace_ms', 'splneno', 'zapocteno', 'duvod_konce', 'zacatek', 'konec'], rows: atRows, filter: true },
      { name: 'Otazky', header: ['id', 'otazka', 'zobrazeno', 'spravne', 'chybne', 'vyprsel_limit', 'nezodpovezeno', 'uspesnost_pct', 'chybovost_pct', ...letters.flatMap(l => [l+'_text', l+'_spravna', l+'_pocet', l+'_pct']), 'prumerna_doba_ms'], rows: qRows, widths: [12, 65, 12, 12, 12, 16, 16, 17, 17, ...letters.flatMap(() => [42, 14, 14, 14]), 20], filter: true },
      { name: 'Okruhy', header: ['okruh', 'zobrazeno', 'spravne', 'chybne', 'uspesnost_pct', 'prekryv'], rows: cRows, widths: [35, 14, 14, 14, 17, 14], filter: true },
    ];
  };

  const exportReady = !!lb.data && !lb.loading && !lb.error && !!attempts.data && !attempts.loading && !attempts.error && qReady && !!cstats.data && !cstats.loading && !cstats.error;
  const players = [...new Map((attempts.data ?? []).map((a) => [a.player_id, a.competition_players?.nickname ?? '?'])).entries()];

  return (
    <div>
      <p><Link to={`/ucitel/souteze/${c.id}`}>← {c.name}</Link></p>
      <div className="row between wrap">
        <h1>Výsledky a statistiky</h1>
        <div className="row gap-s">
          <button className="btn" disabled={!exportReady || busy} onClick={() => run(() => downloadXlsx(`vysledky_${name}_${fileStamp()}.xlsx`, sheets()))}>Export XLSX</button>
          <select className="btn" disabled={!exportReady} aria-label="Export CSV" value="" onChange={(e) => {
            const sh = sheets().find((x) => x.name === e.target.value);
            if (sh) downloadCsv(`${safeName(sh.name)}_${name}_${fileStamp()}.csv`, sh.header, sh.rows);
          }}>
            <option value="">Export CSV…</option>{['SCORE', 'Pokusy', 'Otazky', 'Okruhy'].map((x) => <option key={x}>{x}</option>)}
          </select>
        </div>
      </div>
      {(attempts.error || qstats.error || cstats.error || lb.error) && <p className="alert alert-warn">Některá data se nepodařilo načíst. Export není dostupný, dokud se nenačtou všechny listy. <button className="btn btn-small" onClick={() => {void attempts.reload(); void qstats.reload(); void cstats.reload(); void lb.reload();}}>Obnovit</button></p>}
      <p className="muted">{c.class_label} · {MODE_LABEL[mode]} · zkušební pokusy učitele se nezapočítávají.</p>

      <div className="stat-grid">
        <div className="stat"><span>{String(s.players ?? '–')}</span>hráčů</div>
        <div className="stat"><span>{String(s.attempts ?? '–')}</span>pokusů</div>
        <div className="stat"><span>{String(s.finished ?? '–')}</span>dokončeno</div>
        {mode === 'survive' && <div className="stat"><span>{String(s.successful ?? 0)} / {String(s.unsuccessful ?? 0)}</span>úspěšné / neúspěšné</div>}
        <div className="stat"><span>{String(s.avg_correct ?? '–').replace('.', ',')}</span>průměr správných</div>
        <div className="stat"><span>{String(s.avg_wrong ?? '–').replace('.', ',')}</span>průměr chybných</div>
        <div className="stat"><span>{formatPercent(s.avg_accuracy as number | null)}</span>průměrná úspěšnost</div>
        <div className="stat"><span>{mode === 'survive' ? formatDuration(s.best_time_ms as number | null) : String(s.best_correct ?? '–')}</span>nejlepší výsledek</div>
      </div>
      {mode === 'time_challenge' && <p className="small muted">V Časové výzvě neexistuje splnění/nesplnění – hodnotí se jen počet správných a chybných odpovědí.</p>}

      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { id: 'score', label: 'SCORE' }, { id: 'attempts', label: 'Všechny pokusy' },
        { id: 'questions', label: 'Otázky' }, { id: 'categories', label: 'Okruhy' },
      ]} />

      {tab === 'score' && <>
        <RankingSelect ranking={lb.ranking} onChange={lb.setRanking} survive={mode === 'survive'} />
        <RankingHint ranking={lb.ranking} />
        {lb.loading && <Spinner />}
        <ErrorBox error={lb.error} onRetry={lb.reload} />
        {lb.data && <LeaderboardTable lb={lb.data} highlightMe={false} onRowClick={async (id) => { const r = await run(() => api.attemptResult(id)); if (r) setDetail(r); }} />}</>}

      {tab === 'attempts' && (
        <>
          <select value={playerFilter} onChange={(e) => setPlayerFilter(e.target.value)} aria-label="Historie hráče">
            <option value="">Všichni hráči</option>{players.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Hráč</th><th>#</th><th>Stav</th><th className="num">✓</th><th className="num">✗</th><th className="num">Nezodp.</th><th className="num">Skutečný čas</th>
                {mode === 'survive' && <th>Cíl</th>}<th>Konec</th><th>Započteno</th><th>Začátek</th></tr></thead>
              <tbody>
                {shownAttempts.map((a) => (
                  <tr key={a.id} className="clickable" onClick={async () => { if (a.status === 'active') return; const r = await run(() => api.attemptResult(a.id)); if (r) setDetail(r); }}>
                    <td>{a.competition_players?.nickname}</td><td>{a.attempt_no}</td>
                    <td>{{ active: 'hraje', finished: 'dokončen', interrupted: 'přerušen' }[a.status]}{a.abandoned ? ' (opuštěn)' : ''}</td>
                    <td className="num">{a.correct}</td><td className="num">{a.wrong}</td><td className="num">{a.unanswered}</td>
                    <td className="num">{formatDuration(a.real_time_ms)}</td>
                    {mode === 'survive' && <td>{a.success === null ? '–' : a.success ? '✓' : '✗'}</td>}
                    <td className="small">{a.end_reason ? END_REASON_LABEL[a.end_reason as keyof typeof END_REASON_LABEL] : ''}</td>
                    <td>{a.eligible ? 'ano' : 'ne'}</td>
                    <td className="small">{formatDateTime(a.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'questions' && (
        <>
          <div className="card">
            <div className="grid-2">
              <label className="field">Hráč<select aria-label="Hráč" value={playerFilter} onChange={e => setPlayerFilter(e.target.value)}>
                <option value="">Všichni hráči</option>{players.map(([id,n]) => <option key={id} value={id}>{n}</option>)}
              </select></label>
              <label className="field">Okruh<select aria-label="Okruh" value={qCategory} onChange={e => setQCategory(e.target.value)}>
                <option value="">Všechny okruhy</option>{(c.snapshot?.categories ?? []).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select></label>
              <label className="field">Hledat otázku<input type="search" value={qSearch} onChange={e => setQSearch(e.target.value)} placeholder="Text nebo ID otázky" /></label>
              <label className="field">Řazení<select aria-label="Řazení otázek" value={qSort} onChange={e => setQSort(e.target.value)}>
                <option value="rate">Nejvyšší chybovost (%)</option><option value="count">Nejvíce chyb a timeoutů</option><option value="shown">Nejčastěji zobrazené</option>
              </select></label>
              <label className="field">Minimální počet vyhodnocení<input type="number" min={0} step={1} value={qMin} onChange={e => setQMin(Math.max(0, Math.floor(Number(e.target.value) || 0)))} /></label>
              <label className="check"><input type="checkbox" checked={onlyErrors} onChange={e => setOnlyErrors(e.target.checked)} /> Jen otázky s chybami</label>
            </div>
            <div className="row gap-s wrap">
              <button className="btn" onClick={() => {setPlayerFilter(''); setQCategory(''); setQSearch(''); setQMin(1); setOnlyErrors(false); setQSort('rate');}}>Zrušit filtry</button>
              <button className="btn btn-primary" disabled={busy || !qReady || reviewIds.length === 0 || c.is_test} onClick={async () => {
                if (!window.confirm(`Vytvořit koncept opakovací soutěže z ${reviewIds.length} zobrazených otázek s chybami? Použijí se jejich současné aktivní verze.`)) return;
                const r = await run(() => api.createReviewCompetition(c.id, reviewIds, playerFilter || null));
                if (r) {
                  window.alert(`Vytvořeno: ${r.question_count} otázek. ${r.skipped ? 'Přeskočeno neaktivních nebo nedostupných: ' + r.skipped + '. ' : ''}Soutěž je koncept, před zveřejněním ji zkontrolujte.`);
                  nav(`/ucitel/souteze/${r.competition_id}`);
                }
              }}>Vytvořit opakovací soutěž ({reviewIds.length})</button>
            </div>
            <p className="small muted">Chybovost = (chybné volby + vypršení limitu otázky) / vyhodnocené otázky. Nezodpovězené při konci hry se nezapočítávají. Export respektuje filtry a řazení otázek, vybraného hráče v pokusech a zvolené řazení SCORE.</p>
          </div>
          {qstats.loading && <Spinner />}
          <ErrorBox error={qstats.error} onRetry={qstats.reload} />
          {qReady && <p className="muted">{questionRows.length} otázek odpovídá filtrům.</p>}
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>ID</th><th>Otázka</th><th className="num">Zobrazeno</th><th className="num">✓</th><th className="num">✗</th><th className="num">Limit</th><th className="num">Nezodp.</th><th className="num">Chybovost</th><th>Četnost odpovědí</th><th className="num">Ø doba</th></tr></thead>
            <tbody>
              {(qReady ? questionRows : []).map((q) => (
                <tr key={q.cq_id}>
                  <td className="mono">{q.custom_id ?? ''}</td><td>{q.text}</td>
                  <td className="num">{q.shown}</td><td className="num">{q.correct}</td><td className="num">{q.wrong}</td><td className="num">{q.timeouts}</td><td className="num">{q.unanswered}</td>
                  <td className="num stats-error">{formatPercent(errorRate(q))}</td>
                  <td><div className="stats-options">{letters.map(l => {
                    const o = q.option_counts?.[l]; const pct = choicePct(q,l);
                    return <div key={l} className={'stats-option ' + (o?.correct ? 'correct' : '')}>
                      <span className="small">{l}: {o?.text}{o?.correct ? ' ✓' : ''}</span><strong className="small">{o?.count ?? 0} · {formatPercent(pct)}</strong>
                      <div className="stats-option-track" style={{gridColumn:'1 / -1'}}><div className="stats-option-fill" style={{width: (pct ?? 0) + '%'}} /></div>
                    </div>;
                  })}</div></td>
                  <td className="num">{q.avg_response_ms ? formatDuration(Number(q.avg_response_ms)) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">Pořadí A–D odpovídá původnímu zadání, i když se hráčům volby míchaly. Procenta voleb se počítají jen ze skutečně zvolených odpovědí.</p>
        </div></>
      )}

      {tab === 'categories' && (
        <>
          {(cstats.data ?? []).some((x) => x.overlap) && <p className="alert alert-warn">Některé otázky patří do více okruhů a započítávají se v každém z nich – součty okruhů proto mohou převyšovat celkový počet.</p>}
          <table className="tbl">
            <thead><tr><th>Okruh</th><th className="num">Zobrazeno</th><th className="num">✓</th><th className="num">✗</th><th className="num">Úspěšnost</th></tr></thead>
            <tbody>{(cstats.data ?? []).map((x) => (
              <tr key={x.category_id}><td>{x.name}{x.overlap && ' *'}</td><td className="num">{x.shown}</td><td className="num">{x.correct}</td><td className="num">{x.wrong}</td><td className="num">{formatPercent(x.accuracy)}</td></tr>
            ))}</tbody>
          </table>
        </>
      )}

      {detail && (
        <Modal title={`${detail.nickname} – pokus ${detail.attempt_no}`} onClose={() => setDetail(null)} wide>
          <p>✓ {detail.correct} · ✗ {detail.wrong} · nezodpovězeno {detail.unanswered} · skutečný čas {formatDuration(detail.real_time_ms, 3)} ·
            bonusy +{detail.bonus_ms / 1000} s · penalizace −{detail.penalty_ms / 1000} s · {END_REASON_LABEL[detail.end_reason]}</p>
          <ol className="review-list light">
            {detail.review?.map((q) => (
              <li key={q.seq} className={`review-item ${q.status}`}>
                <p className="review-q">{q.text}</p>
                <p className="small">{q.status === 'correct' ? '✓ správně' : q.status === 'wrong' ? `✗ zvolil(a): ${q.options.find((o) => o.id === q.selected_option_id)?.text}` : q.status === 'timeout' ? 'vypršel limit otázky' : 'nezodpovězeno'}
                  {q.status !== 'correct' && <> · správně: {q.options.find((o) => o.id === q.correct_option_id)?.text}</>}</p>
              </li>
            ))}
          </ol>
        </Modal>
      )}
    </div>
  );
}

export function ResultsOverview() {
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const list = useAsync(async () => {
    const { data, error } = await supabase.from('competitions').select('id, name, class_label, status, snapshot->mode, created_at')
      .eq('is_test', false).neq('status', 'draft').order('created_at', { ascending: false });
    if (error) throw error;
    return data as unknown as { id: string; name: string; class_label: string; status: string; mode: 'time_challenge' | 'survive'; created_at: string }[];
  }, []);
  return (
    <div>
      <h1>Výsledky a statistiky</h1>
      <p className="muted">Každá soutěž má vlastní žebříček a statistiky – výsledky různých tříd se nemíchají.</p>
      <div className="row gap-s wrap">
        <input type="search" aria-label="Hledat soutěž" placeholder="Hledat soutěž" value={search} onChange={e => setSearch(e.target.value)} />
        <select aria-label="Filtrovat třídu" value={classFilter} onChange={e => setClassFilter(e.target.value)}><option value="">Všechny třídy</option>{[...new Set((list.data ?? []).map(c => c.class_label).filter(Boolean))].sort().map(x => <option key={x}>{x}</option>)}</select>
        <select aria-label="Filtrovat režim" value={modeFilter} onChange={e => setModeFilter(e.target.value)}><option value="">Všechny režimy</option><option value="time_challenge">Časová výzva</option><option value="survive">Přežij čas</option></select>
      </div>
      {list.loading && <Spinner />}
      <ErrorBox error={list.error} />
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Soutěž</th><th>Třída</th><th>Režim</th><th>Vytvořeno</th><th></th></tr></thead>
          <tbody>{list.data?.filter(c => (!classFilter || c.class_label === classFilter) && (!modeFilter || c.mode === modeFilter) && c.name.toLocaleLowerCase('cs').includes(search.toLocaleLowerCase('cs'))).map((c) => (
            <tr key={c.id}><td>{c.name}</td><td>{c.class_label}</td><td>{c.mode ? MODE_LABEL[c.mode] : ''}</td><td className="small">{formatDateTime(c.created_at)}</td>
              <td className="actions"><Link className="btn btn-small" to={`/ucitel/souteze/${c.id}/statistiky`}>Statistiky</Link>
                <Link className="btn btn-small" to={`/ucitel/souteze/${c.id}/projekce`}>Promítání</Link></td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}
