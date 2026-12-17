alter table public.foods add column if not exists recipe jsonb;
comment on column public.foods.recipe is 'Batch-cooked dish: {cooked_g, pot_gross_g, pot_tare_g, ingredients:[{foodId,name,grams,qty,k,p,c,f}], totals, made}. The food''s per-100 g rate = totals / cooked_g.';
