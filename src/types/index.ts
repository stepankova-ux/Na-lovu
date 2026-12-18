export type GameMode = 'time_challenge' | 'survive';
export type DrawMode = 'random' | 'balanced' | 'weighted';
export type OrderMode = 'individual' | 'shared';
export type OnExhaust = 'end' | 'cycle';
export type Visibility = 'immediate' | 'after_close' | 'teacher_only';
export type StartMode = 'self' | 'live';
export type CompetitionStatus = 'draft' | 'published' | 'waiting' | 'running' | 'ended' | 'archived';

export interface Settings {
  initial_time_s: number;
  bonus_s: number;
  penalty_s: number;
  cap_s: number | null;
  real_limit_s: number | null;
  question_limit_s: number | null;
  feedback_ms: number;
  target_correct: number | null;
  max_questions?: number | null;
  min_read_s?: number;
  reward_correct?: number | null;
  reward_success_text?: string;
  reward_failure_text?: string;
}

export interface ThemeColors {
  background: string;
  text: string;
  heading: string;
  button: string;
  button_text: string;
  accent: string;
  correct: string;
  wrong: string;
}

export interface Theme {
  template?: string;
  title?: string;
  subtitle?: string;
  intro_text?: string;
  instructions?: string;
  start_label?: string;
  end_text?: string;
  intro_image?: string;
  background_image?: string;
  logo?: string;
  colors?: Partial<ThemeColors>;
  overlay_opacity?: number;
  sounds?: boolean;
  animations?: boolean;
}

export interface Subject { id: string; owner_id: string; name: string; created_at: string }
export interface Category { id: string; owner_id: string; subject_id: string; parent_id: string | null; name: string; sort_order: number }
export interface Tag { id: string; owner_id: string; name: string }

export interface QuestionOption { id: string; question_id: string; letter: 'A' | 'B' | 'C' | 'D'; text: string; is_correct: boolean }
export interface Question {
  id: string;
  owner_id: string;
  custom_id: string | null;
  subject_id: string | null;
  subcategory: string | null;
  text: string;
  difficulty: number | null;
  grade: string | null;
  explanation: string | null;
  image_path: string | null;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
  question_options: QuestionOption[];
  question_categories: { category_id: string }[];
  question_tags: { tag_id: string }[];
}

export interface QuizConfig {
  id?: string;
  name: string;
  description: string;
  mode: GameMode;
  draw_mode: DrawMode;
  order_mode: OrderMode;
  shuffle_options: boolean;
  on_exhaust: OnExhaust;
  subject_id: string | null;
  category_ids: string[];
  weights: Record<string, number>;
  filters: { grades?: string[]; difficulties?: number[]; tag_ids?: string[] };
  include_ids: string[];
  exclude_ids: string[];
  settings: Settings;
  theme: Theme;
  status?: 'active' | 'archived';
}

export interface Competition {
  id: string;
  owner_id: string;
  quiz_id: string | null;
  custom_id: string | null;
  name: string;
  class_label: string;
  status: 'draft' | 'published' | 'ended' | 'archived';
  start_mode: StartMode;
  live_state: 'lobby' | 'started' | null;
  live_start_at: string | null;
  attempts_limit: number | null;
  visibility: Visibility;
  results_published: boolean;
  show_review: boolean;
  require_access_code: boolean;
  opens_at: string | null;
  closes_at: string | null;
  pin: string | null;
  join_token: string | null;
  snapshot: Snapshot | null;
  is_test: boolean;
  created_at: string;
  published_at: string | null;
  ended_at: string | null;
}

export interface Snapshot {
  quiz_id: string;
  quiz_name: string;
  description: string;
  mode: GameMode;
  draw_mode: DrawMode;
  order_mode: OrderMode;
  shuffle_options: boolean;
  on_exhaust: OnExhaust;
  settings: Settings;
  weights: Record<string, number>;
  categories: { id: string; name: string; count: number }[];
  theme: Theme;
  question_count: number;
}

export interface PlayerOption { id: string; text: string }
export interface PlayerQuestion {
  aq_id: string;
  seq: number;
  cycle: number;
  text: string;
  image_path: string | null;
  options: PlayerOption[];
  shown_at: string;
  answer_available_at?: string;
  question_deadline_at: string | null;
  status: 'pending' | 'correct' | 'wrong' | 'timeout' | 'unanswered';
  feedback_until: string | null;
  selected_option_id?: string | null;
  correct_option_id?: string | null;
  is_correct?: boolean;
  delta_ms?: number;
  capped?: boolean;
  explanation?: string | null;
}

