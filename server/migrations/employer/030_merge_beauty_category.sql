-- Merge "Beauty & Personal Care" (added in 028) into "Personal & Community Services", which keeps its slug
-- (personal-community-services) so existing links, saved choices, alerts and jobs keep working. The merged category is
-- called "Beauty & Personal Care" and has the job types and keywords of both. Everything that pointed to
-- beauty-personal-care is moved over, then that category is removed.
UPDATE job_categories p SET
  name = CASE WHEN p.name = 'Personal & Community Services' THEN 'Beauty & Personal Care' ELSE p.name END,
  job_types = COALESCE((
    SELECT jsonb_agg(t ORDER BY i) FROM (
      SELECT DISTINCT ON (lower(t->>'title')) t, i FROM (
        SELECT t, i FROM job_categories b, jsonb_array_elements(b.job_types) WITH ORDINALITY AS n(t, i) WHERE b.slug = 'beauty-personal-care'
        UNION ALL
        SELECT t, 100 + i FROM jsonb_array_elements(p.job_types) WITH ORDINALITY AS n(t, i)
      ) all_types ORDER BY lower(t->>'title'), i
    ) d), p.job_types),
  keywords = ARRAY(SELECT k FROM unnest(p.keywords || COALESCE((SELECT keywords FROM job_categories WHERE slug = 'beauty-personal-care'), '{}'))
                   WITH ORDINALITY AS u(k, i) GROUP BY k ORDER BY min(i)),
  updated_at = now()
WHERE p.slug = 'personal-community-services';

UPDATE jobs SET category = 'personal-community-services' WHERE category = 'beauty-personal-care';
UPDATE employer_profiles SET job_categories = ARRAY(SELECT DISTINCT unnest(array_replace(job_categories, 'beauty-personal-care', 'personal-community-services')))
 WHERE 'beauty-personal-care' = ANY(job_categories);
UPDATE candidate_alerts SET job_category = 'personal-community-services' WHERE job_category = 'beauty-personal-care';
DELETE FROM job_categories WHERE slug = 'beauty-personal-care';
