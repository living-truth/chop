alter table public.profiles add column if not exists health_extras_at timestamptz;
comment on column public.profiles.health_extras_at is 'Last time the Chop Health Extras shortcut sent data (weight, other apps food, cycle). The app chains Extras after Chop Health once this is set.';
