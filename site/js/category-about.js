// What each Special Jobs category is about: shown when a category card on the home page is clicked.
// General descriptions written for SkiledJob; pay and requirements always come from each job listing.
window.CJB_CATEGORY_ABOUT = {
  care: {
    text: 'Care jobs look after people in their homes and in care settings: children, seniors, adults who need support, and pets, plus housekeeping and tutoring. The work is often one-on-one, with schedules from a few hours a week to full time and live-in.',
    jobs: ['Caregiver', 'Home Health Aide', 'CNA', 'Personal Care Assistant', 'Housekeeper', 'Companion Caregiver'],
    skills: ['Patience and kindness', 'Being reliable and on time', 'Clear communication with families', 'First aid and CPR (a plus)'],
  },
  'restaurant-food-service': {
    text: 'Restaurants, cafes, cafeterias and catering kitchens need people to cook, serve guests, wash dishes and keep the place clean. Shifts often include evenings, weekends and holidays, and many places hire people with no experience and train them on the job.',
    jobs: ['Dishwasher', 'Line cook', 'Prep cook', 'Server', 'Barista', 'Host', 'Busser', 'Food runner'],
    skills: ['Working fast during busy hours', 'Food safety and cleanliness', 'Being on your feet for a full shift', 'Teamwork'],
  },
  'cleaning-janitorial': {
    text: 'Cleaning teams keep offices, schools, hospitals, stores and homes clean and safe. The work includes sweeping, mopping, emptying trash, cleaning restrooms and restocking supplies. Many jobs are early morning, evening or overnight, when buildings are empty.',
    jobs: ['Janitor', 'Custodian', 'House cleaner', 'Commercial cleaner', 'Floor technician', 'Porter'],
    skills: ['Attention to detail', 'Using cleaning products safely', 'Working on your own', 'Reliability'],
  },
  'warehouse-distribution': {
    text: 'Warehouses and distribution centers receive goods, store them and send out orders. Workers pick and pack items, load and unload trucks, scan packages and move stock with pallet jacks or forklifts. Many sites run day, night and weekend shifts.',
    jobs: ['Warehouse associate', 'Picker / packer', 'Material handler', 'Forklift operator', 'Shipping and receiving clerk', 'Loader'],
    skills: ['Lifting and carrying', 'Accuracy with orders and scanners', 'Safety rules', 'Forklift certificate (for some jobs)'],
  },
  'retail-grocery': {
    text: 'Stores and supermarkets need people to help customers, run the checkout, stock shelves and keep the floor neat. Retail is a common first job, with part-time and full-time shifts and the chance to move up to shift lead or supervisor.',
    jobs: ['Cashier', 'Stocker', 'Sales associate', 'Grocery clerk', 'Deli or bakery clerk', 'Shift lead'],
    skills: ['Friendly customer service', 'Handling money', 'Organizing shelves', 'Flexible schedule'],
  },
  'hotel-hospitality': {
    text: 'Hotels, resorts and event venues welcome guests and keep rooms and public areas ready. Jobs range from the front desk and bell staff to housekeeping, laundry and banquet teams. Hotels are open every day, so shifts cover mornings, nights and weekends.',
    jobs: ['Front desk agent', 'Room attendant', 'Housekeeper', 'Bellhop', 'Banquet server', 'Laundry attendant'],
    skills: ['Welcoming guests', 'Keeping a high standard of cleanliness', 'Staying calm when it is busy', 'Teamwork'],
  },
  'general-labor-construction': {
    text: 'Construction sites and contractors need workers to prepare sites, carry materials, dig, clean up and help skilled trades. It is active, outdoor work. Many people start as laborers or helpers and learn a trade such as carpentry, painting or concrete.',
    jobs: ['General laborer', 'Construction helper', 'Carpenter helper', 'Painter', 'Concrete worker', 'Landscaping laborer'],
    skills: ['Physical strength and stamina', 'Using hand and power tools', 'Following safety rules', 'Working outdoors in any weather'],
  },
  'manufacturing-production': {
    text: 'Factories and plants make food, parts, packaging and many other products. Production workers run machines, assemble parts, check quality and pack finished goods. Many plants run around the clock and train new workers on their equipment.',
    jobs: ['Production worker', 'Machine operator', 'Assembler', 'Quality inspector', 'Packer', 'Welder'],
    skills: ['Following steps exactly', 'Working with machines safely', 'Spotting defects', 'Standing for long periods'],
  },
  'transportation-delivery': {
    text: 'Drivers move people and goods: packages, food, passengers, students and freight. Some jobs use a company vehicle and others your own car. Truck and bus jobs need a commercial driver\u2019s license (CDL); many delivery jobs only need a regular license and a good driving record.',
    jobs: ['Delivery driver', 'Courier', 'Shuttle driver', 'School bus driver', 'Truck driver', 'Rideshare driver'],
    skills: ['Valid driver\u2019s license', 'Safe driving record', 'Knowing local roads', 'Being on time'],
  },
  'healthcare-support': {
    text: 'Hospitals, clinics and care homes need support staff who help patients and keep things running: patient care, transport, food service, cleaning and front desk work. Some roles need a short certificate, such as a nursing assistant course.',
    jobs: ['Patient care technician', 'Nursing assistant (CNA)', 'Home health aide', 'Patient transporter', 'Dietary aide', 'Medical receptionist'],
    skills: ['Kindness and patience', 'Following health and safety rules', 'Clear communication', 'Certificate for some roles'],
  },
  'childcare-education': {
    text: 'Daycares, schools and after-school programs need people to care for children, support teachers and keep kids safe. Jobs include classroom aides, daycare staff and bus or lunch monitors. Most jobs require a background check.',
    jobs: ['Daycare worker', 'Teacher assistant', 'Classroom aide', 'After-school counselor', 'Lunch monitor', 'Substitute aide'],
    skills: ['Patience with children', 'Keeping children safe', 'Clear communication with parents and staff', 'Background check'],
  },
  'security-building-services': {
    text: 'Security officers and building staff keep offices, stores, apartment buildings and events safe and working. Work includes watching entrances, patrolling, checking IDs, and fixing or maintaining buildings. Many states require a security guard license.',
    jobs: ['Security officer', 'Doorman', 'Concierge', 'Maintenance technician', 'Building porter', 'Event security'],
    skills: ['Staying alert', 'Writing short reports', 'Handling people calmly', 'Guard license (for security roles)'],
  },
  'office-administrative': {
    text: 'Offices need people to answer phones, greet visitors, enter data, file documents and support managers. These jobs are usually indoors, at a desk, with regular daytime hours.',
    jobs: ['Receptionist', 'Office assistant', 'Data entry clerk', 'Administrative assistant', 'Mail clerk', 'Customer service representative'],
    skills: ['Computer basics (email, spreadsheets)', 'Organization', 'Clear phone manner', 'Accuracy'],
  },
  'automotive-car-services': {
    text: 'Auto shops, dealerships, car washes and tire centers need people to service, clean and repair vehicles. Many start as lube technicians, tire technicians or car wash attendants and learn more skills on the job.',
    jobs: ['Lube technician', 'Tire technician', 'Car wash attendant', 'Auto detailer', 'Mechanic helper', 'Service advisor'],
    skills: ['Interest in cars', 'Using tools safely', 'Attention to detail', 'Driver\u2019s license (often required)'],
  },
  'agriculture-outdoor': {
    text: 'Farms, nurseries, parks and landscaping companies need people to plant, harvest, mow, trim and care for animals and grounds. The work is outdoors and active, and some jobs are seasonal.',
    jobs: ['Farm worker', 'Landscaper', 'Groundskeeper', 'Nursery worker', 'Tree trimmer', 'Animal caretaker'],
    skills: ['Working outdoors in any weather', 'Physical stamina', 'Using outdoor equipment', 'Early starts'],
  },
  'personal-community-services': {
    text: 'Salons, barbershops, spas, gyms, pet businesses and community centers help people look and feel their best and get through daily life. Jobs include cutting and styling hair, nail and skin care, massage and makeup, fitness instruction, pet grooming and sitting, and helping at community programs. Many beauty jobs need a state license, such as cosmetology, barbering, esthetics or massage therapy.',
    jobs: ['Licensed hair stylist', 'Barber', 'Nail technician', 'Esthetician', 'Massage therapist', 'Makeup artist', 'Personal care aide', 'Fitness instructor', 'Pet groomer'],
    skills: ['State license (for most beauty roles)', 'Friendly service', 'Steady hands and an eye for detail', 'Cleanliness and hygiene'],
  },
  'professional-business-services': {
    text: 'Offices, firms and companies of every kind need people to manage money, people, projects and marketing. Jobs include accounting and bookkeeping, legal support, human resources, project management, marketing and design. Many need a degree or certificate, and some can be done partly from home.',
    jobs: ['Accountant', 'Bookkeeper', 'Paralegal', 'Human resources specialist', 'Project manager', 'Marketing specialist', 'Graphic designer', 'Financial analyst'],
    skills: ['Computer skills', 'Organisation', 'Clear writing', 'A degree or certificate (for many roles)'],
  },
  'recruitment-talent-acquisition': {
    text: 'Companies and staffing agencies need people who find, interview and hire new staff. Jobs include recruiters who fill open positions, coordinators who schedule interviews and keep candidates informed, and sourcers who search for people who could fit a role. Many roles are in offices, and some work with a company in a single field such as healthcare or technology.',
    jobs: ['Recruiter', 'Technical recruiter', 'Talent acquisition specialist', 'Recruiting coordinator', 'Talent sourcer', 'Staffing specialist', 'Recruitment consultant'],
    skills: ['Talking with people', 'Organisation and follow-up', 'Writing job posts and messages', 'Knowing the jobs you hire for'],
  },
  'waste-recycling': {
    text: 'Waste and recycling companies collect trash and recycling, sort materials and keep cities clean. Jobs include helpers on collection trucks, sorters at recycling centers and drivers. Shifts often start very early in the morning.',
    jobs: ['Collection helper', 'Recycling sorter', 'Waste truck driver (CDL)', 'Material handler', 'Yard worker'],
    skills: ['Physical stamina', 'Following safety rules', 'Early mornings', 'CDL (for driver roles)'],
  },
};
