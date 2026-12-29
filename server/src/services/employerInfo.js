import { db } from '../db.js';
import { jobCard, JOB_CARD_SQL, displayName } from './present.js';
import { JOB_FROM, OPEN_JOB } from './jobs.js';

/**
 * What a job seeker sees when they open an employer from a job: the employer, its open positions,
 * and the contact details the employer chose to share, decided here on the server for each viewer.
 *
 *  Businesses (restaurants and other businesses, agencies, facilities): each detail the employer turned on
 *  (phone, email, street address) is shown to any signed-in job seeker. A business address is public anyway.
 *
 *  Private homes (families, other): the home address is never public.
 *   - phone and email, if turned on: only to job seekers who applied to one of their jobs or were invited;
 *   - street address, if turned on: only to a job seeker with a scheduled interview or who was hired.
 *  Everyone else sees the area only (city and ZIP centre), and can always reach the employer through messages.
 */
const em = () => db.employer;
const BUSINESS = ['business', 'agency', 'facility'];
const LIVE_APP = ['submitted', 'under_review', 'shortlisted', 'interview_requested', 'interview_scheduled', 'accepted'];

export async function employerInfo(jobRow, viewer) {
  const employerId = jobRow.employer_id;
  const p = await em().one(
    `SELECT u.first_name, u.last_name, p.org_name, p.org_type, p.description, p.website, p.logo_file_id, p.verification_status,
            p.contact_person, p.phone, p.email, p.street_address, p.hiring_hours, p.show_phone, p.show_email, p.show_address,
            l.city, l.state, l.zip, u.is_ghost, u.ghost_contact_email, u.ghost_contact_phone, u.ghost_show_contact
       FROM users u JOIN employer_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id
      WHERE u.id=$1`, [employerId]);
  const ghostView = p.is_ghost && viewer?.id !== employerId;
  // A ghost: shown where its job is; its contact details are a Super Admin's monitored ones, only with the switch on.
  if (ghostView) Object.assign(p, { city: jobRow.city, state: jobRow.state, zip: jobRow.zip, street_address: null,
    email: p.ghost_show_contact ? p.ghost_contact_email : null, phone: p.ghost_show_contact ? p.ghost_contact_phone : null,
    show_email: !!(p.ghost_show_contact && p.ghost_contact_email), show_phone: !!(p.ghost_show_contact && p.ghost_contact_phone) });

  // Open positions: every open job of this employer, with how many people are still needed.
  const jobs = ghostView
    ? await em().many(
      `SELECT ${JOB_CARD_SQL},
              (SELECT count(*)::int FROM applications a WHERE a.job_id=j.id AND a.status='accepted') AS hired
         ${JOB_FROM} WHERE j.employer_id=$1 AND j.status='published' AND (j.deadline IS NULL OR j.deadline >= current_date)
          AND (j.id=$2 OR j.id IN (SELECT job_id FROM invitations WHERE caregiver_id=$3 UNION SELECT job_id FROM applications WHERE caregiver_id=$3))
        ORDER BY (j.id=$2) DESC, j.published_at DESC`, [employerId, jobRow.id, viewer?.id || null])
    : await em().many(
      `SELECT ${JOB_CARD_SQL},
              (SELECT count(*)::int FROM applications a WHERE a.job_id=j.id AND a.status='accepted') AS hired
         ${JOB_FROM} WHERE j.employer_id=$1 AND ${OPEN_JOB} ORDER BY (j.id=$2) DESC, j.published_at DESC`, [employerId, jobRow.id]);
  const openings = jobs.map(j => ({ ...jobCard(j), hired: j.hired, openPositions: Math.max(0, j.positions - j.hired) }));

  const isSelf = viewer?.id === employerId;
  const isBusiness = BUSINESS.includes(p.org_type);
  const kind = jobRow.care_category === 'dishwashing' && isBusiness ? 'restaurant' : isBusiness ? 'business' : 'home';

  // How the viewer is connected to this employer.
  let relation = { applied: false, invited: false, interviewScheduled: false, hired: false, applicationStatus: null };
  if (viewer?.role === 'caregiver') {
    const apps = await em().many(
      `SELECT a.status, j.id = $3 AS this_job FROM applications a JOIN jobs j ON j.id=a.job_id
        WHERE a.caregiver_id=$1 AND j.employer_id=$2`, [viewer.id, employerId, jobRow.id]);
    const invited = !!(await em().one('SELECT 1 FROM invitations WHERE caregiver_id=$1 AND employer_id=$2 LIMIT 1', [viewer.id, employerId]));
    const live = apps.filter(a => LIVE_APP.includes(a.status));
    relation = {
      applied: live.length > 0, invited,
      interviewScheduled: live.some(a => a.status === 'interview_scheduled'),
      hired: live.some(a => a.status === 'accepted'),
      applicationStatus: apps.find(a => a.this_job)?.status || null,
    };
  }

  // Contact details, one by one, with the reason when something is held back.
  const contact = { phone: null, email: null, address: null, hidden: {} };
  const signedInSeeker = viewer?.role === 'caregiver';
  const connected = relation.applied || relation.invited;
  const met = relation.interviewScheduled || relation.hired;
  const give = (key, value, shared, allowed, reason) => {
    if (!value) return;
    if (!shared) { contact.hidden[key] = 'not_shared'; return; }
    if (isSelf || allowed) contact[key] = value; else contact.hidden[key] = reason;
  };
  const address = p.street_address && p.zip ? `${p.street_address}, ${p.city}, ${p.state} ${p.zip}` : null;
  if (isBusiness) {
    for (const [k, v, s] of [['phone', p.phone, p.show_phone], ['email', p.email, p.show_email], ['address', address, p.show_address]]) {
      give(k, v, s, signedInSeeker, 'sign_in');
    }
  } else {
    give('phone', p.phone, p.show_phone, signedInSeeker && connected, signedInSeeker ? 'after_applying' : 'sign_in');
    give('email', p.email, p.show_email, signedInSeeker && connected, signedInSeeker ? 'after_applying' : 'sign_in');
    give('address', address, p.show_address, signedInSeeker && met, signedInSeeker ? 'after_interview' : 'sign_in');
  }

  return {
    employer: {
      id: employerId,
      name: p.org_name || displayName(p.first_name, p.last_name),
      type: p.org_type, kind, description: p.description, website: p.website,
      logoUrl: p.logo_file_id ? `/api/files/employer/${p.logo_file_id}` : null,
      verified: p.verification_status === 'verified',
      // The contact person's name and hiring hours help the job seeker; they aren't private.
      contactPerson: signedInSeeker || isSelf ? p.contact_person : null,
      hiringHours: p.hiring_hours,
      area: p.city ? { city: p.city, state: p.state, zip: p.zip } : jobRow.city ? { city: jobRow.city, state: jobRow.state, zip: jobRow.zip } : null,
    },
    jobId: jobRow.id,
    openings,
    totalOpenPositions: openings.reduce((n, j) => n + j.openPositions, 0),
    contact,
    relation,
    canMessage: signedInSeeker,
  };
}
