import type { EndReason, GameMode, Settings } from '../types';

/** Zbývající čas pro velkou časomíru: 0:59 nebo 9,4 s pod 10 sekund. */
export function formatClock(ms: number): string {
  const v = Math.max(0, ms);
  if (v < 10_000) return (Math.floor(v / 100) / 10).toFixed(1).replace('.', ',');
  const total = Math.ceil(v / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Skutečný čas: 1:23,4 (desetiny), případně s milisekundami. */
export function formatDuration(ms: number | null | undefined, precision: 1 | 3 = 1): string {
  if (ms === null || ms === undefined) return '–';
  const v = Math.max(0, Math.round(ms));
  const m = Math.floor(v / 60000);
  const rest = v - m * 60000;
  const secs = precision === 3 ? (rest / 1000).toFixed(3) : (Math.floor(rest / 100) / 10).toFixed(1);
  const [si, sd] = secs.split('.');
  const s = `${si.padStart(m > 0 ? 2 : 1, '0')},${sd}`;
  return m > 0 ? `${m}:${s}` : `${s} s`;
}

/**
 * Pokud dva různé časy v žebříčku vypadají po zaokrouhlení stejně,
 * zobrazí se u nich milisekundy.
 */
export function durationsWithPrecision(values: (number | null)[]): string[] {
  const rounded = values.map((v) => formatDuration(v, 1));
  return values.map((v, i) => {
    const clash = values.some((w, j) => j !== i && w !== v && rounded[j] === rounded[i]);
    return clash ? formatDuration(v, 3) : rounded[i];
  });
}

export function formatSeconds(ms: number): string {
  const s = ms / 1000;
  const txt = Number.isInteger(s) ? String(s) : s.toFixed(1).replace('.', ',');
  return `${ms > 0 ? '+' : ms < 0 ? '−' : '±'}${txt.replace('-', '')} s`;
}

export function formatPercent(v: number | null | undefined): string {
  if (v === null || v === undefined) return '–';
  return `${String(v).replace('.', ',')} %`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  return new Date(iso).toLocaleString('cs-CZ', { dateStyle: 'medium', timeStyle: 'short' });
}

export const MODE_LABEL: Record<GameMode, string> = {
  time_challenge: 'Časová výzva',
  survive: 'Přežij čas',
};

export const END_REASON_LABEL: Record<EndReason, string> = {
  time_up: 'Vypršel čas',
  real_limit: 'Vypršel limit skutečné délky hry',
  exhausted: 'Došly otázky',
  question_cap: 'Dosažen maximální počet otázek',
  target_reached: 'Cíl splněn',
  teacher_ended: 'Soutěž ukončil učitel',
};

export const STATUS_LABEL: Record<string, string> = {
  draft: 'Koncept',
  published: 'Publikovaná',
  waiting: 'Čeká na start',
  running: 'Probíhá',
  ended: 'Ukončená',
  archived: 'Archivovaná',
};

/** Pravidla hry generovaná ze skutečného nastavení. Nelze je skrýt vlastním textem. */
export function rulesText(mode: GameMode, s: Settings, onExhaust: 'end' | 'cycle' = 'end'): string[] {
  const out: string[] = [];
  if (mode === 'time_challenge') {
    out.push(`Máte ${s.initial_time_s} s. Odpovězte správně na co nejvíce otázek.`);
    out.push('Pořadí určuje počet správných odpovědí, při shodě menší počet chybných.');
  } else {
    out.push(`Máte ${s.initial_time_s} s. Cílem je ${s.target_correct} správných odpovědí dřív, než vyprší čas.`);
    out.push('Úspěšní hráči jsou seřazeni podle skutečného času hry, při shodě podle počtu chyb.');
  }
  if (s.bonus_s > 0) out.push(`Za správnou odpověď získáte +${s.bonus_s} s.`);
  if (s.penalty_s > 0) out.push(`Za chybnou odpověď ztratíte ${s.penalty_s} s.`);
  if (s.cap_s) out.push(`Zbývající čas nemůže přesáhnout ${s.cap_s} s.`);
  if (s.max_questions) out.push(`Kolo obsahuje nejvýše ${s.max_questions} otázek.`);
  if (s.min_read_s) out.push(`Odpovědět lze nejdříve po ${s.min_read_s} s od zobrazení otázky. Čas mezitím běží.`);
  if (s.question_limit_s) out.push(`Na každou otázku máte nejvýše ${s.question_limit_s} s; nezodpovězená otázka se počítá jako chyba.`);
  if (s.real_limit_s) out.push(`Hra trvá nejvýše ${Math.round(s.real_limit_s / 60 * 10) / 10} min skutečného času.`);
  out.push(onExhaust === 'cycle' ? 'Po vyčerpání otázek následuje další promíchané kolo.' : 'Hra skončí také po vyčerpání všech otázek.');
  out.push('Čas běží i při obnovení stránky nebo výpadku připojení.');
  return out;
}

export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n >= 2 && n <= 4) return few;
  return many;
}
