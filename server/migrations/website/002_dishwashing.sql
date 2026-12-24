-- New job type: Dishwasher / Dish cleaner (restaurants, kitchens, catering, homes).
INSERT INTO care_categories (slug, name, sort_order) VALUES ('dishwashing', 'Dishwasher / Dish cleaner', 7)
ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, active = true;
