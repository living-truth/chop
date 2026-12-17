alter table public.health_days
  add column if not exists in_k numeric,
  add column if not exists in_p numeric,
  add column if not exists in_c numeric,
  add column if not exists in_f numeric,
  add column if not exists cycle_flow text;
comment on column public.health_days.in_k is 'Calories other apps saved to Apple Health that day (Chop''s own writes subtracted).';
comment on column public.health_days.cycle_flow is 'Menstrual flow recorded in Apple Health that day (light, medium, heavy, unspecified, none).';
comment on column public.health_days.weight_kg is 'Weight from Apple Health that day (scales and other apps; Chop''s own weigh-ins excluded).';
