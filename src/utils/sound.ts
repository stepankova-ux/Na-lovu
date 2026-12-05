/** Jednoduché vlastní zvuky generované Web Audio API (žádné chráněné znělky). */
let ctx: AudioContext | null = null;
const MUTE_KEY = 'na-lovu:mute';

export function isMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
}
export function setMuted(m: boolean) {
  try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* ignorovat */ }
}

function tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.08, delay = 0) {
  try {
    ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  } catch { /* zvuk není k dispozici */ }
}

export const sounds = {
  correct: () => { tone(660, 0.12, 'triangle'); tone(880, 0.18, 'triangle', 0.08, 0.1); },
  wrong: () => { tone(220, 0.25, 'sawtooth', 0.05); },
  tick: () => tone(1000, 0.05, 'square', 0.03),
  go: () => tone(1320, 0.25, 'triangle', 0.08),
  end: () => { tone(523, 0.15, 'triangle'); tone(659, 0.15, 'triangle', 0.08, 0.15); tone(784, 0.3, 'triangle', 0.08, 0.3); },
};
