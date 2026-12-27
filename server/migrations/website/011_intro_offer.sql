-- Free introductory period (Website project settings). Everything is free until free_until. It only shows a message:
-- no paid feature exists or can be switched on here, nobody is ever charged automatically, and job seeker features
-- stay free after the period. The Super Admin changes the date, the notice period and the planned employer price.
INSERT INTO settings (key, value) VALUES ('intro_offer', '{"enabled":true,"free_until":"2027-12-31","notice_days":30,"future_employer_monthly_usd":null,"future_plan_note":"Optional paid tools for employers may be offered later."}')
ON CONFLICT (key) DO NOTHING;
