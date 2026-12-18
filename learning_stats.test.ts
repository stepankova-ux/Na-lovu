import { beforeAll, afterAll, expect, test } from 'vitest';
import { createDb, createUser, setupTeacherWithQuestions, createQuiz, createCompetition, rpc, rpcRows, sql, advance, begin, answerAndNext, correctOption, key, type Db } from './harness';

let db: Db;
beforeAll(async () => { db = await createDb(); });
afterAll(async () => { await db?.close(); });

async function scenario(settings: Record<string, unknown>, count = 4, extra: Record<string, unknown> = {}) {
  const a = await setupTeacherWithQuestions(db, { count });
  const quiz = await createQuiz(db, a.teacher, { category_ids: a.cats, order_mode: 'shared', on_exhaust: 'cycle', settings, ...extra });
  const comp = await createCompetition(db, a.teacher, quiz, {visibility: 'teacher_only'});
  const p = await createUser(db, true);
  await rpc(db, p, 'join_competition', comp.pin, 'První', null);
  return { ...a, quiz, comp, p };
}

test('reading lock is enforced on server; rejected answer has no cost; cap stops even cycling', async () => {
  const { comp, p } = await scenario({initial_time_s: 90, min_read_s: 3, max_questions: 3, bonus_s: 1, feedback_ms: 0}, 2);
  let st = await begin(db, p, comp.id);
  expect(st.max_questions).toBe(3);
  expect(Date.parse(st.question.answer_available_at)-Date.parse(st.question.shown_at)).toBe(3000);
  const opt = await correctOption(db, st.question.aq_id);
  const idempotency = key();
  const early = await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, opt, idempotency);
  expect(early.rejected).toBe('reading');
  expect(early.correct).toBe(0);
  expect(early.wrong).toBe(0);
  expect(early.remaining_ms).toBe(90000);
  await advance(db, 2999);
  expect((await rpc(db, p, 'submit_answer', st.attempt_id, st.question.aq_id, opt, idempotency)).rejected).toBe('reading');
  await advance(db,1);
  st = await rpc(db,p,'submit_answer',st.attempt_id,st.question.aq_id,opt,idempotency);
  expect(st.correct).toBe(1);
  expect(st.remaining_ms).toBe(88000);
  st = await rpc(db,p,'attempt_state',st.attempt_id);
  expect(st.question.seq).toBe(2);
  st = await answerAndNext(db,p,st,false,3000);
  expect(st.question.seq).toBe(3);
  expect(st.question.cycle).toBe(2);
  st = await answerAndNext(db,p,st,true,3000);
  expect(st.status).toBe('finished');
  expect(st.end_reason).toBe('question_cap');
  expect(st.correct+st.wrong).toBe(3);
  expect((await sql(db,'select count(*)::int n from attempt_questions where attempt_id=$1',[st.attempt_id]))[0].n).toBe(3);
});

test('timeout at last question finishes, invalid timing and unreachable target rejected, reward preserved', async () => {
  const {teacher,comp,p} = await scenario({initial_time_s:90,min_read_s:2,question_limit_s:4,max_questions:1,reward_correct:1});
  const st = await begin(db,p,comp.id);
  await advance(db,4000);
  const end = await rpc(db,p,'attempt_state',st.attempt_id);
  expect(end.end_reason).toBe('question_cap');
  expect(end.wrong).toBe(1);
  const cfg = await rpc(db,p,'competition_info',comp.id);
  expect(cfg.rules.settings.reward_correct).toBe(1);
  await expect(rpc(db,teacher,'normalize_settings','time_challenge',{min_read_s:5,question_limit_s:5})).rejects.toThrow(/Minimální/);
  await expect(rpc(db,teacher,'normalize_settings','survive',{max_questions:5,target_correct:6})).rejects.toThrow(/Maximum/);
  await expect(rpc(db,teacher,'normalize_settings','time_challenge',{max_questions:1,reward_correct:2})).rejects.toThrow(/Maximum/);
});

