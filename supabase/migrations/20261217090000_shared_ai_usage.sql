create table if not exists public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  n int not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
comment on table public.ai_usage is 'Per-user daily count of messages read by the app''s shared free AI (DEFAULT_GEMINI_KEY). Server-only; no client policies.';
