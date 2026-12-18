import { supabase } from './supabase';
import type {
  AttemptResult, AttemptState, CompetitionInfo, Leaderboard, PoolPreview, QuizConfig,
} from '../types';

/** Převede chybu z Supabase na srozumitelnou českou zprávu. */
export function errorMessage(e: unknown): string {
  if (!e) return 'Neznámá chyba.';
  const err = e as { message?: string; code?: string; details?: string };
  const msg = err.message ?? String(e);
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'Nelze se spojit se serverem. Zkontrolujte připojení k internetu.';
  if (/JWT expired/i.test(msg)) return 'Přihlášení vypršelo, přihlaste se prosím znovu.';
  if (/Invalid login credentials/i.test(msg)) return 'Nesprávný e-mail nebo heslo.';
  if (/Email not confirmed/i.test(msg)) return 'E-mail zatím nebyl ověřen. Klikněte na odkaz v ověřovacím e-mailu.';
  if (/User already registered/i.test(msg)) return 'Účet s tímto e-mailem už existuje.';
  if (/Password should be/i.test(msg)) return 'Heslo je příliš slabé (alespoň 8 znaků).';
  if (/duplicate key/i.test(msg)) return 'Záznam se stejným názvem už existuje.';
  if (/violates foreign key/i.test(msg)) return 'Záznam je používán jinde a nelze ho takto změnit.';
  if (/permission denied|42501/i.test(msg) && !/učitel/i.test(msg)) return 'K této akci nemáte oprávnění.';
  if (/rate limit/i.test(msg)) return 'Příliš mnoho požadavků. Zkuste to za chvíli.';
  return msg;
}

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(errorMessage(error));
  return data as T;
}

