-- =====================================================================
-- NA LOVU – základní schéma
-- Všechny časy jsou timestamptz (UTC). Interní identifikátory jsou UUID,
-- vlastní textová ID (např. "001") jsou uložena odděleně.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Serverový čas. V testech se tato funkce nahrazuje řízenými hodinami.
create or replace function public.app_now()
returns timestamptz
language sql volatile
as $$ select clock_timestamp() $$;

-- Je volající přihlášený učitel (ne anonymní hráč)?
create or replace function public.is_teacher()
returns boolean
language sql stable
as $$
  select auth.uid() is not null
     and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
$$;

create or replace function public._touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------
-- Profily učitelů
-- ---------------------------------------------------------------------
create table public.profiles (
  id              uuid primary key references auth.users(id) on delete cascade,
  display_name    text not null default '' check (char_length(display_name) <= 120),
  retention_days  integer not null default 365 check (retention_days between 30 and 3650),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create trigger profiles_touch before update on public.profiles
  for each row execute function public._touch_updated_at();

create or replace function public._handle_new_user()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(new.is_anonymous, false) = false then
    insert into public.profiles (id, display_name)
    values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(coalesce(new.email, ''), '@', 1)))
    on conflict (id) do nothing;
  end if;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public._handle_new_user();

-- ---------------------------------------------------------------------
-- Předměty, hierarchické okruhy, štítky
-- ---------------------------------------------------------------------
create table public.subjects (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 200),
  created_at  timestamptz not null default now(),
  unique (owner_id, name),
  unique (id, owner_id)
);

create table public.categories (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  subject_id  uuid not null,
  parent_id   uuid,
  name        text not null check (char_length(btrim(name)) between 1 and 200),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (subject_id, owner_id) references public.subjects(id, owner_id) on delete cascade,
  foreign key (parent_id, owner_id) references public.categories(id, owner_id) on delete cascade,
  check (parent_id is distinct from id)
);
create unique index categories_unique_name on public.categories (subject_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index categories_owner on public.categories (owner_id);
create index categories_parent on public.categories (parent_id);

create table public.tags (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 100),
  created_at  timestamptz not null default now(),
  unique (id, owner_id)
);
create unique index tags_unique_name on public.tags (owner_id, lower(name));

