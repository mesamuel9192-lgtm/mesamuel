import { companyDomain } from './companyLogo.js';
import { htmlToText } from '../lib/text.js';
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
  eu.first_name AS emp_first, eu.last_name AS emp_last, eu.status AS emp_status,
  ep.org_name, ep.org_type, ep.logo_file_id, ep.verification_status,
  j.source_type, j.application_type, j.company_name, j.category, jc.name AS category_name, j.preferred_skills, j.experience_level, j.image_url,
  j.entry_level, j.experience_required, j.education_required, j.skilled_trade, j.is_remote,
  j.application_url, j.original_job_url, j.posted_at, j.expires_at, j.last_verified_at, j.verification_status AS listing_status,
  src.name AS source_name, src.kind AS source_kind`;

const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
const SOURCE_LABEL = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', smartrecruiters: 'SmartRecruiters', rss: 'RSS feed', authorized_api: 'Job search API', remoteok: 'Remote OK', arbeitnow: 'Arbeitnow' };

export function jobCard(r, { full = false } = {}) {
  const card = {
    id: r.id,
    title: r.title,
    careCategory: r.care_category,
    category: r.category ? { slug: r.category, name: r.category_name } : null,
    // Direct Employer Job (apply here) or External Job Listing (apply on the employer's own site).
    sourceType: r.source_type || 'employer',
    applicationType: r.application_type || 'internal',
    external: r.source_type === 'aggregated' ? {
      company: r.company_name,
      source: r.source_name,
      sourceKind: SOURCE_LABEL[r.source_kind] || r.source_kind,
      applyUrl: `/api/jobs/${r.id}/apply-external`,
      applyDomain: host(r.application_url),
      originalUrl: r.original_job_url,
      // Remote OK's terms ask for a followed link back to its job page, naming Remote OK as the source.
      followOriginal: r.source_kind === 'remoteok',
      postedAt: r.posted_at,
      lastVerifiedAt: r.last_verified_at,
      status: r.listing_status,
    } : null,
    employer: r.source_type === 'aggregated' ? { id: null, name: r.company_name, type: 'external', logoUrl: companyDomain(r.application_url, r.original_job_url) ? `/api/jobs/${r.id}/logo` : null, verified: false } : {
      id: r.employer_id,
      name: r.org_name || displayName(r.emp_first, r.emp_last),
      type: r.org_type,
      logoUrl: fileUrl('employer', r.logo_file_id),
      verified: r.verification_status === 'verified',
    },
    location: r.city ? { city: r.city, state: r.state, zip: r.zip } : null,
    // The employer's own picture: the image its job page publishes (collected jobs, served through this server) or its logo.
    imageUrl: r.image_url ? `/api/jobs/${r.id}/image` : (r.source_type === 'aggregated' ? null : fileUrl('employer', r.logo_file_id)),
    mapPoint: r.public_lat != null ? { lat: r.public_lat, lng: r.public_lng, approximate: true } : null,
    distanceMiles: round1(r.distance_miles),
    pay: { min: r.pay_min, max: r.pay_max, unit: r.pay_unit },
    employmentType: r.employment_type,
    // What the listing itself says (null = it does not say). Set by the collector for collected jobs.
    requirements: {
      entryLevel: !!r.entry_level,
      experience: r.experience_required || null,
      education: r.education_required || null,
      skilledTrade: !!r.skilled_trade,
      remote: !!r.is_remote,
    },
    schedule: r.schedule,
    scheduleNote: r.schedule_note,
    startDate: r.show_start_date ? r.start_date : null,
    positions: r.positions,
    deadline: r.deadline,
    skills: r.skills,
    certifications: r.certifications,
    experienceYears: r.experience_years,
    experienceLevel: r.experience_level ?? null,
    preferredSkills: r.preferred_skills ?? [],
    status: r.status,
    publishedAt: r.posted_at || r.published_at,
  };
  // Descriptions from job sites can hold HTML or escaped HTML: always sent as clean, readable plain text.
  if (full) Object.assign(card, { description: htmlToText(r.description), responsibilities: htmlToText(r.responsibilities) || null, benefits: htmlToText(r.benefits) || null });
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