export type EndReason = 'time_up' | 'real_limit' | 'exhausted' | 'target_reached' | 'teacher_ended' | 'question_cap';

export interface AttemptState {
  attempt_id: string;
  competition_id: string;
  attempt_no: number;
  status: 'active' | 'finished' | 'interrupted';
  phase: 'countdown' | 'question' | 'feedback' | 'ended';
  server_now: string;
  started_at: string;
  deadline_at: string;
  real_limit_at: string | null;
  remaining_ms: number;
  elapsed_ms: number;
  correct: number;
  wrong: number;
  unanswered: number;
  bonus_ms: number;
  penalty_ms: number;
  mode: GameMode;
  target_correct: number | null;
  max_questions?: number | null;
  feedback_ms: number;
  end_reason: EndReason | null;
  success: boolean | null;
  real_time_ms: number | null;
  ended_at: string | null;
  question: PlayerQuestion | null;
  duplicate?: boolean;
  rejected?: string;
}

export interface CompetitionInfo {
  competition_id: string;
  next_player_token?: string | null;
  name: string;
  class_label: string;
  status: CompetitionStatus;
  start_mode: StartMode;
  live_state: 'lobby' | 'started' | null;
  live_start_at: string | null;
  server_now: string;
  opens_at: string | null;
  closes_at: string | null;
  is_test: boolean;
  rules: { mode: GameMode; settings: Settings; on_exhaust: OnExhaust; question_count: number };
  theme: Theme;
  player: { id: string; nickname: string; ready: boolean; removed: boolean };
  attempts_used: number;
  attempts_allowed: number | null;
  attempts_remaining: number | null;
  active_attempt_id: string | null;
  visibility: Visibility;
  results_published: boolean;
  show_review: boolean;
  best: { correct: number; wrong: number; real_time_ms: number; success: boolean | null; attempt_no: number } | null;
}

export interface LeaderboardRow {
  place: number;
  nickname: string;
  correct: number;
  wrong: number;
  accuracy: number | null;
  real_time_ms: number | null;
  is_me: boolean;
  player_id: string | null;
  attempt_id: string | null;
}

export interface Leaderboard {
  visible: boolean;
  mode: GameMode;
  message?: string;
  visibility?: Visibility;
  competition_name?: string;
  class_label?: string;
  status?: CompetitionStatus;
  rows?: LeaderboardRow[];
}

export interface ReviewItem {
  seq: number;
  text: string;
  status: PlayerQuestion['status'];
  explanation: string | null;
  image_path: string | null;
  options: PlayerOption[];
  selected_option_id: string | null;
  correct_option_id: string;
  delta_ms: number | null;
}

export interface AttemptResult {
  attempt_id: string;
  competition_id: string;
  competition_name: string;
  nickname: string;
  mode: GameMode;
  target_correct: number | null;
  status: 'active' | 'finished' | 'interrupted';
  attempt_no: number;
  correct: number;
  wrong: number;
  unanswered: number;
  total: number;
  accuracy: number | null;
  real_time_ms: number;
  bonus_ms: number;
  penalty_ms: number;
  end_reason: EndReason;
  success: boolean | null;
  eligible: boolean;
  abandoned: boolean;
  started_at: string;
  ended_at: string;
  personal_best: { id: string; correct: number; wrong: number; real_time_ms: number; success: boolean | null; attempt_no: number } | null;
  is_personal_best: boolean;
  attempts_used: number;
  attempts_allowed: number | null;
  attempts_remaining: number | null;
  place: number | null;
  leaderboard_visible: boolean;
  competition_status: CompetitionStatus;
  review: ReviewItem[] | null;
}

export interface PoolPreview {
  total: number;
  unassigned: number;
  categories: { id: string; name: string; count: number; weight: number }[];
  warnings: string[];
}

export interface ImportRow {
  row: number;
  id: string;
  predmet: string;
  okruhy: string[];
  podokruh: string;
  stitky: string[];
  otazka: string;
  odpoved_a: string;
  odpoved_b: string;
  odpoved_c: string;
  odpoved_d: string;
  spravna_odpoved: string;
  obtiznost: string;
  rocnik: string;
  vysvetleni: string;
}
