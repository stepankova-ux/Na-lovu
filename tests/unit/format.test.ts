import { describe, test, expect } from 'vitest';
import { durationsWithPrecision, formatClock, formatDuration, formatSeconds, rulesText } from '../../src/utils/format';

describe('Formátování času', () => {
  test('časomíra', () => {
    expect(formatClock(60000)).toBe('1:00');
    expect(formatClock(59001)).toBe('1:00');
    expect(formatClock(12000)).toBe('0:12');
    expect(formatClock(9400)).toBe('9,4');
    expect(formatClock(-5)).toBe('0,0');
  });
  test('skutečný čas a vyšší přesnost při shodě zaokrouhlení', () => {
    expect(formatDuration(10500)).toBe('10,5 s');
    expect(formatDuration(83456)).toBe('1:23,4');
    expect(durationsWithPrecision([12345, 12399, 15000])).toEqual(['12,345 s', '12,399 s', '15,0 s']);
    expect(durationsWithPrecision([12345, 12345])).toEqual(['12,3 s', '12,3 s']);
  });
  test('změna sekund', () => {
    expect(formatSeconds(5000)).toBe('+5 s');
    expect(formatSeconds(-3000)).toBe('−3 s');
  });
  test('pravidla odpovídají nastavení', () => {
    const a = rulesText('time_challenge', { initial_time_s: 60, bonus_s: 0, penalty_s: 3, cap_s: null, real_limit_s: 300, question_limit_s: null, feedback_ms: 1000, target_correct: null });
    expect(a.join(' ')).toContain('60 s');
    expect(a.join(' ')).toContain('ztratíte 3 s');
    expect(a.join(' ')).not.toContain('získáte');
    const b = rulesText('survive', { initial_time_s: 30, bonus_s: 5, penalty_s: 3, cap_s: 45, real_limit_s: null, question_limit_s: 8, feedback_ms: 1000, target_correct: 10 }, 'cycle');
    expect(b.join(' ')).toMatch(/10 správných.*\+5 s.*45 s.*8 s.*kolo/s);
  });
});
