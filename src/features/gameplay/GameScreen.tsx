import { useEffect } from 'react';
import './GameScreen.css';
import type { GameMode, PlayerOption } from '../../types';
import { formatClock, formatSeconds } from '../../utils/format';
import { mediaUrl } from '../../utils/config';
import { resolveTheme, themeStyle } from '../../utils/theme';

export type ResolvedTheme = ReturnType<typeof resolveTheme>;

export interface GameScreenProps {
  theme: ResolvedTheme;
  mode: GameMode;
  phase: 'countdown' | 'question' | 'feedback' | 'ended';
  countdown?: number | null;
  remainingMs: number;
  correct: number;
  wrong: number;
  target: number | null;
  question: { text: string; image_path: string | null; options: PlayerOption[]; seq: number } | null;
  selectedId?: string | null;
  correctId?: string | null;
  isCorrect?: boolean | null;
  timeout?: boolean;
  deltaMs?: number | null;
  capped?: boolean;
  questionRemainingMs?: number | null;
  onAnswer?: (optionId: string) => void;
  locked?: boolean;
  readingMs?: number;
  maxQuestions?: number | null;
  banner?: string | null;
  muted?: boolean;
  onToggleMute?: () => void;
  reduceMotion?: boolean;
  preview?: boolean;
}

const LETTERS = ['A', 'B', 'C', 'D'];

export function GameScreen(p: GameScreenProps) {
  const t = p.theme;
  const animate = t.animations && !p.reduceMotion;
  const reading = p.phase === 'question' && (p.readingMs ?? 0) > 0;
  const low = p.remainingMs <= 10_000 && p.phase !== 'countdown';

  useEffect(() => {
    if (p.preview || !p.onAnswer || p.locked || p.phase !== 'question' || !p.question) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toUpperCase();
      let idx = LETTERS.indexOf(k);
      if (idx < 0 && /^[1-4]$/.test(k)) idx = Number(k) - 1;
      if (idx >= 0 && p.question!.options[idx]) {
        e.preventDefault();
        p.onAnswer!(p.question!.options[idx].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p.preview, p.onAnswer, p.locked, p.phase, p.question]);

  const feedbackText = (() => {
    if (p.phase !== 'feedback') return '';
    if (p.timeout) return 'Čas na otázku vypršel – počítá se jako chyba.';
    if (p.isCorrect) return 'Správně!';
    return 'Chybně.';
  })();

  return (
    <div className={`game ${animate ? 'game-anim' : ''} ${p.preview ? 'game-preview' : ''}`} style={themeStyle(t, mediaUrl(t.background_image))}>
      <div className="game-overlay" />
      <div className="game-inner">
        <header className="game-top">
          <div className="game-brand">
            {t.logo && <img src={mediaUrl(t.logo) ?? ''} alt="" className="game-logo" />}
            <span className="game-title">{t.title}</span>
          </div>
          {p.onToggleMute && t.sounds && (
            <button className="game-mute" onClick={p.onToggleMute} aria-label={p.muted ? 'Zapnout zvuk' : 'Vypnout zvuk'}>
              {p.muted ? '🔇' : '🔊'}
            </button>
          )}
        </header>

        {p.banner && <div className="game-banner" role="alert">{p.banner}</div>}

        <div className="game-hud">
          <div className={`game-timer ${low ? 'game-timer-low' : ''}`} role="timer" aria-live="off" aria-label={`Zbývá ${Math.ceil(p.remainingMs / 1000)} sekund`}>
            {formatClock(p.remainingMs)}
            {p.deltaMs !== undefined && p.deltaMs !== null && p.phase === 'feedback' && p.deltaMs !== 0 && (
              <span className={`game-delta ${p.deltaMs > 0 ? 'plus' : 'minus'}`} aria-hidden>{formatSeconds(p.deltaMs)}</span>
            )}
          </div>
          <div className="game-counters" aria-label="Skóre">
            {p.mode === 'survive' && p.target ? (
              <>
                <div className="game-progress" aria-label={`Správně ${p.correct} z ${p.target}`}>
                  <div className="game-progress-bar" style={{ width: `${Math.min(100, (p.correct / p.target) * 100)}%` }} />
                  <span className="game-progress-text">✓ {p.correct} / {p.target}</span>
                </div>
                <span className="game-count wrong">✗ {p.wrong}</span>
              </>
            ) : (
              <>
                <span className="game-count correct" aria-label={`Správně ${p.correct}`}>✓ {p.correct}</span>
                <span className="game-count wrong" aria-label={`Chybně ${p.wrong}`}>✗ {p.wrong}</span>
              </>
            )}
          </div>
        </div>

        {p.phase === 'countdown' && (
          <div className="game-countdown" aria-live="assertive">
            <span key={p.countdown ?? 0} className="game-countdown-num">{p.countdown && p.countdown > 0 ? p.countdown : 'Start!'}</span>
            <p>Připravte se…</p>
          </div>
        )}

        {(p.phase === 'question' || p.phase === 'feedback') && p.question && (
          <section className={`game-question${reading ? ' is-reading' : ''}`} aria-labelledby="q-text">
            {p.questionRemainingMs !== null && p.questionRemainingMs !== undefined && Number.isFinite(p.questionRemainingMs) && p.phase === 'question' && (
              <div className="game-qtimer">Na otázku zbývá {Math.max(0, Math.ceil(p.questionRemainingMs / 1000))} s</div>
            )}
            {p.maxQuestions != null && <p className="game-qtimer">Otázka {p.question.seq} / {p.maxQuestions}</p>}
            <h1 id="q-text" className="game-qtext">{p.question.text}</h1>
            {p.question.image_path && <img className="game-qimg" src={mediaUrl(p.question.image_path) ?? ''} alt="Obrázek k otázce" />}
            {p.readingMs !== undefined && (
              <p className="game-read-status" role="status">
                {reading ? `Odpovědi za ${Math.ceil((p.readingMs ?? 0) / 1000)} s` : p.phase === 'feedback' ? 'Vyhodnoceno.' : 'Můžeš odpovědět.'}
              </p>
            )}
            <div className="game-options">
              {p.question.options.map((o, i) => {
                const isSel = p.selectedId === o.id;
                const isOk = p.correctId === o.id;
                const state = p.phase === 'feedback' ? (isOk ? 'ok' : isSel ? 'bad' : 'dim') : isSel ? 'sel' : '';
                return (
                  <button key={o.id} className={`game-opt ${state}`} disabled={p.locked || p.phase !== 'question'}
                    onClick={() => p.onAnswer?.(o.id)} aria-pressed={isSel}
                    aria-label={`${LETTERS[i]}: ${o.text}${state === 'ok' ? ' – správná odpověď' : state === 'bad' ? ' – vaše chybná odpověď' : ''}`}>
                    <span className="game-opt-letter" aria-hidden>{LETTERS[i]}</span>
                    <span className="game-opt-text">{o.text}</span>
                    {state === 'ok' && <span className="game-opt-icon" aria-hidden>✓</span>}
                    {state === 'bad' && <span className="game-opt-icon" aria-hidden>✗</span>}
                  </button>
                );
              })}
            </div>
            <div className={`game-feedback ${p.isCorrect ? 'ok' : 'bad'}`} aria-live="assertive">
              {feedbackText}{p.capped && p.phase === 'feedback' ? ' (dosažen strop času)' : ''}
            </div>
            {!p.preview && p.phase === 'question' && <p className="game-keys">Klávesy A–D nebo 1–4</p>}
          </section>
        )}
      </div>
    </div>
  );
}
