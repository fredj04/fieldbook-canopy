// Fieldbook Canopy — zero-dependency server.
// Serves the static app from ./public and one proxy route:
//   GET /api/github/contributions/:username?today=YYYY-MM-DD
// The proxy fetches ONLY https://github.com/users/{username}/contributions,
// parses dates + exact tool-tip counts server-side, and returns clean JSON.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 5173;
const PUBLIC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const UPSTREAM_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;       // successful calendars
const NEGATIVE_TTL_MS = 60 * 1000;         // 404s
const CACHE_MAX = 200;
const WINDOW_DAYS = 30;

// letters, numbers, single (non-leading/trailing/double) hyphens, max 39 chars
export const USERNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const cache = new Map();     // key: lowercased username -> { at, ttl, value | error }
const inflight = new Map();  // key -> Promise

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

// ---------- date helpers (pure calendar math in UTC, no TZ drift) ----------
function parseISODate(s) {
  if (!DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}
const isoOf = (dt) => dt.toISOString().slice(0, 10);
const addDays = (dt, n) => new Date(dt.getTime() + n * 86400000);

// ---------- upstream parsing ----------
// GitHub markup (2024+): <td ... data-date="2026-12-01" id="contribution-day-component-0-0" data-level="2" ...>
// and <tool-tip ... for="contribution-day-component-0-0" ...>5 contributions on December 1st.</tool-tip>
export function parseCalendar(html) {
  const days = new Map(); // date -> { count, level, exact }
  const idToDate = new Map();
  const tdRe = /<td\b[^>]*>/g;
  let m;
  while ((m = tdRe.exec(html))) {
    const tag = m[0];
    const date = /data-date="(\d{4}-\d{2}-\d{2})"/.exec(tag)?.[1];
    if (!date || !parseISODate(date)) continue;
    const id = /\bid="([^"]+)"/.exec(tag)?.[1];
    const levelRaw = /data-level="(\d)"/.exec(tag)?.[1];
    const level = Math.max(0, Math.min(4, Number(levelRaw ?? 0)));
    days.set(date, { count: null, level, exact: false });
    if (id) idToDate.set(id, date);
  }
  const tipRe = /<tool-tip\b([^>]*)>([\s\S]*?)<\/tool-tip>/g;
  while ((m = tipRe.exec(html))) {
    const forId = /\bfor="([^"]+)"/.exec(m[1])?.[1];
    const date = forId && idToDate.get(forId);
    if (!date) continue;
    const text = m[2].replace(/<[^>]*>/g, '').trim();
    let count = null;
    if (/^No contributions/i.test(text)) count = 0;
    else {
      const n = /^([\d,]+)\s+contributions?\b/i.exec(text);
      if (n) count = Number(n[1].replace(/,/g, ''));
    }
    if (count !== null && Number.isFinite(count)) {
      const d = days.get(date);
      d.count = Math.min(count, 100000);
      d.exact = true;
    }
  }
  // Fallback for any day without a parseable tooltip: conservative estimate from level.
  for (const d of days.values()) {
    if (d.count === null) d.count = d.level === 0 ? 0 : d.level; // lower bound, flagged estimated
  }
  return days;
}

async function fetchCalendar(username) {
  const key = username.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) {
    if (hit.error) throw hit.error;
    return hit.value;
  }
  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    // Fixed, allowlisted upstream. username already passed strict validation.
    const url = `https://github.com/users/${encodeURIComponent(username)}/contributions`;
    let res;
    try {
      res = await fetch(url, {
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        redirect: 'error',
        headers: { 'User-Agent': 'fieldbook-canopy/1.0', Accept: 'text/html' },
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new HttpError(504, 'GitHub took too long to respond. Please try again in a moment.');
      }
      throw new HttpError(502, 'Could not reach GitHub. Check your connection and try again.');
    }
    if (res.status === 404) {
      const e = new HttpError(404, 'No public GitHub profile was found for that username.');
      remember(key, { error: e }, NEGATIVE_TTL_MS);
      throw e;
    }
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after')) || 60;
      throw new HttpError(429, `GitHub is rate-limiting requests right now. Try again in about ${retry} seconds.`, { retryAfter: retry });
    }
    if (!res.ok) throw new HttpError(502, `GitHub returned an unexpected response (${res.status}). Please try again later.`);
    const html = await res.text();
    const days = parseCalendar(html);
    if (days.size === 0) throw new HttpError(502, 'GitHub responded, but no contribution calendar could be read.');
    const value = { days, fetchedAt: new Date().toISOString() };
    remember(key, { value }, CACHE_TTL_MS);
    return value;
  })();

  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

