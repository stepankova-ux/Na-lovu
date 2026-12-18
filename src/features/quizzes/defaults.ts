import type { GameMode, QuizConfig, Settings } from '../../types';

export function defaultSettings(mode: GameMode): Settings {
  return mode === 'survive'
    ? { initial_time_s: 30, bonus_s: 5, penalty_s: 3, cap_s: null, real_limit_s: 300, question_limit_s: null, feedback_ms: 1000, target_correct: 10, max_questions: null, min_read_s: 0 }
    : { initial_time_s: 60, bonus_s: 0, penalty_s: 3, cap_s: null, real_limit_s: 300, question_limit_s: null, feedback_ms: 1000, target_correct: null, max_questions: null, min_read_s: 0 };
}

export function emptyQuiz(): QuizConfig {
  return {
    name: '', description: '', mode: 'time_challenge', draw_mode: 'random', order_mode: 'individual',
    shuffle_options: true, on_exhaust: 'end', subject_id: null, category_ids: [], weights: {},
    filters: {}, include_ids: [], exclude_ids: [], settings: defaultSettings('time_challenge'), theme: {},
  };
}

export function poolCfg(q: QuizConfig, withManual = true) {
  return {
    subject_id: q.subject_id, category_ids: q.category_ids, weights: q.weights, filters: q.filters,
    include_ids: withManual ? q.include_ids : [], exclude_ids: withManual ? q.exclude_ids : [],
  };
}
