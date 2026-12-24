-- The marketplace's 16 job categories (chosen by the site owner, 2026-12-24).
-- Existing categories are renamed in place: jobs.category follows (ON UPDATE CASCADE) and source settings are updated.
-- Collected listings are re-sorted afterwards with `python -m collector.main recategorize`.

-- 1. Renames (no-ops on a database that already has the new ids).
UPDATE job_categories SET slug = 'cleaning-janitorial'        WHERE slug = 'cleaning-housekeeping';
UPDATE job_categories SET slug = 'warehouse-distribution'     WHERE slug = 'warehouse-logistics';
UPDATE job_categories SET slug = 'retail-grocery'             WHERE slug = 'retail-customer-service';
UPDATE job_categories SET slug = 'general-labor-construction' WHERE slug = 'construction-trades';
UPDATE job_categories SET slug = 'manufacturing-production'   WHERE slug = 'manufacturing';
UPDATE job_categories SET slug = 'transportation-delivery'    WHERE slug = 'transportation';
UPDATE job_categories SET slug = 'healthcare-support'         WHERE slug = 'caregiving-healthcare';
UPDATE job_categories SET slug = 'security-building-services' WHERE slug = 'maintenance-repair';

UPDATE job_sources s SET config = jsonb_set(s.config, '{category}', to_jsonb(m.new_slug)), updated_at = now()
  FROM (VALUES ('cleaning-housekeeping', 'cleaning-janitorial'), ('warehouse-logistics', 'warehouse-distribution'),
               ('retail-customer-service', 'retail-grocery'), ('construction-trades', 'general-labor-construction'),
               ('manufacturing', 'manufacturing-production'), ('transportation', 'transportation-delivery'),
               ('caregiving-healthcare', 'healthcare-support'), ('maintenance-repair', 'security-building-services')) AS m(old_slug, new_slug)
 WHERE s.config->>'category' = m.old_slug;