function remember(key, entry, ttl) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { ...entry, at: Date.now(), ttl });
}

export function sliceWindow(calendar, todayISO) {
  const end = parseISODate(todayISO);
  const out = [];
  let estimated = false;
  for (let i = WINDOW_DAYS - 1; i >= 0; i--) {
    const date = isoOf(addDays(end, -i));
    const d = calendar.get(date);
    if (!d) { estimated = true; out.push({ date, count: 0, level: 0 }); continue; }
    if (!d.exact) estimated = true;
    out.push({ date, count: d.count, level: d.level });
  }
  return { days: out, estimated };
}

// ---------- HTTP ----------
function sendJSON(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

// Per-client rate limit for the public proxy (fixed 1-minute window).
const RATE_LIMIT = Number(process.env.RATE_LIMIT_PER_MIN) || 30;
const hits = new Map(); // ip -> { start, n }
function clientIp(req) {
  // Behind Render/other proxies the real client is the first X-Forwarded-For entry.
  const fwd = req.headers['x-forwarded-for'];
  return (typeof fwd === 'string' && fwd.split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';
}
function rateLimited(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.start > 60000) {
    if (hits.size > 5000) hits.clear();
    hits.set(ip, { start: now, n: 1 });
    return 0;
  }
  h.n++;
  return h.n > RATE_LIMIT ? Math.ceil((h.start + 60000 - now) / 1000) : 0;
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/health') return sendJSON(res, 200, { ok: true });
  const wait = rateLimited(req);
  if (wait) return sendJSON(res, 429, { error: `Too many lookups from this connection. Try again in about ${wait} seconds.`, retryAfter: wait }, { 'Retry-After': String(wait) });
  const m = /^\/api\/github\/contributions\/([^/]+)$/.exec(url.pathname);
  if (!m) return sendJSON(res, 404, { error: 'Not found.' });
  if (req.method !== 'GET') return sendJSON(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' });

  let username;
  try { username = decodeURIComponent(m[1]); } catch { username = ''; }
  if (!USERNAME_RE.test(username)) {
    return sendJSON(res, 400, { error: 'That is not a valid GitHub username. Use letters, numbers and single hyphens (max 39 characters).' });
  }
  const today = url.searchParams.get('today') || '';
  const todayDt = parseISODate(today);
  if (!todayDt) return sendJSON(res, 400, { error: 'The "today" parameter must be a real date in YYYY-MM-DD form.' });
  // Browser local dates can differ from server UTC by at most ~1 day either way.
  const drift = Math.abs(todayDt.getTime() - Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
  if (drift > 2 * 86400000) return sendJSON(res, 400, { error: 'The "today" date is too far from the current date.' });

  try {
    const cal = await fetchCalendar(username);
    const { days, estimated } = sliceWindow(cal.days, today);
    return sendJSON(res, 200, { username, fetchedAt: cal.fetchedAt, estimated, days });
  } catch (err) {
    if (err instanceof HttpError) {
      const headers = err.extra.retryAfter ? { 'Retry-After': String(err.extra.retryAfter) } : {};
      return sendJSON(res, err.status, { error: err.message, ...err.extra }, headers);
    }
    console.error(err);
    return sendJSON(res, 500, { error: 'Something went wrong on the server.' });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.ico': 'image/x-icon', '.png': 'image/png',
};
const CSP = [
  "default-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "script-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

async function handleStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let p = decodeURIComponent(url.pathname);
  if (p === '/' || p === '') p = '/index.html';
  const file = normalize(join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + sep)) { res.writeHead(403); return res.end(); }
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error('not file');
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] || 'application/octet-stream',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

export const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
  return handleStatic(req, res, url);
});

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  server.listen(PORT, () => console.log(`Fieldbook Canopy → http://localhost:${PORT}`));
}
