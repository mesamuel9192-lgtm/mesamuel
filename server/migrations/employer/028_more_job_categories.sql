-- More job categories and job types (Dec 2026): Healthcare & Medical, Construction & Skilled Trades, Automotive,
-- Manufacturing & Industrial, Beauty & Personal Care (new), Professional & Business Services (new), Food.
-- Existing categories keep their slug, so links, saved searches and jobs already sorted into them still work.
-- Names change only while they are still the original ones, and job types are only added (never replaced), so
-- edits made in Admin are kept. The two job APIs (Jooble, USAJOBS) get search words for the new job types.

-- Adds job types whose title the category does not have yet.
CREATE OR REPLACE FUNCTION pg_temp.add_types(cat text, types jsonb) RETURNS void LANGUAGE sql AS $$
  UPDATE job_categories c SET job_types = c.job_types || COALESCE((
    SELECT jsonb_agg(t ORDER BY i) FROM jsonb_array_elements(types) WITH ORDINALITY AS n(t, i)
     WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.job_types) o WHERE lower(o->>'title') = lower(t->>'title'))), '[]'::jsonb),
    updated_at = now()
  WHERE c.slug = cat;
$$;
-- Adds keywords (used to sort collected jobs into categories), keeping the order and skipping ones already there.
CREATE OR REPLACE FUNCTION pg_temp.add_keywords(cat text, words text[]) RETURNS void LANGUAGE sql AS $$
  UPDATE job_categories SET keywords = ARRAY(
    SELECT k FROM unnest(keywords || words) WITH ORDINALITY AS u(k, i) GROUP BY k ORDER BY min(i)), updated_at = now()
  WHERE slug = cat;
$$;

-- 1. Healthcare & Medical
UPDATE job_categories SET name = 'Healthcare & Medical' WHERE slug = 'healthcare-support' AND name = 'Healthcare Support';
SELECT pg_temp.add_types('healthcare-support', '[
  {"title": "Registered Nurse", "work": "Care for patients and give treatments and medicine", "search": "registered nurse"},
  {"title": "Dental Assistant", "work": "Help the dentist and prepare patients and tools", "search": "dental assistant"},
  {"title": "Medical Laboratory Technician", "work": "Run tests on blood and other samples", "search": "laboratory technician"},
  {"title": "Physical Therapist", "work": "Help patients move and recover after injury", "search": "physical therapist"},
  {"title": "Radiology Technician", "work": "Take X-rays and other medical images", "search": "radiolog"},
  {"title": "Emergency Medical Technician (EMT)", "work": "Give emergency care and transport patients", "search": "emt"}
]'::jsonb);
SELECT pg_temp.add_keywords('healthcare-support', ARRAY['emt','emergency medical technician','paramedic','physical therapist','physical therapy',
  'medical laboratory','laboratory technician','lab technician','radiology','x-ray technician','dental hygienist']);

-- 2. Construction & Skilled Trades
UPDATE job_categories SET name = 'Construction & Skilled Trades' WHERE slug = 'general-labor-construction' AND name = 'General Labor & Construction';
SELECT pg_temp.add_types('general-labor-construction', '[
  {"title": "Electrician", "work": "Install and repair wiring and electrical systems", "search": "electrician"},
  {"title": "Plumber", "work": "Install and repair pipes, fixtures and water systems", "search": "plumber"},
  {"title": "Welder", "work": "Join metal parts by welding", "search": "welder"},
  {"title": "HVAC Technician", "work": "Install and repair heating and air conditioning", "search": "hvac"},
  {"title": "Mason", "work": "Build with brick, block, stone and concrete", "search": "mason"},
  {"title": "Construction Equipment Operator", "work": "Run excavators, loaders and other heavy machines", "search": "equipment operator"},
  {"title": "Roofing Technician", "work": "Install and repair roofs", "search": "roof"},
  {"title": "Auto Mechanic", "work": "Find and fix problems in cars and trucks", "search": "mechanic"}
]'::jsonb);
SELECT pg_temp.add_keywords('general-labor-construction', ARRAY['hvac technician','roofing','equipment operator','heavy equipment operator',
  'excavator','bricklayer','journeyman','skilled trades','sheet metal']);