-- 2. The 16 categories: names, order, keywords, and which care types (direct employer jobs) belong to each.
INSERT INTO job_categories (slug, name, sort, care_categories, keywords) VALUES
  ('restaurant-food-service', 'Restaurant & Food Service', 10, '{dishwashing}',
   '{dishwasher,dish washer,dishwashing,line cook,prep cook,cook,chef,kitchen,server,waiter,waitress,busser,hostess,barista,bartender,food service,restaurant,crew member,food runner,catering,baker,coffee,cafe,café,food prep,pizza,fast food,snack bar,cafeteria}'),
  ('cleaning-janitorial', 'Cleaning & Janitorial', 20, '{housekeeping}',
   '{cleaner,cleaning,janitor,janitorial,custodian,custodial,maid,housekeeper,housekeeping,environmental services,floor technician,carpet cleaner,window cleaner,laundry,porter}'),
  ('warehouse-distribution', 'Warehouse & Distribution', 30, '{}',
   '{warehouse,picker,packer,forklift,material handler,shipping,receiving,inventory,fulfillment,loader,unloader,distribution center,order selector,logistics,reach truck}'),
  ('retail-grocery', 'Retail & Grocery', 40, '{}',
   '{retail,sales associate,store associate,cashier,grocery,supermarket,stocker,merchandiser,store manager,shift lead,deli clerk,produce clerk,customer service,team member,sales floor}'),
  ('hotel-hospitality', 'Hotel & Hospitality', 50, '{}',
   '{hotel,hospitality,room attendant,guest services,guest service agent,front desk agent,bellhop,bellman,concierge,resort,banquet,night auditor,motel,casino,event staff,lodging}'),
  ('general-labor-construction', 'General Labor & Construction', 60, '{}',
   '{construction,laborer,general labor,carpenter,electrician,plumber,welder,hvac,roofer,painter,mason,drywall,concrete,apprentice,pipefitter,framer,demolition,heavy equipment}'),
  ('manufacturing-production', 'Manufacturing & Production', 70, '{}',
   '{manufacturing,production,assembler,assembly,machine operator,machinist,fabricator,quality inspector,cnc,production worker,line worker,packaging operator,plant worker}'),
  ('transportation-delivery', 'Transportation & Delivery', 80, '{}',
   '{driver,cdl,truck driver,delivery driver,courier,chauffeur,bus driver,dispatcher,van driver,route driver,motor vehicle operator,shuttle driver,delivery associate}'),
  ('healthcare-support', 'Healthcare Support', 90, '{senior-care,adult-care}',
   '{nursing assistant,cna,home health aide,caregiver,care giver,personal care aide,medical assistant,patient care,medical support assistant,phlebotomist,pharmacy technician,dental assistant,direct support professional,dsp,companion,senior care,elder care,sterile processing,health technician,practical nurse,lpn,nurse,nursing,registered nurse,physician,psychologist,therapist,technologist,pharmacist,dietitian,nutritionist,radiologic,respiratory,medical}'),
  ('childcare-education', 'Childcare & Education', 100, '{child-care,tutoring}',
   '{nanny,babysitter,childcare,child care,daycare,day care,preschool,teacher,teacher aide,teaching assistant,tutor,tutoring,paraprofessional,child development,youth program,camp counselor}'),
  ('security-building-services', 'Security & Building Services', 110, '{}',
   '{security officer,security guard,security specialist,doorman,building engineer,maintenance technician,maintenance worker,maintenance mechanic,facilities,building maintenance,handyman,locksmith,maintenance}'),
  ('office-administrative', 'Office & Administrative', 120, '{}',
   '{administrative,admin assistant,office,clerk,data entry,secretary,coordinator,bookkeeper,scheduler,office manager,executive assistant,receptionist,support assistant}'),
  ('automotive-car-services', 'Automotive & Car Services', 130, '{}',
   '{auto mechanic,automotive mechanic,vehicle mechanic,automotive,auto technician,heavy mobile equipment,car wash,detailer,auto detailer,tire technician,lube technician,oil change,service advisor,body shop,collision,diesel mechanic,valet,parking attendant}'),
  ('agriculture-outdoor', 'Agriculture & Outdoor Work', 140, '{}',
   '{farm,farmworker,farm worker,agricultural,agriculture,harvest,landscaper,landscaping,groundskeeper,lawn care,nursery worker,forestry,ranch,tree trimmer,gardener,park ranger,irrigation}'),
  ('personal-community-services', 'Personal & Community Services', 150, '{pet-care}',
   '{pet sitter,dog walker,pet groomer,groomer,kennel,animal care,barber,hairstylist,cosmetologist,nail technician,esthetician,community health worker,social services,case aide,peer support,recreation aide,recreation assistant,fitness instructor,fitness,personal assistant,social worker,veterinarian,veterinary,lifeguard,chaplain}'),
  ('waste-recycling', 'Waste Management & Recycling', 160, '{}',
   '{waste,recycling,sanitation worker,refuse,garbage,trash,waste collection,recycling sorter,landfill,hazardous waste,solid waste}')
ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, sort = EXCLUDED.sort, care_categories = EXCLUDED.care_categories,
  keywords = EXCLUDED.keywords, enabled = true, updated_at = now();

-- 3. Categories outside the 16 (e.g. added by hand earlier) are hidden, not deleted.
UPDATE job_categories SET enabled = false, updated_at = now()
 WHERE slug NOT IN ('restaurant-food-service', 'cleaning-janitorial', 'warehouse-distribution', 'retail-grocery', 'hotel-hospitality',
                    'general-labor-construction', 'manufacturing-production', 'transportation-delivery', 'healthcare-support',
                    'childcare-education', 'security-building-services', 'office-administrative', 'automotive-car-services',
                    'agriculture-outdoor', 'personal-community-services', 'waste-recycling');

-- 4. Direct employer jobs: category again from their care type (the trigger picks the category whose care types include it).
UPDATE jobs SET care_category = care_category WHERE source_type = 'employer';

-- 5. USAJOBS searches for every category (only if the keywords are still the original ones, so admin edits are kept).
UPDATE job_sources SET config = jsonb_set(config, '{keywords}',
  '["nursing assistant", "home health aide", "medical support assistant", "food service worker", "cook", "housekeeping aid", "custodial worker", "laundry worker", "child care", "warehouse worker", "store worker", "lodging", "laborer", "motor vehicle operator", "automotive mechanic", "forestry technician", "maintenance worker", "security guard", "office automation clerk", "recreation assistant", "recycling"]'::jsonb), updated_at = now()
 WHERE kind = 'authorized_api' AND identifier = 'usajobs'
   AND config->'keywords' = '["nursing assistant", "home health aide", "medical support assistant", "food service worker", "cook", "housekeeping aid", "custodial worker", "laundry worker", "child care"]'::jsonb;