export const api = {
  // hráč
  join: (code: string, nickname: string, accessCode?: string) =>
    call<{ competition_id?: string; player_id?: string; error?: string }>('join_competition', {
      p_code: code, p_nickname: nickname, p_access_code: accessCode || null,
    }),
  competitionInfo: (id: string) => call<CompetitionInfo>('competition_info', { p_competition: id }),
  setReady: (id: string, ready: boolean) => call<void>('set_ready', { p_competition: id, p_ready: ready }),
  startAttempt: (id: string) => call<AttemptState>('start_attempt', { p_competition: id }),
  attemptState: (id: string) => call<AttemptState>('attempt_state', { p_attempt: id }),
  submitAnswer: (attempt: string, aq: string, option: string, key: string) =>
    call<AttemptState>('submit_answer', { p_attempt: attempt, p_aq: aq, p_option: option, p_key: key }),
  finalizeAttempt: (id: string) => call<AttemptState>('finalize_attempt', { p_attempt: id }),
  accuracyLeaderboard: (id: string) => call<Leaderboard>('accuracy_leaderboard', { p_competition: id }),
  leaderboard: (id: string) => call<Leaderboard>('leaderboard', { p_competition: id }),
  attemptResult: (id: string) => call<AttemptResult>('attempt_result', { p_attempt: id }),
  myAttempts: (id: string) => call<unknown[]>('my_attempts', { p_competition: id }),

  // učitel
  saveQuestion: (p: Record<string, unknown>) => call<string>('save_question', { p }),
  duplicateQuestion: (id: string) => call<string>('duplicate_question', { p_id: id }),
  bulkQuestions: (ids: string[], p: Record<string, unknown>) => call<number>('bulk_update_questions', { p_ids: ids, p }),
  categoryCounts: () => call<{ category_id: string; direct_active: number; total_active: number }[]>('category_counts'),
  poolPreview: (cfg: Record<string, unknown>, drawMode: string) => call<PoolPreview>('pool_preview', { p_cfg: cfg, p_draw_mode: drawMode }),
  poolQuestions: (cfg: Record<string, unknown>) => call<{ question_id: string }[]>('pool_questions', { p_cfg: cfg }),
  quizConfig: (id: string) => call<QuizConfig | null>('quiz_config', { p_quiz: id }),
  saveQuiz: (p: Partial<QuizConfig>) => call<string>('save_quiz', { p }),
  duplicateQuiz: (id: string) => call<string>('duplicate_quiz', { p_quiz: id }),
  testQuiz: (id: string) => call<string>('test_quiz', { p_quiz: id }),
  publishCompetition: (id: string) => call<{ pin: string; question_count: number; warnings: string[] }>('publish_competition', { p_competition: id }),
  duplicateCompetition: (id: string) => call<string>('duplicate_competition', { p_competition: id }),
  archiveCompetition: (id: string, archived: boolean) => call<void>('archive_competition', { p_competition: id, p_archived: archived }),
  publishResults: (id: string, published: boolean) => call<void>('publish_results', { p_competition: id, p_published: published }),
  endCompetition: (id: string) => call<{ interrupted: number }>('end_competition', { p_competition: id }),
  startLive: (id: string, lead = 5) => call<{ live_start_at: string; server_now: string; players: number }>('start_live', { p_competition: id, p_lead_seconds: lead }),
  createAccessCodes: (id: string, labels: string[]) => call<{ label: string; code: string }[]>('create_access_codes', { p_competition: id, p_labels: labels }),
  grantExtraAttempts: (player: string, n: number) => call<void>('grant_extra_attempts', { p_player: player, p_count: n }),
  removePlayer: (player: string, removed: boolean) => call<void>('remove_player', { p_player: player, p_removed: removed }),
  renamePlayer: (player: string, nickname: string) => call<void>('rename_player', { p_player: player, p_nickname: nickname }),
  competitionStats: (id: string) => call<Record<string, number | string | null>>('competition_stats', { p_competition: id }),
  questionStats: (id: string) => call<QuestionStat[]>('question_stats', { p_competition: id }),
  questionStatsFiltered: (id: string, player: string | null) => fetchAll<QuestionStat>((from, to) => supabase.rpc('question_stats_filtered', { p_competition: id, p_player: player }).range(from, to)),
  createReviewCompetition: (id: string, questions: string[], player: string | null) => call<{ competition_id: string; quiz_id: string; question_count: number; skipped: number }>('create_review_competition', { p_competition: id, p_questions: questions, p_player: player }),
  categoryStats: (id: string) => call<CategoryStat[]>('category_stats', { p_competition: id }),
  importQuestions: (rows: unknown[], mode: string, options: Record<string, unknown>) =>
    call<{ ok: boolean; errors?: { row: number; message: string }[]; inserted?: number; updated?: number; deleted?: number; created_categories?: number }>(
      'import_questions', { p_rows: rows, p_mode: mode, p_options: options }),
  backupExport: () => call<Record<string, unknown>>('backup_export'),
  backupRestore: (p: unknown) => call<Record<string, number>>('backup_restore', { p }),
  accountExport: () => call<Record<string, unknown>>('account_export'),
  createDemo: () => call<{ questions: number }>('create_demo_content'),
};

export interface QuestionStat {
  cq_id: string; custom_id: string | null; text: string; shown: number; correct: number; wrong: number;
  timeouts: number; unanswered: number; accuracy: number | null;
  option_counts: Record<string, { text: string; correct: boolean; count: number }>;
  avg_response_ms: number | null; category_ids: string[];
}
export interface CategoryStat {
  category_id: string; name: string; shown: number; correct: number; wrong: number; accuracy: number | null; overlap: boolean;
}

/** PostgREST vrací nejvýše 1000 řádků – načteme vše po stránkách. */
export async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, page = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await build(from, from + page - 1);
    if (error) throw new Error(errorMessage(error));
    out.push(...(data ?? []));
    if (!data || data.length < page) break;
  }
  return out;
}

/** Nahrání obrázku do Storage (jen PNG/JPEG/WebP/GIF do 2 MB). */
export async function uploadImage(file: File): Promise<string> {
  const allowed: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const ext = allowed[file.type];
  if (!ext) throw new Error('Povolené formáty obrázků jsou PNG, JPEG, WebP a GIF.');
  if (file.size > 2 * 1024 * 1024) throw new Error('Obrázek může mít nejvýše 2 MB.');
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) throw new Error('Nejste přihlášeni.');
  const path = `${u.user.id}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('media').upload(path, file, { contentType: file.type, upsert: false, cacheControl: '31536000' });
  if (error) throw new Error(errorMessage(error));
  return path;
}