test('accuracy ranking uses best percentage attempt, keeps original order and access rules', async () => {
  const {teacher,comp,p} = await scenario({initial_time_s:90,feedback_ms:0,max_questions:4});
  const second = await createUser(db,true);
  await rpc(db,second,'join_competition',comp.pin,'Druhý',null);
  let s = await begin(db,p,comp.id);
  for (const ok of [true,true,true,false]) s = await answerAndNext(db,p,s,ok);
  s = await begin(db,second,comp.id);
  s = await answerAndNext(db,second,s,true);
  await advance(db,91000);
  await rpc(db,second,'attempt_state',s.attempt_id);
  expect((await rpc(db,teacher,'leaderboard',comp.id)).rows[0].nickname).toBe('První');
  const rank = await rpc(db,teacher,'accuracy_leaderboard',comp.id);
  expect(rank.rows.map((r:any)=>[r.nickname,r.accuracy,r.place])).toEqual([['Druhý',100,1],['První',75,2]]);
  expect((await rpc(db,p,'accuracy_leaderboard',comp.id)).visible).toBe(false);
  const outsider = await createUser(db,true);
  await expect(rpc(db,outsider,'accuracy_leaderboard',comp.id)).rejects.toThrow();
  await expect(rpc(db,p,'_accuracy_rows',comp.id)).rejects.toThrow();
  await expect(rpc(db,p,'question_stats_filtered',comp.id,null)).rejects.toThrow();
  await expect(rpc(db,p,'create_review_competition',comp.id,[],null)).rejects.toThrow();
});

test('filtered frequencies, original choices, review creates draft only from errors and current active questions', async () => {
  const {teacher,comp,p} = await scenario({initial_time_s:90,feedback_ms:0,max_questions:3,question_limit_s:4,reward_correct:1});
  const second = await createUser(db,true);
  await rpc(db,second,'join_competition',comp.pin,'Druhý',null);
  let s = await begin(db,p,comp.id);
  s = await answerAndNext(db,p,s,false);
  s = await answerAndNext(db,p,s,true);
  await advance(db,4000);
  await rpc(db,p,'attempt_state',s.attempt_id);
  s = await begin(db,second,comp.id);
  for (const ok of [true,true,true]) s = await answerAndNext(db,second,s,ok);
  const firstPlayer = (await sql(db,'select id from competition_players where competition_id=$1 and user_id=$2',[comp.id,p.id]))[0].id;
  const stats = await rpcRows(db,teacher,'question_stats_filtered',comp.id,firstPlayer);
  const bad = stats.filter((r:any)=>Number(r.wrong)+Number(r.timeouts)>0);
  expect(bad).toHaveLength(2);
  const wrong = bad.find((q:any)=>Number(q.wrong)===1);
  expect(Object.values(wrong.option_counts).reduce((a:number,o:any)=>a+Number(o.count),0)).toBe(1);
  expect(wrong.option_counts.A.count).toBe(0);
  const timeout = bad.find((q:any)=>Number(q.timeouts)===1);
  expect(Object.values(timeout.option_counts).reduce((a:number,o:any)=>a+Number(o.count),0)).toBe(0);
  const all = await rpcRows(db,teacher,'question_stats_filtered',comp.id,null);
  expect(all.find((q:any)=>q.cq_id===wrong.cq_id).option_counts.A.count).toBe(1);
  const review = await rpc(db,teacher,'create_review_competition',comp.id,stats.map((q:any)=>q.cq_id),firstPlayer);
  expect(review.question_count).toBe(2);
  const [draft] = await sql(db,'select status, pin, snapshot from competitions where id=$1',[review.competition_id]);
  expect(draft).toMatchObject({status:'draft',pin:null,snapshot:null});
  const quiz = await rpc(db,teacher,'quiz_config',review.quiz_id);
  expect(quiz.include_ids).toHaveLength(2);
  expect(quiz.settings.reward_correct).toBeUndefined();
  expect((await rpc(db,teacher,'publish_competition',review.competition_id)).question_count).toBe(2);
});
