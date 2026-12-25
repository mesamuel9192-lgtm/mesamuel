-- Searches may cover up to 3,000 miles (the whole mainland US), not only 100. Results are still nearest first.
UPDATE settings SET value = jsonb_set(value, '{max_radius}', '3000'::jsonb), updated_at = now()
 WHERE key = 'map' AND coalesce((value->>'max_radius')::int, 0) < 3000;
