import { Router } from 'express';
import multer from 'multer';
import { fileTypeFromBuffer } from 'file-type';
import { db, userDb } from '../db.js';
import { config } from '../config.js';
import { badRequest, notFound, forbidden } from '../lib/http.js';
import { putFile, getFile, deleteFile } from '../services/storage.js';
import { requireAuth } from '../middleware/auth.js';
import { audit } from '../services/audit.js';

const r = Router();
export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.uploadMaxBytes, files: 1 } });

// The file's real type is read from its bytes. The name and browser-supplied type are ignored.
const ALLOWED = {
  photo: ['image/jpeg', 'image/png', 'image/webp'],
  resume: ['application/pdf'],
  document: ['application/pdf', 'image/jpeg', 'image/png'],
  verification: ['application/pdf', 'image/jpeg', 'image/png'],
};
const PROJECT_OF_ROLE = { caregiver: 'jobseeker', employer: 'employer' };

/** Validate and store an uploaded file in the uploader's own project. Returns the new files row. */
export async function saveUpload(req, kind) {
  if (!req.file) throw badRequest('Choose a file to upload.');
  const type = await fileTypeFromBuffer(req.file.buffer);
  if (!type || !ALLOWED[kind].includes(type.mime)) {
    throw badRequest(kind === 'photo' ? 'Upload a JPG, PNG or WebP image.' : kind === 'resume' ? 'Upload your resume as a PDF.' : 'Upload a PDF, JPG or PNG file.');
  }
  const project = PROJECT_OF_ROLE[req.user.role];
  const key = await putFile(project, req.file.buffer, type.ext, type.mime);
  const name = String(req.file.originalname || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  const row = await db[project].one(
    'INSERT INTO files (owner_id, kind, storage_key, mime, size_bytes, original_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, kind, mime, size_bytes, original_name, created_at',
    [req.user.id, kind, key, type.mime, req.file.size, name],
  );
  await audit(req, 'file.upload', 'file', row.id, { kind, project });
  return { ...row, project };
}

export const fileOut = (f, project) => ({
  id: f.id, kind: f.kind, name: f.original_name, size: f.size_bytes, mime: f.mime,
  url: `/api/files/${project || f.project}/${f.id}`, createdAt: f.created_at,
});

/**
 * Who may open a file:
 *  - photos and logos: anyone (they're shown on public profiles)
 *  - a caregiver's resume and documents: the caregiver, and employers who received an application from them
 *    or sent them an invitation (checked in the Employer project)
 *  - a caregiver's resume PDF also: every signed-in employer, when the caregiver made their resume public
 *  - a resume copy sent with an application: the candidate, and the employer who received that application
 *  - employer verification documents: the employer only here; staff open them through the admin app
 */
async function canRead(user, f, project) {
  if (f.kind === 'photo') return true;
  if (!user) return false;
  if (user.id === f.owner_id) return true;
  if (project !== 'jobseeker' || user.role !== 'employer') return false;
  // A resume copy sent with an application: only the employer of that application's job.
  if (f.kind === 'application') {
    return !!(await db.employer.one('SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.resume_file_id=$1 AND j.employer_id=$2', [f.id, user.id]));
  }
  // A ghost job seeker's files: only the employers chosen for it (services/ghost.js).
  const ghost = await db.jobseeker.one('SELECT EXISTS (SELECT 1 FROM ghost_viewers WHERE ghost_id=u.id AND viewer_id=$2 AND hidden_at IS NULL) AS seen FROM users u WHERE u.id=$1 AND u.is_ghost', [f.owner_id, user.id]);
  if (ghost) return ghost.seen && ['resume', 'document'].includes(f.kind);
  if (f.kind === 'resume' && (await db.jobseeker.one('SELECT 1 FROM caregiver_profiles WHERE user_id=$1 AND resume_public', [f.owner_id]))) return true;
  return !!(await db.employer.one(
    `SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.caregiver_id=$1 AND j.employer_id=$2
     UNION SELECT 1 FROM invitations WHERE caregiver_id=$1 AND employer_id=$2 LIMIT 1`,
    [f.owner_id, user.id],
  ));
}

export async function sendFile(res, f, project) {
  const data = await getFile(project, f.storage_key);
  res.set({
    'Content-Type': f.mime,
    'Content-Disposition': `${f.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename="${f.original_name.replace(/"/g, '')}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=300',
  });
  res.send(data);
}

const validProject = p => p === 'jobseeker' || p === 'employer';

r.get('/:project/:id', async (req, res) => {
  const { project, id } = req.params;
  if (!validProject(project) || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const f = await db[project].one('SELECT * FROM files WHERE id=$1', [id]);
  if (!f) throw notFound();
  if (!(await canRead(req.user, f, project))) throw req.user ? forbidden() : notFound();
  await sendFile(res, f, project);
});

r.delete('/:project/:id', requireAuth, async (req, res) => {
  const project = PROJECT_OF_ROLE[req.user.role];
  if (req.params.project !== project) throw notFound();
  const u = userDb(req.user.role);
  const f = await u.one('SELECT * FROM files WHERE id=$1 AND owner_id=$2', [req.params.id, req.user.id]).catch(() => null);
  if (!f) throw notFound();
  await u.query('DELETE FROM files WHERE id=$1', [f.id]);
  await deleteFile(project, f.storage_key).catch(() => {});
  await audit(req, 'file.delete', 'file', f.id);
  res.json({ ok: true });
});

export default r;
