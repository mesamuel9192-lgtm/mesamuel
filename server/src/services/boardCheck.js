/**
 * Checks a Greenhouse board token or Lever site name through the public, documented job-board APIs, so an admin
 * who registers a company sees at once whether the board exists. Only these two fixed hosts are ever called; the
 * identifier is URL-encoded and limited to letters, numbers, "-" and "_". Same rules as collector/discovery.py.
 *   { found: true, name, jobs } | { found: false } | { error } (network trouble: the collector checks again later)
 */
const TIMEOUT_MS = 8000;
const UA = 'SkiledJobCollector/1.0 (+https://mesamuel.vercel.app)';

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return { notFound: true };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { data: await res.json() };
}

let fetcher = getJson;
/** Tests only: answer board checks without the network. */
export function setBoardFetcher(fn) { fetcher = fn || getJson; }

export async function checkBoard(platform, ident, { fetchJson = fetcher } = {}) {
  const id = encodeURIComponent(ident);
  try {
    if (platform === 'greenhouse') {
      const board = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${id}`);
      if (board.notFound) return { found: false };
      const jobs = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${id}/jobs`);
      return { found: true, name: (board.data?.name || '').trim() || null, jobs: jobs.data?.jobs?.length ?? null };
    }
    const r = await fetchJson(`https://api.lever.co/v0/postings/${id}?mode=json&limit=1`);
    if (r.notFound) return { found: false };
    return { found: Array.isArray(r.data), name: null, jobs: Array.isArray(r.data) ? r.data.length : null };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'The job board did not answer in time.' : `Could not reach the job board (${e.message}).` };
  }
}

export const BOARD_TERMS = {
  greenhouse: 'Public Greenhouse Job Board API (https://developers.greenhouse.io/job-board.html), published by the company for job listings. Registered by an admin and validated through the API.',
  lever: 'Public Lever Postings API (https://github.com/lever/postings-api), published by the company for job listings. Registered by an admin and validated through the API.',
};
