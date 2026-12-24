-- Job types inside a category (for now: the driving jobs of Transportation & Delivery).
-- Each type: {"title", "work" (typical work, shown to job seekers), "search" (the words searched in job titles)}.
ALTER TABLE job_categories ADD COLUMN job_types jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(job_types) = 'array');

UPDATE job_categories SET job_types = '[
  {"title": "Taxi Driver",              "work": "Traditional taxi services",                    "search": "taxi"},
  {"title": "Rideshare Driver",         "work": "Uber, Lyft",                                   "search": "rideshare"},
  {"title": "Chauffeur",                "work": "Private passenger transportation",             "search": "chauffeur"},
  {"title": "Delivery Driver",          "work": "Local package delivery",                       "search": "delivery driver"},
  {"title": "Food Delivery Driver",     "work": "Restaurant food delivery",                     "search": "food delivery"},
  {"title": "Courier Driver",           "work": "Documents and small packages",                 "search": "courier"},
  {"title": "Van Driver",               "work": "Passenger or cargo vans",                      "search": "van driver"},
  {"title": "Shuttle Driver",           "work": "Hotel, airport, and company shuttles",         "search": "shuttle"},
  {"title": "School Bus Driver",        "work": "Student transportation",                       "search": "school bus"},
  {"title": "Bus Driver",               "work": "Public and private transportation",            "search": "bus driver"},
  {"title": "Medical Transport Driver", "work": "Non-emergency patient transportation",         "search": "medical transport"},
  {"title": "Airport Driver",           "work": "Airport passenger transportation",             "search": "airport driver"},
  {"title": "Limousine Driver",         "work": "Private luxury transportation",                "search": "limo"},
  {"title": "Truck Driver",             "work": "Local and regional trucking",                  "search": "truck driver"},
  {"title": "Moving Truck Driver",      "work": "Furniture and household moves",                "search": "moving"},
  {"title": "Parts Delivery Driver",    "work": "Automotive parts delivery",                    "search": "parts driver"}
]'::jsonb, updated_at = now()
 WHERE slug = 'transportation-delivery';

-- Title words for these jobs, so collected listings land in Transportation & Delivery.
UPDATE job_categories
   SET keywords = (SELECT array_agg(DISTINCT k ORDER BY k) FROM unnest(keywords || '{taxi driver,taxi,rideshare,ride share,chauffeur,food delivery,courier driver,school bus driver,school bus,medical transport,non-emergency medical transportation,nemt driver,airport driver,airport shuttle,limousine,limo driver,moving truck,mover driver,parts delivery,parts driver,box truck,truck driver}'::text[]) AS k),
       updated_at = now()
 WHERE slug = 'transportation-delivery';
