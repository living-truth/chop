alter table public.profiles add column if not exists health_shortcut_v int;
comment on column public.profiles.health_shortcut_v is 'Version of the Chop Health shortcut last seen on this person''s phone (sent as &v= by v3 and later). The app shows Update when it is older than the current one.';
