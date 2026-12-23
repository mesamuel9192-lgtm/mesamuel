/**
 * Turn database rows into what the API returns.
 * Public shapes never include email addresses, phone numbers, references, precise
 * coordinates or street-level location. Only these functions build public responses,
 * so there is a single place to check what is exposed.
 */
/** Files are served per owning project: /api/files/jobseeker/:id or /api/files/employer/:id */
export const fileUrl = (project, id) => (id ? `/api/files/${project}/${id}` : null);
const round1 = n => (n == null ? null : Math.round(n * 10) / 10);
export const displayName = (first, last) => `${first} ${last ? last[0].toUpperCase() + '.' : ''}`.trim();

export const CAREGIVER_CARD_SQL = `
  u.id, u.first_name, u.last_name, u.email_verified_at, u.phone_verified_at,
  p.photo_file_id, p.headline, p.care_categories, p.skills, p.certifications, p.languages,
  p.experience_years, p.rate_min, p.rate_max, p.has_transportation, p.max_travel_miles,
  p.availability, p.available_from, p.hours_per_week, p.share_availability, p.employment_types,
  l.city, l.state, l.zip, l.public_lat, l.public_lng`;  // Job Seeker project. Ratings come from the Employer project (attachRatings).

export function caregiverCard(r) {
  return {
    id: r.id,
    name: displayName(r.first_name, r.last_name),
    photoUrl: fileUrl('jobseeker', r.photo_file_id),
    headline: r.headline,
    careCategories: r.care_categories,
    skills: r.skills,
    certifications: r.certifications,
    languages: r.languages,
    experienceYears: r.experience_years,
    rate: { min: r.rate_min, max: r.rate_max },
    hasTransportation: r.has_transportation,
    employmentTypes: r.employment_types,
    // Availability and start date are shown only if the caregiver chose to share them.
    availability: r.share_availability ? r.availability : null,
    availableFrom: r.share_availability ? r.available_from : null,
    hoursPerWeek: r.share_availability ? r.hours_per_week : null,
    location: r.city ? { city: r.city, state: r.state, zip: r.zip } : null,
    // ZIP centre only: never the caregiver's own point.
    mapPoint: r.public_lat != null ? { lat: r.public_lat, lng: r.public_lng, approximate: true } : null,
    distanceMiles: round1(r.distance_miles),
    verified: { email: !!r.email_verified_at, phone: !!r.phone_verified_at },
    rating: r.review_count ? { average: r.rating, count: r.review_count } : null,
  };
}

// Employer project.
export const JOB_CARD_SQL = `
  j.id, j.title, j.description, j.care_category, j.skills, j.certifications, j.experience_years,
  j.responsibilities, j.benefits, j.employment_type, j.pay_min, j.pay_max, j.pay_unit,
  j.schedule, j.schedule_note, j.start_date, j.show_start_date, j.positions, j.deadline, j.status,
  j.published_at, j.created_at, j.updated_at, j.allow_reapply, j.employer_id,
  l.city, l.state, l.zip, l.public_lat, l.public_lng,
  eu.first_name AS emp_first, eu.last_name AS emp_last,
  ep.org_name, ep.org_type, ep.logo_file_id, ep.verification_status`;

export function jobCard(r, { full = false } = {}) {
  const card = {
    id: r.id,
    title: r.title,
    careCategory: r.care_category,
    employer: {
      id: r.employer_id,
      name: r.org_name || displayName(r.emp_first, r.emp_last),
      type: r.org_type,
      logoUrl: fileUrl('employer', r.logo_file_id),
      verified: r.verification_status === 'verified',
    },
    location: r.city ? { city: r.city, state: r.state, zip: r.zip } : null,
    mapPoint: r.public_lat != null ? { lat: r.public_lat, lng: r.public_lng, approximate: true } : null,
    distanceMiles: round1(r.distance_miles),
    pay: { min: r.pay_min, max: r.pay_max, unit: r.pay_unit },
    employmentType: r.employment_type,
    schedule: r.schedule,
    scheduleNote: r.schedule_note,
    startDate: r.show_start_date ? r.start_date : null,
    positions: r.positions,
    deadline: r.deadline,
    skills: r.skills,
    certifications: r.certifications,
    experienceYears: r.experience_years,
    status: r.status,
    publishedAt: r.published_at,
  };
  if (full) Object.assign(card, { description: r.description, responsibilities: r.responsibilities, benefits: r.benefits });
  return card;
}

/** The owner's own view of a job, including private fields. */
export function ownJob(r) {
  return {
    ...jobCard(r, { full: true }),
    startDate: r.start_date,
    showStartDate: r.show_start_date,
    allowReapply: r.allow_reapply,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    applicationCount: r.application_count ?? undefined,
    moderationNote: r.moderation_note ?? undefined,
  };
}

/** Reviews live in the Employer project: add rating and review_count to caregiver rows from the Job Seeker project. */
export async function attachRatings(employerDb, rows) {
  if (!rows.length) return rows;
  const r = await employerDb.many(
    'SELECT subject_id, round(avg(rating)::numeric, 1) AS rating, count(*)::int AS n FROM reviews WHERE subject_id = ANY($1) GROUP BY subject_id',
    [rows.map(x => x.id)]).catch(() => []);
  const by = new Map(r.map(x => [x.subject_id, x]));
  for (const x of rows) { const m = by.get(x.id); x.rating = m?.rating ?? null; x.review_count = m?.n ?? 0; }
  return rows;
}
