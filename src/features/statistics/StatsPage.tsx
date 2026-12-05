import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { api } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import type { AttemptResult, Competition } from '../../types';
import { ErrorBox, Modal, Spinner, Tabs, useAction } from '../../components/ui';
import { LeaderboardTable } from '../leaderboard/LeaderboardTable';
import { END_REASON_LABEL, MODE_LABEL, formatDateTime, formatDuration, formatPercent } from '../../utils/format';
import { downloadCsv, downloadXlsx, fileStamp, safeName, type Cell } from '../../utils/exportFile';

type Tab = 'score' | 'attempts' | 'questions' | 'categories';

interface AttemptRow {
  id: string; attempt_no: number; status: string; correct: number; wrong: number; unanswered: number; real_time_ms: number | null;
  bonus_ms: number; penalty_ms: number; success: boolean | null; eligible: boolean; abandoned: boolean; end_reason: string | null;
  started_at: string; ended_at: string | null; player_id: string; competition_players: { nickname: string } | null;
}

export function StatsPage() {
  const { competitionId = '' } = useParams();
  const [tab, setTab] = useState<Tab>('score');
  const [playerFilter, setPlayerFilter] = useState('');
  const [detail, setDetail] = useState<AttemptResult | null>(null);
  const { run } = useAction();
  const comp = useAsync(async () => {
    const { data, error } = await supabase.from('competitions').select('*').eq('id', competitionId).single();
    if (error) throw error;
    return data as Competition;
  }, [competitionId]);
  const summary = useAsync(() => api.competitionStats(competitionId), [competitionId]);
  const lb = useAsync(() => api.leaderboard(competitionId), [competitionId]);
  const attempts = useAsync(async () => {
    const { data, error } = await supabase.from('attempts')
      .select('id, attempt_no, status, correct, wrong, unanswered, real_time_ms, bonus_ms, penalty_ms, success, eligible, abandoned, end_reason, started_at, ended_at, player_id, competition_players(nickname)')
      .eq('competition_id', competitionId).order('started_at', { ascending: false }).limit(5000);
    if (error) throw error;
    return data as unknown as AttemptRow[];
  }, [competitionId]);
  const qstats = useAsync(() => api.questionStats(competitionId), [competitionId]);
  const cstats = useAsync(() => api.categoryStats(competitionId), [competitionId]);

  const shownAttempts = useMemo(() => (attempts.data ?? []).filter((a) => !playerFilter || a.player_id === playerFilter), [attempts.data, playerFilter]);
  const c = comp.data;
  if (!c) return comp.error ? <ErrorBox error={comp.error} /> : <Spinner />;
  const mode = c.snapshot?.mode ?? 'time_challenge';
  const s = summary.data ?? {};
  const name = safeName(c.name);

  const sheets = () => {
    const lbRows: Cell[][] = (lb.data?.rows ?? []).map((r) => [r.place, r.nickname, r.correct, r.wrong, mode === 'survive' ? r.real_time_ms : r.accuracy]);
    const atRows: Cell[][] = (attempts.data ?? []).map((a) => [a.competition_players?.nickname ?? '', a.attempt_no, a.status, a.correct, a.wrong, a.unanswered,
      a.real_time_ms, a.bonus_ms, a.penalty_ms, a.success === null ? '' : a.success ? 'ano' : 'ne', a.eligible ? 'ano' : 'ne', a.end_reason ?? '', a.started_at, a.ended_at ?? '']);
    const qRows: Cell[][] = (qstats.data ?? []).map((q) => [q.custom_id ?? '', q.text, q.shown, q.correct, q.wrong, q.timeouts, q.unanswered, q.accuracy,
      ...['A', 'B', 'C', 'D'].map((l) => q.option_counts?.[l]?.count ?? 0), q.avg_response_ms]);
    const cRows: Cell[][] = (cstats.data ?? []).map((x) => [x.name, x.shown, x.correct, x.wrong, x.accuracy, x.overlap ? 'ano' : 'ne']);
    return [
      { name: 'SCORE', header: ['poradi', 'hrac', 'spravne', 'chybne', mode === 'survive' ? 'skutecny_cas_ms' : 'uspesnost_pct'], rows: lbRows },
      { name: 'Pokusy', header: ['hrac', 'pokus', 'stav', 'spravne', 'chybne', 'nezodpovezeno', 'skutecny_cas_ms', 'bonusy_ms', 'penalizace_ms', 'splneno', 'zapocteno', 'duvod_konce', 'zacatek', 'konec'], rows: atRows },
      { name: 'Otazky', header: ['id', 'otazka', 'zobrazeno', 'spravne', 'chybne', 'vyprsel_limit', 'nezodpovezeno', 'uspesnost_pct', 'volba_A', 'volba_B', 'volba_C', 'volba_D', 'prumerna_doba_ms'], rows: qRows },
      { name: 'Okruhy', header: ['okruh', 'zobrazeno', 'spravne', 'chybne', 'uspesnost_pct', 'prekryv'], rows: cRows },
    ];
  };

  const players = [...new Map((attempts.data ?? []).map((a) => [a.player_id, a.competition_players?.nickname ?? '?'])).entries()];

  return (
    <div>
      <p><Link to={`/ucitel/souteze/${c.id}`}>← {c.name}</Link></p>
      <div className="row between wrap">
        <h1>Výsledky a statistiky</h1>
        <div className="row gap-s">
          <button className="btn" onClick={() => run(() => downloadXlsx(`vysledky_${name}_${fileStamp()}.xlsx`, sheets()))}>Export XLSX</button>
          <select className="btn" aria-label="Export CSV" value="" onChange={(e) => {
            const sh = sheets().find((x) => x.name === e.target.value);
            if (sh) downloadCsv(`${safeName(sh.name)}_${name}_${fileStamp()}.csv`, sh.header, sh.rows);
          }}>
            <option value="">Export CSV…</option>{['SCORE', 'Pokusy', 'Otazky', 'Okruhy'].map((x) => <option key={x}>{x}</option>)}
          </select>
        </div>
      </div>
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

      {tab === 'score' && lb.data && (
        <LeaderboardTable lb={lb.data} highlightMe={false} onRowClick={async (id) => { const r = await run(() => api.attemptResult(id)); if (r) setDetail(r); }} />
      )}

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
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>ID</th><th>Otázka</th><th className="num">Zobrazeno</th><th className="num">✓</th><th className="num">✗</th><th className="num">Limit</th><th className="num">Nezodp.</th><th className="num">Úspěšnost</th><th>Volby A / B / C / D</th><th className="num">Ø doba</th></tr></thead>
            <tbody>
              {(qstats.data ?? []).map((q) => (
                <tr key={q.cq_id}>
                  <td className="mono">{q.custom_id ?? ''}</td><td>{q.text}</td>
                  <td className="num">{q.shown}</td><td className="num">{q.correct}</td><td className="num">{q.wrong}</td><td className="num">{q.timeouts}</td><td className="num">{q.unanswered}</td>
                  <td className="num">{formatPercent(q.accuracy)}</td>
                  <td className="small">{['A', 'B', 'C', 'D'].map((l) => {
                    const o = q.option_counts?.[l];
                    return <span key={l} className={o?.correct ? 'ok-text' : ''} title={o?.text}>{l}: {o?.count ?? 0}{o?.correct ? '✓' : ''} </span>;
                  })}</td>
                  <td className="num">{q.avg_response_ms ? formatDuration(Number(q.avg_response_ms)) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">Pořadí voleb A–D odpovídá původnímu zadání otázky, i když se hráčům odpovědi míchaly.</p>
        </div>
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
      {list.loading && <Spinner />}
      <ErrorBox error={list.error} />
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Soutěž</th><th>Třída</th><th>Režim</th><th>Vytvořeno</th><th></th></tr></thead>
          <tbody>{list.data?.map((c) => (
            <tr key={c.id}><td>{c.name}</td><td>{c.class_label}</td><td>{c.mode ? MODE_LABEL[c.mode] : ''}</td><td className="small">{formatDateTime(c.created_at)}</td>
              <td className="actions"><Link className="btn btn-small" to={`/ucitel/souteze/${c.id}/statistiky`}>Statistiky</Link>
                <Link className="btn btn-small" to={`/ucitel/souteze/${c.id}/projekce`}>Promítání</Link></td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}
