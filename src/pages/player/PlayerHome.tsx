import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../../services/api';
import { supabase } from '../../services/supabase';
import { useAsync, useInterval } from '../../hooks/useAsync';
import { useTestQuizBack } from '../../hooks/useTestQuizBack';
import { Spinner, ErrorBox } from '../../components/ui';
import { formatDateTime, formatDuration, MODE_LABEL, rulesText } from '../../utils/format';
import { mediaUrl } from '../../utils/config';
import { resolveTheme, themeStyle } from '../../utils/theme';
import { updateOffset } from '../../utils/clock';

/** Úvod soutěže, pravidla, čekárna a start pokusu. */
export function PlayerHome() {
  const { competitionId = '' } = useParams();
  const nav = useNavigate();
  const info = useAsync(async () => {
    const sent = Date.now();
    const r = await api.competitionInfo(competitionId);
    updateOffset(r.server_now, sent, Date.now());
    return r;
  }, [competitionId]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const d = info.data;
  const testQuizBack = useTestQuizBack(competitionId, d?.is_test);

  // čekárna: dotazování + okamžité upozornění přes Realtime broadcast
  const waiting = d?.status === 'waiting' || d?.status === 'published';
  useInterval(() => { void info.reload(); }, waiting ? 2500 : null);
  useEffect(() => {
    if (!waiting) return;
    const ch = supabase.channel(`lobby:${competitionId}`).on('broadcast', { event: 'start' }, () => { void info.reload(); }).subscribe();
    return () => { void supabase.removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, competitionId]);

  // živý start: učitel spustil → automaticky do hry
  useEffect(() => {
    if (d?.start_mode === 'live' && d.live_state === 'started' && d.active_attempt_id && d.attempts_used <= 1) {
      nav(`/hra/${competitionId}/pokus/${d.active_attempt_id}`);
    }
  }, [d, nav, competitionId]);

  if (info.loading && !d) return <div className="p-center"><Spinner /></div>;
  if (info.error || !d) {
    return (
      <div className="p-shell"><div className="p-card">
        <ErrorBox error={info.error ?? 'Soutěž nenalezena.'} />
        <Link className="btn btn-block" to="/pin">Zadat PIN</Link>
      </div></div>
    );
  }

  const theme = resolveTheme(d.theme);
  const rules = rulesText(d.rules.mode, d.rules.settings, d.rules.on_exhaust);
  const canStart = d.status === 'running' && (d.attempts_remaining === null || d.attempts_remaining > 0);

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      const st = await api.startAttempt(competitionId);
      nav(`/hra/${competitionId}/pokus/${st.attempt_id}`);
    } catch (e) {
      setErr(errorMessage(e));
      void info.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="game game-intro" style={themeStyle(theme, mediaUrl(theme.background_image))}>
      <div className="game-overlay" />
      <div className="game-inner intro-inner">
        {theme.logo && <img src={mediaUrl(theme.logo) ?? ''} alt="" className="game-logo-big" />}
        <h1 className="intro-title">{theme.title}</h1>
        {theme.subtitle && <p className="intro-sub">{theme.subtitle}</p>}
        <p className="intro-meta">{d.name}{d.class_label ? ` · ${d.class_label}` : ''} · {MODE_LABEL[d.rules.mode]}{d.is_test ? ' · ZKOUŠKA' : ''}</p>
        {theme.intro_image && <img src={mediaUrl(theme.intro_image) ?? ''} alt="" className="intro-img" />}
        {theme.intro_text && <p className="intro-text">{theme.intro_text}</p>}

        <section className="intro-rules" aria-labelledby="rules-h">
          <h2 id="rules-h">Pravidla</h2>
          <ul>{rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {theme.instructions && <p className="intro-instr">{theme.instructions}</p>}
        </section>

        <p className="intro-player">Hrajete jako <strong>{d.player.nickname}</strong>
          {d.attempts_allowed !== null && <> · zbývající pokusy: <strong>{d.attempts_remaining}</strong> z {d.attempts_allowed}</>}
        </p>
        {d.best && (
          <p className="intro-player">Váš nejlepší výsledek: ✓ {d.best.correct} · ✗ {d.best.wrong}
            {d.rules.mode === 'survive' && <> · {formatDuration(d.best.real_time_ms)}</>}</p>
        )}

        {err && <div className="game-banner" role="alert">{err}</div>}

        {d.active_attempt_id ? (
          <button className="game-start" onClick={() => nav(`/hra/${competitionId}/pokus/${d.active_attempt_id}`)}>Pokračovat ve hře</button>
        ) : d.status === 'waiting' ? (
          <div className="lobby">
            <p className="lobby-wait" aria-live="polite">Čekáme, až učitel spustí hru…</p>
            <label className="check big">
              <input type="checkbox" checked={d.player.ready} onChange={async (e) => { await api.setReady(competitionId, e.target.checked); void info.reload(); }} />
              Jsem připraven/a
            </label>
          </div>
        ) : d.status === 'published' ? (
          <p className="lobby-wait">Soutěž se otevře {formatDateTime(d.opens_at)}.</p>
        ) : d.status === 'running' ? (
          canStart
            ? <button className="game-start" onClick={start} disabled={busy}>{busy ? 'Spouštím…' : d.attempts_used > 0 ? 'Další pokus' : theme.start_label}</button>
            : <p className="lobby-wait">Vyčerpali jste všechny povolené pokusy.</p>
        ) : (
          <p className="lobby-wait">Soutěž je ukončená.</p>
        )}

        {testQuizBack && <Link className="game-start secondary" to={testQuizBack}>Zpět na nastavení kvízu</Link>}
        <div className="intro-links">
          {d.visibility !== 'teacher_only' && <Link to={`/hra/${competitionId}/score`}>Výsledková tabulka</Link>}
          <Link to="/pin">Jiná soutěž</Link>
        </div>
      </div>
    </div>
  );
}
