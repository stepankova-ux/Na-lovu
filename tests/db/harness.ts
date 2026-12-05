/**
 * Testovací prostředí: skutečný PostgreSQL (PGlite) s minimální náhradou
 * Supabase (schéma auth, role anon/authenticated/service_role, JWT claims, storage).
 * Spouští všechny migrace ze supabase/migrations v pořadí.
 * Čas je řízený: public.app_now() se v testech nahrazuje hodinami v tabulce.
 */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const MIGRATIONS = join(__dirname, '../../supabase/migrations');

const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (
  id uuid primary key,
  email text,
  is_anonymous boolean not null default false,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
`;

const AUTH_FUNCS = `
create or replace function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant execute on function auth.jwt() to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
create function storage.extension(name text) returns text language sql immutable as $$ select reverse(split_part(reverse(name), '.', 1)) $$;
`;

const CLOCK = `
create table public._test_clock (id int primary key, t timestamptz);
insert into public._test_clock values (1, '2026-01-01T08:00:00Z');
create or replace function public.app_now() returns timestamptz language sql volatile as $$
  select t from public._test_clock where id = 1 $$;
grant select on public._test_clock to authenticated, anon, service_role;
`;

export type Db = PGlite;

export interface User {
  id: string;
  anonymous: boolean;
}

export async function createDb(opts: { realClock?: boolean } = {}): Promise<Db> {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(SUPABASE_STUB);
  await db.exec(AUTH_FUNCS);
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
    try {
      await db.exec(sql);
    } catch (e) {
      throw new Error(`Migrace ${f} selhala: ${(e as Error).message}`);
    }
  }
  if (!opts.realClock) await db.exec(CLOCK);
  return db;
}

export async function setClock(db: Db, iso: string) {
  await db.exec('reset role');
  await db.query('update public._test_clock set t = $1 where id = 1', [iso]);
}

export async function advance(db: Db, ms: number) {
  await db.exec('reset role');
  await db.query("update public._test_clock set t = t + make_interval(secs => $1::double precision / 1000) where id = 1", [ms]);
}

export async function createUser(db: Db, anonymous = false, email?: string): Promise<User> {
  const id = randomUUID();
  await db.exec('reset role');
  await db.query('insert into auth.users (id, email, is_anonymous) values ($1, $2, $3)', [
    id,
    anonymous ? null : (email ?? `${id.slice(0, 8)}@skola.cz`),
    anonymous,
  ]);
  return { id, anonymous };
}

async function as(db: Db, user: User | null) {
  await db.exec('reset role');
  if (!user) {
    await db.exec(`set role anon; select set_config('request.jwt.claims', '', false);`);
    return;
  }
  const claims = JSON.stringify({ sub: user.id, role: 'authenticated', is_anonymous: user.anonymous });
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
  await db.exec('set role authenticated');
}

/** Zavolá funkci jako daný uživatel; vrací hodnotu první buňky. */
export async function rpc<T = any>(db: Db, user: User | null, fn: string, ...args: unknown[]): Promise<T> {
  await as(db, user);
  const params = args.map((_, i) => `$${i + 1}`).join(', ');
  try {
    const res = await db.query<{ r: T }>(`select public.${fn}(${params}) as r`, args.map(normalize));
    return res.rows[0]?.r as T;
  } finally {
    await db.exec('reset role');
  }
}

/** Funkce vracející tabulku. */
export async function rpcRows<T = any>(db: Db, user: User | null, fn: string, ...args: unknown[]): Promise<T[]> {
  await as(db, user);
  const params = args.map((_, i) => `$${i + 1}`).join(', ');
  try {
    const res = await db.query<T>(`select * from public.${fn}(${params})`, args.map(normalize));
    return res.rows;
  } finally {
    await db.exec('reset role');
  }
}

/** Libovolný SQL dotaz jako daný uživatel (pro testy RLS). */
export async function sqlAs<T = any>(db: Db, user: User | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await as(db, user);
  try {
    const res = await db.query<T>(sql, params.map(normalize));
    return res.rows;
  } finally {
    await db.exec('reset role');
  }
}

/** Dotaz jako superuživatel (kontrola stavu v testech). */
export async function sql<T = any>(db: Db, query: string, params: unknown[] = []): Promise<T[]> {
  await db.exec('reset role');
  return (await db.query<T>(query, params.map(normalize))).rows;
}

function normalize(v: unknown) {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return JSON.stringify(v);
  if (Array.isArray(v) && v.some((x) => x !== null && typeof x === 'object')) return JSON.stringify(v);
  return v;
}

export function key() {
  return randomUUID();
}

// ---------------------------------------------------------------------
// Pomocné scénáře
// ---------------------------------------------------------------------
export async function setupTeacherWithQuestions(db: Db, opts: { count?: number; cats?: number } = {}) {
  const teacher = await createUser(db, false);
  const count = opts.count ?? 12;
  const catCount = opts.cats ?? 2;
  const [subj] = await sqlAs(db, teacher, `insert into subjects (owner_id, name) values ($1, 'Test') returning id`, [teacher.id]);
  const cats: string[] = [];
  for (let i = 0; i < catCount; i++) {
    const [c] = await sqlAs(db, teacher,
      `insert into categories (owner_id, subject_id, name) values ($1, $2, $3) returning id`,
      [teacher.id, subj.id, `Okruh ${i + 1}`]);
    cats.push(c.id);
  }
  const questions: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = await rpc<string>(db, teacher, 'save_question', {
      custom_id: String(i + 1).padStart(3, '0'),
      text: `Otázka ${i + 1}`,
      options: [`Správně ${i + 1}`, `Špatně A${i + 1}`, `Špatně B${i + 1}`, `Špatně C${i + 1}`],
      correct: 'A',
      category_ids: [cats[i % catCount]],
    });
    questions.push(id);
  }
  return { teacher, subjectId: subj.id as string, cats, questions };
}

export async function createQuiz(db: Db, teacher: User, cfg: Record<string, unknown>) {
  return rpc<string>(db, teacher, 'save_quiz', { name: 'Kvíz', ...cfg });
}

export async function createCompetition(db: Db, teacher: User, quizId: string, extra: Record<string, unknown> = {}) {
  const cols = ['owner_id', 'quiz_id', 'name', ...Object.keys(extra)];
  const vals = [teacher.id, quizId, 'Soutěž', ...Object.values(extra)];
  const [c] = await sqlAs(db, teacher,
    `insert into competitions (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, vals);
  const pub = await rpc(db, teacher, 'publish_competition', c.id);
  const [row] = await sql(db, 'select pin, join_token from competitions where id = $1', [c.id]);
  return { id: c.id as string, pin: row.pin as string, token: row.join_token as string, publish: pub };
}

