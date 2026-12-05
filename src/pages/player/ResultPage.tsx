import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../../services/api';
import { useAsync, useInterval } from '../../hooks/useAsync';
import { Spinner, ErrorBox } from '../../components/ui';
import { END_REASON_LABEL, formatDuration, formatPercent, formatSeconds, MODE_LABEL } from '../../utils/format';
import { mediaUrl } from '../../utils/config';
import { resolveTheme, themeStyle } from '../../utils/theme';

export function ResultPage() {
  const { competitionId = '', attemptId = '' } = useParams();
  const nav = useNavigate();
  const res = useAsync(() => api.attemptResult(attemptId), [attemptId]);
  const info = useAsync(() => api.competitionInfo(competitionId), [competitionId]);
  const [showReview, setShowReview] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useInterval(() => { if (res.data?.status === 'active') void res.reload(); }, 1500);

  if (res.loading && !res.data) return <div className="p-center"><Spinner /></div>;
  if (res.error || !res.data) return <div className="p-center"><ErrorBox error={res.error} onRetry={res.reload} /></div>;
  const r = res.data;
  if (r.status === 'active') return <div className="p-center"><Spinner label="Dokončuji vyhodnocení…" /></div>;
  const theme = resolveTheme(info.data?.theme);
  const canRetry = info.data?.status === 'running' && (r.attempts_remaining === null || r.attempts_remaining > 0);

  return (
    <div className="game game-intro" style={themeStyle(theme, mediaUrl(theme.background_image))}>
      <div className="game-overlay" />
      <div className="game-inner intro-inner">
        <h1 className="intro-title">
          {r.mode === 'survive' ? (r.success ? 'Cíl splněn!' : 'Tentokrát to nevyšlo') : 'Konec hry'}
        </h1>
        <p className="intro-meta">{r.competition_name} · {MODE_LABEL[r.mode]} · {r.nickname} · pokus {r.attempt_no}</p>

        <div className="result-grid">
          <div className="result-big ok"><span>{r.correct}</span>správně</div>
          <div className="result-big bad"><span>{r.wrong}</span>chybně</div>
          <div className="result-big"><span>{r.total}</span>celkem</div>
          <div className="result-big"><span>{formatPercent(r.accuracy)}</span>úspěšnost</div>
        </div>
        <dl className="result-list">
          <dt>Skutečný čas</dt><dd>{formatDuration(r.real_time_ms, 1)}</dd>
          <dt>Bonusy / penalizace</dt><dd>{formatSeconds(r.bonus_ms)} / {formatSeconds(-r.penalty_ms)}</dd>
          <dt>Důvod konce</dt><dd>{END_REASON_LABEL[r.end_reason] ?? r.end_reason}</dd>
          {r.mode === 'survive' && <><dt>Cíl {r.target_correct} správných</dt><dd>{r.success ? 'splněn ✓' : 'nesplněn ✗'}</dd></>}
          {r.unanswered > 0 && <><dt>Nezodpovězeno</dt><dd>{r.unanswered}</dd></>}
          <dt>Osobní rekord</dt>
          <dd>{r.personal_best
            ? <>{r.is_personal_best ? 'Toto je váš nejlepší pokus! ' : ''}✓ {r.personal_best.correct} · ✗ {r.personal_best.wrong}{r.mode === 'survive' ? ` · ${formatDuration(r.personal_best.real_time_ms)}` : ''}</>
            : 'zatím žádný započítaný pokus'}</dd>
          {r.attempts_allowed !== null && <><dt>Zbývající pokusy</dt><dd>{r.attempts_remaining}</dd></>}
          {r.place !== null && <><dt>Umístění</dt><dd>{r.place}.</dd></>}
        </dl>
        {r.status === 'interrupted' && <p className="lobby-wait">Pokus byl přerušen ukončením soutěže a nezapočítává se do žebříčku.</p>}
        {r.abandoned && <p className="lobby-wait">Pokus byl opuštěn bez odpovědí a nezapočítává se do žebříčku.</p>}
        {theme.end_text && <p className="intro-text">{theme.end_text}</p>}
        {err && <div className="game-banner">{err}</div>}

        <div className="row gap wrap center-row">
          {canRetry && (
            <button className="game-start" onClick={async () => {
              try { const s = await api.startAttempt(competitionId); nav(`/hra/${competitionId}/pokus/${s.attempt_id}`); }
              catch (e) { setErr(errorMessage(e)); }
            }}>Další pokus</button>
          )}
          {r.leaderboard_visible && <Link className="game-start secondary" to={`/hra/${competitionId}/score`}>SCORE</Link>}
          <Link className="game-start secondary" to={`/hra/${competitionId}`}>Zpět na soutěž</Link>
        </div>

        {r.review && (
          <section className="review">
            <button className="btn-link light" onClick={() => setShowReview(!showReview)} aria-expanded={showReview}>
              {showReview ? 'Skrýt přehled otázek' : 'Zobrazit přehled otázek a správných odpovědí'}
            </button>
            {showReview && (
              <ol className="review-list">
                {r.review.map((q) => (
                  <li key={q.seq} className={`review-item ${q.status}`}>
                    <p className="review-q">{q.text}</p>
                    <ul>
                      {q.options.map((o) => (
                        <li key={o.id} className={o.id === q.correct_option_id ? 'ok' : o.id === q.selected_option_id ? 'bad' : ''}>
                          {o.id === q.correct_option_id ? '✓ ' : o.id === q.selected_option_id ? '✗ ' : '• '}{o.text}
                        </li>
                      ))}
                    </ul>
                    {q.status === 'timeout' && <p className="small">Vypršel čas na otázku.</p>}
                    {q.status === 'unanswered' && <p className="small">Nezodpovězeno (konec hry).</p>}
                    {q.explanation && <p className="small">{q.explanation}</p>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
