alter table public.profiles add column if not exists health_read jsonb not null default '{}'::jsonb;
comment on column public.profiles.health_read is 'What the Chop Health shortcut reads from Apple Health: {"weight":bool,"food":bool,"cycle":bool}. Weight and food default on (read only once data exists), cycle is opt-in.';