-- 4. Automotive (with the transport jobs the list asked for)
SELECT pg_temp.add_types('automotive-car-services', '[
  {"title": "Diesel Mechanic", "work": "Repair diesel engines in trucks and buses", "search": "diesel"},
  {"title": "Aircraft Mechanic", "work": "Inspect and repair airplanes and helicopters", "search": "aircraft"},
  {"title": "Heavy Equipment Mechanic", "work": "Repair bulldozers, cranes and other heavy machines", "search": "heavy equipment mechanic"},
  {"title": "Commercial Truck Driver (CDL)", "work": "Drive trucks that need a commercial licence", "search": "cdl"},
  {"title": "Automotive Electrician", "work": "Fix wiring and electronics in vehicles", "search": "automotive electrician"},
  {"title": "Forklift Technician", "work": "Service and repair forklifts", "search": "forklift technician"}
]'::jsonb);
SELECT pg_temp.add_keywords('automotive-car-services', ARRAY['aircraft mechanic','aircraft maintenance','aviation maintenance','a&p mechanic',
  'heavy equipment mechanic','fleet mechanic','automotive electrician','forklift technician','truck mechanic']);

-- 5. Manufacturing & Industrial
UPDATE job_categories SET name = 'Manufacturing & Industrial' WHERE slug = 'manufacturing-production' AND name = 'Manufacturing & Production';
SELECT pg_temp.add_types('manufacturing-production', '[
  {"title": "CNC Machine Operator", "work": "Set up and run computer-controlled machines", "search": "cnc"},
  {"title": "Machinist", "work": "Make metal parts with lathes and mills", "search": "machinist"},
  {"title": "Industrial Electrician", "work": "Keep factory electrical systems working", "search": "industrial electrician"},
  {"title": "Quality Control Technician", "work": "Check products meet the standard", "search": "quality"},
  {"title": "Production Technician", "work": "Run and adjust production lines", "search": "production technician"},
  {"title": "Robotics Technician", "work": "Set up and repair robots and automated lines", "search": "robotics"},
  {"title": "Industrial Mechanic", "work": "Repair factory machines and equipment", "search": "industrial mechanic"}
]'::jsonb);
SELECT pg_temp.add_keywords('manufacturing-production', ARRAY['industrial electrician','quality control','quality technician','production technician',
  'robotics','automation technician','industrial mechanic','millwright','maintenance technician']);

-- 6. Beauty & Personal Care (new). Hair, nail and skin care move here from Personal & Community Services.
INSERT INTO job_categories (slug, name, sort, care_categories, keywords, job_types) VALUES
  ('beauty-personal-care', 'Beauty & Personal Care', 155, '{}',
   '{hair stylist,hairstylist,stylist,hairdresser,cosmetologist,barber,nail technician,manicurist,esthetician,massage therapist,massage,makeup artist,lash technician,salon,spa,beauty}',
   '[{"title": "Licensed Hair Stylist", "work": "Cut, colour and style hair", "search": "stylist"},
     {"title": "Barber", "work": "Cut hair and trim beards", "search": "barber"},
     {"title": "Nail Technician", "work": "Do manicures, pedicures and nail art", "search": "nail"},
     {"title": "Esthetician", "work": "Give facials and skin treatments", "search": "esthetician"},
     {"title": "Massage Therapist", "work": "Give therapeutic massage", "search": "massage"},
     {"title": "Makeup Artist", "work": "Apply makeup for clients and events", "search": "makeup"}]'::jsonb)
ON CONFLICT (slug) DO NOTHING;
UPDATE job_categories SET
  keywords = ARRAY(SELECT k FROM unnest(keywords) k WHERE k NOT IN ('barber','hairstylist','cosmetologist','nail technician','esthetician')),
  job_types = COALESCE((SELECT jsonb_agg(t) FROM jsonb_array_elements(job_types) t WHERE t->>'title' NOT IN ('Hair Stylist','Barber','Nail Technician')), '[]'::jsonb),
  updated_at = now()
WHERE slug = 'personal-community-services';

