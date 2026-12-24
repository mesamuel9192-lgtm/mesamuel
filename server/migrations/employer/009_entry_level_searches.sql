-- Jobs for new job seekers: Jooble searched for "dishwasher" only. Widen it to entry-level work across the categories
-- (each day continues where the last day's 100-request budget stopped, so every city gets every keyword).
-- Only if an admin has not changed the keywords since the seed.
UPDATE job_sources
   SET config = jsonb_set(config, '{keywords}',
         '["entry level", "no experience", "dishwasher", "warehouse associate", "delivery driver", "cashier", "housekeeper", "janitor"]'::jsonb)
 WHERE kind = 'authorized_api' AND identifier = 'jooble'
   AND (config->'keywords' IS NULL OR config->'keywords' = '["dishwasher"]'::jsonb);
