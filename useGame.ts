import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../services/api';
import type { AttemptState } from '../../types';
import { msUntil, serverNow, updateOffset } from '../../utils/clock';

function isNetworkError(e: unknown) {
  return /spojit se serverem|Failed to fetch|NetworkError|Load failed|fetch/i.test(errorMessage(e));
}

interface Pending { aqId: string; optionId: string; key: string }

/**
 * Herní smyčka klienta. Server je jediným zdrojem pravdy:
 * klient pouze plynule zobrazuje odpočet a ve správných okamžicích se ptá serveru.
 */
export function useGame(attemptId: string) {
  const [state, setState] = useState<AttemptState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [, setFrame] = useState(0);
  const inflight = useRef(false);
  const pending = useRef<Pending | null>(null);
  const triggeredFor = useRef<string>('');
  const stateRef = useRef<AttemptState | null>(null);
  stateRef.current = state;

  const apply = useCallback((s: AttemptState, sentAt: number) => {
    updateOffset(s.server_now, sentAt, Date.now());
    setState(s);
    setOffline(false);
    setError(null);
    if (s.question?.status !== 'pending') pending.current = null;
    if (s.phase === 'question') setSelected(pending.current?.aqId === s.question?.aq_id ? pending.current!.optionId : null);
  }, []);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    const sentAt = Date.now();
    try {
      apply(await api.attemptState(attemptId), sentAt);
    } catch (e) {
      if (isNetworkError(e)) setOffline(true);
      else setError(errorMessage(e));
    } finally {
      inflight.current = false;
    }
  }, [attemptId, apply]);

  const sendPending = useCallback(async () => {
    const p = pending.current;
    const s = stateRef.current;
    if (!p || !s) return;
    const sentAt = Date.now();
    inflight.current = true;
    try {
      const r = await api.submitAnswer(s.attempt_id, p.aqId, p.optionId, p.key);
      pending.current = null;
      apply(r, sentAt);
    } catch (e) {
      if (isNetworkError(e)) {
        setOffline(true);        // zkusíme znovu se stejným klíčem idempotence
      } else {
        pending.current = null;
        setSelected(null);
        inflight.current = false;
        await load();
      }
    } finally {
      inflight.current = false;
    }
  }, [apply, load]);

  const answer = useCallback((optionId: string) => {
    const s = stateRef.current;
    if (!s || s.phase !== 'question' || !s.question || pending.current || inflight.current) return;
    if (s.question.answer_available_at && msUntil(s.question.answer_available_at) > 0) return;
    pending.current = { aqId: s.question.aq_id, optionId, key: crypto.randomUUID() };
    setSelected(optionId);
    void sendPending();
  }, [sendPending]);

  // první načtení
  useEffect(() => { void load(); }, [load]);

  // plynulé překreslování a časové spouštěče
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last > 100) {
        last = t;
        setFrame((f) => (f + 1) % 1_000_000);
        const s = stateRef.current;
        if (s && s.status === 'active' && !inflight.current && !pending.current) {
          let trigger = '';
          if (s.phase === 'countdown' && msUntil(s.started_at) <= 0) trigger = 'start';
          else if (msUntil(s.deadline_at) <= 0) trigger = 'deadline';
          else if (s.real_limit_at && msUntil(s.real_limit_at) <= 0) trigger = 'real';
          else if (s.phase === 'question' && s.question?.question_deadline_at && msUntil(s.question.question_deadline_at) <= 0) trigger = 'qlimit';
          else if (s.phase === 'feedback' && s.question?.feedback_until && msUntil(s.question.feedback_until) <= 0) trigger = 'next';
          if (trigger) {
            const id = `${trigger}:${s.question?.aq_id ?? ''}:${s.deadline_at}`;
            if (triggeredFor.current !== id) {
              triggeredFor.current = id;
              void load();
            } else if (Math.random() < 0.02) {
              void load();   // záložní opakování, pokud server ještě nestihl
            }
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [load]);

  // pravidelná synchronizace (i heartbeat), obnova po návratu na kartu a po připojení
  useEffect(() => {
    const id = setInterval(() => {
      if (pending.current) void sendPending();
      else if (stateRef.current?.status === 'active') void load();
    }, 5000);
    const onVis = () => { if (document.visibilityState === 'visible') void (pending.current ? sendPending() : load()); };
    const onOnline = () => void (pending.current ? sendPending() : load());
    const onOffline = () => setOffline(true);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [load, sendPending]);

  // odvozené hodnoty pro zobrazení
  let remainingMs = state?.remaining_ms ?? 0;
  let countdown: number | null = null;
  let questionRemainingMs: number | null = null;
  if (state && state.status === 'active') {
    const now = serverNow();
    const started = new Date(state.started_at).getTime();
    const deadline = new Date(state.deadline_at).getTime();
    remainingMs = Math.max(0, deadline - Math.max(now, started));
    if (state.phase === 'countdown') countdown = Math.max(0, Math.ceil((started - now) / 1000));
    if (state.question?.question_deadline_at) questionRemainingMs = msUntil(state.question.question_deadline_at);
  }

  const readingMs = state?.phase === 'question' && state.question?.answer_available_at ? Math.max(0, msUntil(state.question.answer_available_at)) : 0;
  return { state, error, offline, selected, answer, reload: load, remainingMs, countdown, questionRemainingMs, readingMs, sending: Boolean(pending.current) };
}
