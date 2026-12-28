-- "Beauty & Personal Care" merged into personal-community-services (Employer project, 030): move job seekers' choices.
UPDATE caregiver_profiles SET job_categories = ARRAY(SELECT DISTINCT unnest(array_replace(job_categories, 'beauty-personal-care', 'personal-community-services')))
 WHERE 'beauty-personal-care' = ANY(job_categories);
UPDATE job_alerts SET job_category = 'personal-community-services' WHERE job_category = 'beauty-personal-care';