-- 7. Professional & Business Services (new). Bookkeeping moves here from Office & Administrative.
INSERT INTO job_categories (slug, name, sort, care_categories, keywords, job_types) VALUES
  ('professional-business-services', 'Professional & Business Services', 125, '{}',
   '{accountant,accounting,cpa,auditor,bookkeeper,bookkeeping,paralegal,legal assistant,human resources,hr specialist,hr generalist,recruiter,project manager,marketing,digital marketing,marketing specialist,graphic designer,designer,financial analyst,finance,tax preparer}',
   '[{"title": "Accountant", "work": "Prepare and check financial records and taxes", "search": "accountant"},
     {"title": "Bookkeeper", "work": "Record payments, bills and payroll", "search": "bookkeep"},
     {"title": "Paralegal", "work": "Help lawyers prepare cases and documents", "search": "paralegal"},
     {"title": "Human Resources Specialist", "work": "Hire people and look after staff matters", "search": "human resources"},
     {"title": "Project Manager", "work": "Plan projects and keep them on time", "search": "project manager"},
     {"title": "Digital Marketing Specialist", "work": "Run online ads, social media and email campaigns", "search": "marketing"},
     {"title": "Graphic Designer", "work": "Design logos, ads and other graphics", "search": "graphic designer"},
     {"title": "Financial Analyst", "work": "Study numbers to guide business decisions", "search": "financial analyst"}]'::jsonb)
ON CONFLICT (slug) DO NOTHING;
UPDATE job_categories SET
  keywords = ARRAY(SELECT k FROM unnest(keywords) k WHERE k <> 'bookkeeper'),
  job_types = COALESCE((SELECT jsonb_agg(t) FROM jsonb_array_elements(job_types) t WHERE t->>'title' <> 'Bookkeeper'), '[]'::jsonb),
  updated_at = now()
WHERE slug = 'office-administrative';

-- 8. Food (in Restaurant & Food Service)
SELECT pg_temp.add_types('restaurant-food-service', '[
  {"title": "Professional Chef", "work": "Plan menus and lead the kitchen", "search": "chef"},
  {"title": "Sous Chef", "work": "Run the kitchen with the head chef", "search": "sous chef"},
  {"title": "Baker", "work": "Bake bread, cakes and pastries", "search": "baker"},
  {"title": "Pastry Chef", "work": "Make desserts and pastries", "search": "pastry"},
  {"title": "Restaurant Manager", "work": "Run the restaurant, staff and service", "search": "restaurant manager"},
  {"title": "Food Safety Specialist", "work": "Check food is handled and stored safely", "search": "food safety"}
]'::jsonb);
SELECT pg_temp.add_keywords('restaurant-food-service', ARRAY['sous chef','pastry chef','pastry','restaurant manager','kitchen manager','food safety']);

-- Search words for the two job APIs, so they find jobs of the new types. Only added; words set in Admin are kept.
UPDATE job_sources SET config = jsonb_set(config, '{keywords}', to_jsonb(ARRAY(
  SELECT k FROM unnest(ARRAY(SELECT jsonb_array_elements_text(COALESCE(config->'keywords', '[]'::jsonb))) || ARRAY[
    'registered nurse','pharmacy technician','dental assistant','medical technologist','physical therapist','diagnostic radiologic technologist',
    'emergency medical technician','electrician','plumber','welder','air conditioning equipment mechanic','carpenter','masonry worker',
    'heavy mobile equipment operator','painter','roofer','heavy mobile equipment mechanic','aircraft mechanic','machinist',
    'industrial equipment mechanic','accountant','paralegal specialist','human resources specialist','financial analyst',
    'visual information specialist','barber']) WITH ORDINALITY AS u(k, i) GROUP BY k ORDER BY min(i)))), updated_at = now()
WHERE kind = 'authorized_api' AND identifier = 'usajobs';

UPDATE job_sources SET config = jsonb_set(config, '{keywords}', to_jsonb(ARRAY(
  SELECT k FROM unnest(ARRAY(SELECT jsonb_array_elements_text(COALESCE(config->'keywords', '[]'::jsonb))) || ARRAY[
    'registered nurse','medical assistant','electrician','plumber','hvac technician','welder','diesel mechanic','cnc machinist',
    'hair stylist','accountant','chef']) WITH ORDINALITY AS u(k, i) GROUP BY k ORDER BY min(i)))), updated_at = now()
WHERE kind = 'authorized_api' AND identifier = 'jooble';
