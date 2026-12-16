-- Food log, multi-user. Every row belongs to one account (auth.users).
-- All access goes through the food-log edge function, which checks who is calling;
-- RLS is on with no policies, so the public anon key can read nothing.

create table if not exists profiles (
  user_id uuid primary key references auth.users on delete cascade,
  display_name text,
  k numeric not null default 2500, p numeric not null default 150,
  c numeric not null default 300, f numeric not null default 70,
  ceiling numeric,                         -- optional upper bound above the goal
  height_cm numeric, age numeric, sex text,
  bone_share numeric not null default 0.188,
  calm_mode boolean not null default false, -- hide numbers on Today
  body_fat_pct numeric,                    -- optional; otherwise estimated from BMI, age and sex (Deurenberg 1991)
  tz text not null default 'Africa/Accra',
  created_at timestamptz not null default now()
);

create table if not exists foods (
  user_id uuid not null references auth.users on delete cascade,
  id text not null,
  name text not null,
  aliases text[] not null default '{}',
  basis text not null default 'g' check (basis in ('g','unit')),
  per numeric not null default 100,
  unit text, unit_grams numeric,
  k numeric not null default 0, p numeric not null default 0,
  c numeric not null default 0, f numeric not null default 0,
  bone_in boolean not null default false,
  source text, conf text not null default 'est',
  history jsonb not null default '[]',
  updated date not null default current_date,
  primary key (user_id, id)
);

-- Shared starter library copied into each new account.
create table if not exists starter_foods (
  id text primary key, name text not null, aliases text[] not null default '{}',
  basis text not null default 'g', per numeric not null default 100, unit text, unit_grams numeric,
  k numeric not null, p numeric not null, c numeric not null, f numeric not null,
  bone_in boolean not null default false, source text, conf text not null default 'db'
);

create table if not exists days (
  user_id uuid not null references auth.users on delete cascade,
  date date not null,
  weight_start numeric,
  closed boolean not null default false,
  entries jsonb not null default '[]',
  tk numeric, tp numeric, tc numeric, tf numeric,
  k numeric not null default 0, p numeric not null default 0,
  c numeric not null default 0, f numeric not null default 0,
  est_out numeric,                         -- estimated expenditure, filled when the day closes
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

create table if not exists health_days (
  user_id uuid not null references auth.users on delete cascade,
  date date not null,
  steps integer, active_kcal numeric, resting_kcal numeric, weight_kg numeric,
  source text, updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

create table if not exists activities (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  date date not null, type text not null, minutes numeric not null,
  intensity text, met numeric not null, source text not null default 'manual',
  ext_id text, note text, created_at timestamptz not null default now(),
  unique (user_id, ext_id)
);
create index if not exists activities_user_date on activities(user_id, date);

-- Personal access keys for connectors (Claude, ChatGPT, Gemini) and the iPhone Shortcuts. Only a hash is stored.
create table if not exists api_tokens (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  name text not null, token_hash text not null unique, prefix text not null,
  created_at timestamptz not null default now(), last_used_at timestamptz
);

-- Each person's AI chain for reading food and labels, tried in order. Keys are encrypted by the server.
create table if not exists ai_providers (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  position int not null default 0,
  provider text not null check (provider in ('gemini','openai','anthropic','openrouter')),
  model text not null,
  key_enc text not null, key_hint text,
  enabled boolean not null default true,
  last_error text, last_ok_at timestamptz
);

alter table profiles enable row level security;
alter table foods enable row level security;
alter table starter_foods enable row level security;
alter table days enable row level security;
alter table health_days enable row level security;
alter table activities enable row level security;
alter table api_tokens enable row level security;
alter table ai_providers enable row level security;