-- ---------------------------------------------------------------------
-- Otázky
-- ---------------------------------------------------------------------
create table public.questions (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  custom_id    text check (custom_id is null or char_length(custom_id) between 1 and 64),
  subject_id   uuid,
  subcategory  text check (subcategory is null or char_length(subcategory) <= 200),
  text         text not null check (char_length(btrim(text)) between 1 and 5000),
  difficulty   smallint check (difficulty between 1 and 5),
  grade        text check (grade is null or char_length(grade) <= 50),
  explanation  text check (explanation is null or char_length(explanation) <= 5000),
  image_path   text check (image_path is null or char_length(image_path) <= 500),
  status       text not null default 'active' check (status in ('active', 'archived')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (subject_id, owner_id) references public.subjects(id, owner_id) on delete set null (subject_id)
);
create unique index questions_custom_id on public.questions (owner_id, custom_id) where custom_id is not null;
create index questions_owner_status on public.questions (owner_id, status);
create index questions_subject on public.questions (subject_id);
create index questions_grade on public.questions (owner_id, grade);
create index questions_difficulty on public.questions (owner_id, difficulty);
create trigger questions_touch before update on public.questions
  for each row execute function public._touch_updated_at();

create table public.question_options (
  id           uuid primary key default gen_random_uuid(),
  question_id  uuid not null references public.questions(id) on delete cascade,
  letter       char(1) not null check (letter in ('A', 'B', 'C', 'D')),
  text         text not null check (char_length(btrim(text)) between 1 and 1000),
  is_correct   boolean not null default false,
  unique (question_id, letter)
);
create unique index question_options_one_correct on public.question_options (question_id) where is_correct;

create table public.question_categories (
  question_id  uuid not null,
  category_id  uuid not null,
  owner_id     uuid not null,
  primary key (question_id, category_id),
  foreign key (question_id, owner_id) references public.questions(id, owner_id) on delete cascade,
  foreign key (category_id, owner_id) references public.categories(id, owner_id) on delete cascade
);
create index question_categories_cat on public.question_categories (category_id);

create table public.question_tags (
  question_id  uuid not null,
  tag_id       uuid not null,
  owner_id     uuid not null,
  primary key (question_id, tag_id),
  foreign key (question_id, owner_id) references public.questions(id, owner_id) on delete cascade,
  foreign key (tag_id, owner_id) references public.tags(id, owner_id) on delete cascade
);
create index question_tags_tag on public.question_tags (tag_id);

-- ---------------------------------------------------------------------
-- Vzhled a kvízy
-- ---------------------------------------------------------------------
create table public.quiz_themes (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 200),
  config      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index quiz_themes_owner on public.quiz_themes (owner_id);
create trigger quiz_themes_touch before update on public.quiz_themes
  for each row execute function public._touch_updated_at();

create table public.quizzes (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references auth.users(id) on delete cascade,
  name             text not null check (char_length(btrim(name)) between 1 and 200),
  description      text not null default '' check (char_length(description) <= 5000),
  mode             text not null default 'time_challenge' check (mode in ('time_challenge', 'survive')),
  draw_mode        text not null default 'random' check (draw_mode in ('random', 'balanced', 'weighted')),
  order_mode       text not null default 'individual' check (order_mode in ('individual', 'shared')),
  shuffle_options  boolean not null default true,
  on_exhaust       text not null default 'end' check (on_exhaust in ('end', 'cycle')),
  subject_id       uuid,
  filters          jsonb not null default '{}'::jsonb,     -- {grades:[], difficulties:[], tag_ids:[]}
  include_ids      uuid[] not null default '{}',
  exclude_ids      uuid[] not null default '{}',
  settings         jsonb not null default '{}'::jsonb,     -- časomíra, viz public._default_settings
  theme            jsonb not null default '{}'::jsonb,
  status           text not null default 'active' check (status in ('active', 'archived')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (subject_id, owner_id) references public.subjects(id, owner_id) on delete set null (subject_id)
);
create index quizzes_owner on public.quizzes (owner_id, status);
create trigger quizzes_touch before update on public.quizzes
  for each row execute function public._touch_updated_at();

create table public.quiz_categories (
  quiz_id      uuid not null,
  category_id  uuid not null,
  owner_id     uuid not null,
  weight       numeric(6,2) not null default 0 check (weight between 0 and 100),
  primary key (quiz_id, category_id),
  foreign key (quiz_id, owner_id) references public.quizzes(id, owner_id) on delete cascade,
  foreign key (category_id, owner_id) references public.categories(id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------
-- Soutěže
-- ---------------------------------------------------------------------
create table public.competitions (
  id                   uuid primary key default gen_random_uuid(),
  owner_id             uuid not null references auth.users(id) on delete cascade,
  quiz_id              uuid,
  custom_id            text check (custom_id is null or char_length(custom_id) <= 64),
  name                 text not null check (char_length(btrim(name)) between 1 and 200),
  class_label          text not null default '' check (char_length(class_label) <= 100),
  status               text not null default 'draft' check (status in ('draft', 'published', 'ended', 'archived')),
  start_mode           text not null default 'self' check (start_mode in ('self', 'live')),
  live_state           text check (live_state in ('lobby', 'started')),
  live_start_at        timestamptz,
  attempts_limit       integer check (attempts_limit is null or attempts_limit >= 1),
  visibility           text not null default 'after_close' check (visibility in ('immediate', 'after_close', 'teacher_only')),
  results_published    boolean not null default false,
  show_review          boolean not null default true,
  require_access_code  boolean not null default false,
  opens_at             timestamptz,
  closes_at            timestamptz,
  pin                  text check (pin is null or pin ~ '^[0-9]{6}$'),
  join_token           text unique,
  shared_seed          text,
  snapshot             jsonb,
  is_test              boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  published_at         timestamptz,
  ended_at             timestamptz,
  unique (id, owner_id),
  foreign key (quiz_id, owner_id) references public.quizzes(id, owner_id) on delete set null (quiz_id),
  check (closes_at is null or opens_at is null or closes_at > opens_at)
);
create unique index competitions_active_pin on public.competitions (pin) where status = 'published' and pin is not null;
create index competitions_owner on public.competitions (owner_id, status);
create trigger competitions_touch before update on public.competitions
  for each row execute function public._touch_updated_at();

-- Neměnný snapshot otázek včetně klíčů. Nikdy se nevydává hráčům přímo.
create table public.competition_questions (
  id                  uuid primary key default gen_random_uuid(),
  competition_id      uuid not null references public.competitions(id) on delete cascade,
  source_question_id  uuid,          -- záměrně bez FK: snapshot přežije smazání zdroje
  custom_id           text,
  seq                 integer not null,
  text                text not null,
  explanation         text,
  image_path          text,
  options             jsonb not null,   -- [{id, letter, text}] v původním pořadí A–D
  correct_option_id   uuid not null,
  category_ids        uuid[] not null default '{}',
  unique (competition_id, seq)
);
create index competition_questions_comp on public.competition_questions (competition_id);

-- Předpočítané cykly pro společnou posloupnost (stejná pro všechny hráče).
create table public.competition_cycles (
  competition_id  uuid not null references public.competitions(id) on delete cascade,
  cycle           integer not null,
  plan            jsonb not null,
  primary key (competition_id, cycle)
);

create table public.competition_access_codes (
  id              uuid primary key default gen_random_uuid(),
  competition_id  uuid not null references public.competitions(id) on delete cascade,
  label           text not null check (char_length(btrim(label)) between 1 and 60),
  code_hash       text not null,
  created_at      timestamptz not null default now(),
  unique (competition_id, code_hash)
);

create table public.competition_players (
  id              uuid primary key default gen_random_uuid(),
  competition_id  uuid not null references public.competitions(id) on delete cascade,
  user_id         uuid references auth.users(id) on delete set null,
  nickname        text not null check (char_length(nickname) between 1 and 30),
  access_code_id  uuid unique references public.competition_access_codes(id) on delete set null,
  ready           boolean not null default false,
  removed         boolean not null default false,
  extra_attempts  integer not null default 0 check (extra_attempts >= 0),
  joined_at       timestamptz not null default now(),
  last_seen_at    timestamptz
);
create unique index competition_players_user on public.competition_players (competition_id, user_id) where user_id is not null;
create index competition_players_comp on public.competition_players (competition_id);

-- ---------------------------------------------------------------------
-- Pokusy a herní průběh
-- ---------------------------------------------------------------------
create table public.attempts (
  id               uuid primary key default gen_random_uuid(),
  competition_id   uuid not null references public.competitions(id) on delete cascade,
  player_id        uuid not null references public.competition_players(id) on delete cascade,
  attempt_no       integer not null,
  status           text not null default 'active' check (status in ('active', 'finished', 'interrupted')),
  started_at       timestamptz not null,          -- konec odpočtu 3–2–1
  deadline_at      timestamptz not null,          -- absolutní termín vypršení (mění se bonusy/tresty)
  real_limit_at    timestamptz,                   -- limit skutečné délky
  ended_at         timestamptz,
  end_reason       text check (end_reason in ('time_up', 'real_limit', 'exhausted', 'target_reached', 'teacher_ended')),
  correct          integer not null default 0,
  wrong            integer not null default 0,
  unanswered       integer not null default 0,
  bonus_ms         bigint not null default 0,
  penalty_ms       bigint not null default 0,
  real_time_ms     bigint,
  success          boolean,
  eligible         boolean not null default false,
  abandoned        boolean not null default false,
  cycle            integer not null default 0,
  plan             jsonb,
  plan_pos         integer not null default 0,
  seq              integer not null default 0,
  last_cq_id       uuid,
  current_aq_id    uuid,
  last_seen_at     timestamptz,
  created_at       timestamptz not null default now(),
  unique (player_id, attempt_no)
);
create unique index attempts_one_active on public.attempts (player_id) where status = 'active';
create index attempts_comp on public.attempts (competition_id, status);
create index attempts_active_deadline on public.attempts (deadline_at) where status = 'active';

create table public.attempt_questions (
  id                    uuid primary key default gen_random_uuid(),
  attempt_id            uuid not null references public.attempts(id) on delete cascade,
  seq                   integer not null,
  cycle                 integer not null,
  cq_id                 uuid not null references public.competition_questions(id) on delete cascade,
  category_id           uuid,          -- okruh, kterému byl výběr započten (režimy B/C)
  option_order          uuid[] not null,
  shown_at              timestamptz not null,
  question_deadline_at  timestamptz,
  status                text not null default 'pending' check (status in ('pending', 'correct', 'wrong', 'timeout', 'unanswered')),
  resolved_at           timestamptz,
  feedback_until        timestamptz,
  unique (attempt_id, seq)
);
create index attempt_questions_cq on public.attempt_questions (cq_id);

alter table public.attempts
  add constraint attempts_current_aq_fk foreign key (current_aq_id)
  references public.attempt_questions(id) on delete set null deferrable initially deferred;

create table public.attempt_answers (
  id               uuid primary key default gen_random_uuid(),
  attempt_id       uuid not null references public.attempts(id) on delete cascade,
  aq_id            uuid not null unique references public.attempt_questions(id) on delete cascade,
  option_id        uuid,
  is_correct       boolean not null,
  response_ms      integer,
  idempotency_key  text not null check (char_length(idempotency_key) between 1 and 100),
  created_at       timestamptz not null default now(),
  unique (attempt_id, idempotency_key)
);

create table public.time_transactions (
  id                   uuid primary key default gen_random_uuid(),
  attempt_id           uuid not null references public.attempts(id) on delete cascade,
  aq_id                uuid not null unique references public.attempt_questions(id) on delete cascade,
  reason               text not null check (reason in ('bonus', 'penalty', 'timeout_penalty', 'none')),
  delta_ms             integer not null,
  applied_delta_ms     integer not null,
  remaining_before_ms  bigint not null,
  remaining_after_ms   bigint not null,
  capped               boolean not null default false,
  created_at           timestamptz not null default now()
);
create index time_transactions_attempt on public.time_transactions (attempt_id);

-- Omezení frekvence (hádání PIN apod.)
create table public.rate_limits (
  bucket        text not null,
  subject       text not null,
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (bucket, subject, window_start)
);