/** Správná odpověď aktuální otázky (pohled testu jako superuživatel). */
export async function correctOption(db: Db, aqId: string): Promise<string> {
  const [r] = await sql(db,
    `select cq.correct_option_id as id from attempt_questions aq join competition_questions cq on cq.id = aq.cq_id where aq.id = $1`, [aqId]);
  return r.id;
}

export async function wrongOption(db: Db, state: any): Promise<string> {
  const correct = await correctOption(db, state.question.aq_id);
  return state.question.options.find((o: any) => o.id !== correct).id;
}

/** Přeskočí odpočet a vrátí stav s první otázkou. */
export async function begin(db: Db, player: User, competitionId: string) {
  const st = await rpc(db, player, 'start_attempt', competitionId);
  await advance(db, 3000);
  return rpc(db, player, 'attempt_state', st.attempt_id);
}

export async function answer(db: Db, player: User, state: any, correct: boolean) {
  const opt = correct ? await correctOption(db, state.question.aq_id) : await wrongOption(db, state);
  return rpc(db, player, 'submit_answer', state.attempt_id, state.question.aq_id, opt, key());
}

/** Odpoví a počká na konec zpětné vazby; vrátí stav s další otázkou (nebo konec). */
export async function answerAndNext(db: Db, player: User, state: any, correct: boolean, thinkMs = 500) {
  await advance(db, thinkMs);
  const res = await answer(db, player, state, correct);
  if (res.status !== 'active') return res;
  await advance(db, res.feedback_ms);
  return rpc(db, player, 'attempt_state', state.attempt_id);
}
