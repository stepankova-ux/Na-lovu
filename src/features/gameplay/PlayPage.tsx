import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import { GameScreen } from './GameScreen';
import { useGame } from './useGame';
import { prefersReducedMotion, resolveTheme } from '../../utils/theme';
import { isMuted, setMuted, sounds } from '../../utils/sound';
import { Spinner, ErrorBox } from '../../components/ui';

export function PlayPage() {
  const { competitionId = '', attemptId = '' } = useParams();
  const nav = useNavigate();
  const info = useAsync(() => api.competitionInfo(competitionId), [competitionId]);
  const g = useGame(attemptId);
  const [muted, setMutedState] = useState(isMuted());
  const lastSound = useRef('');
  const theme = resolveTheme(info.data?.theme);
  const soundOn = theme.sounds && !muted;

  // zvuky (volitelné, lze vypnout)
  useEffect(() => {
    const s = g.state;
    if (!s || !soundOn) return;
    const key = `${s.phase}:${s.question?.aq_id}:${s.question?.status}`;
    if (key === lastSound.current) return;
    lastSound.current = key;
    if (s.phase === 'feedback') (s.question?.is_correct ? sounds.correct : sounds.wrong)();
    if (s.phase === 'ended') sounds.end();
  }, [g.state, soundOn]);
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!soundOn || g.countdown === lastCount.current) return;
    lastCount.current = g.countdown;
    if (g.countdown && g.countdown > 0) sounds.tick();
    if (g.countdown === 0) sounds.go();
  }, [g.countdown, soundOn]);

  useEffect(() => {
    if (g.state && g.state.status !== 'active') {
      const t = setTimeout(() => nav(`/hra/${competitionId}/vysledek/${attemptId}`, { replace: true }), 1200);
      return () => clearTimeout(t);
    }
  }, [g.state, nav, competitionId, attemptId]);

  if (g.error && !g.state) return <div className="p-center"><ErrorBox error={g.error} onRetry={g.reload} /></div>;
  if (!g.state) return <div className="p-center"><Spinner label="Načítám hru…" /></div>;

  const s = g.state;
  const q = s.question;
  const banner = g.offline
    ? 'Připojení k internetu bylo přerušeno. Čas běží dál, zkouším obnovit spojení…'
    : s.phase === 'ended' ? 'Hra skončila – načítám výsledek…' : g.error;

  return (
    <GameScreen
      theme={theme}
      mode={s.mode}
      phase={s.phase}
      countdown={g.countdown}
      remainingMs={g.remainingMs}
      correct={s.correct}
      wrong={s.wrong}
      target={s.target_correct}
      question={q ? { text: q.text, image_path: q.image_path, options: q.options, seq: q.seq } : null}
      selectedId={s.phase === 'feedback' ? q?.selected_option_id ?? null : g.selected}
      correctId={s.phase === 'feedback' ? q?.correct_option_id ?? null : null}
      isCorrect={q?.is_correct ?? null}
      timeout={q?.status === 'timeout'}
      deltaMs={q?.delta_ms ?? null}
      capped={q?.capped}
      questionRemainingMs={g.questionRemainingMs}
      onAnswer={g.answer}
      readingMs={q?.answer_available_at && Date.parse(q.answer_available_at) > Date.parse(q.shown_at) ? g.readingMs : undefined}
      maxQuestions={s.max_questions}
      locked={g.sending || g.readingMs > 0 || s.phase !== 'question'}
      banner={banner}
      muted={muted}
      onToggleMute={() => { setMuted(!muted); setMutedState(!muted); }}
      reduceMotion={prefersReducedMotion()}
    />
  );
}
