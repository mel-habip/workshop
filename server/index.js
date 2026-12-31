import './env.js'; // must stay first: loads .env before db.js reads DATA_DIR
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, getSettings, saveSettings, DEFAULT_SETTINGS, photoDir } from './db.js';
import { UNITS } from '../public/js/units.js';
import { hasCredentials } from './ai.js';
import { registerFoodRoutes } from './food.js';
import { registerFastingRoutes } from './fasting.js';
import { registerGymRoutes } from './gym.js';
import { registerFunRoutes } from './fun.js';
import { registerAdminRoutes, startBackups } from './admin.js';
import { registerAssistantRoutes } from './assistant.js';
import { registerTradingRoutes } from './trading/routes.js';
import { startTrading } from './trading/scheduler.js';
import { registerNotifyRoutes, startReminders } from './notify.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_BODY = 10 * 1024 * 1024;
const PHOTO_NAME = /^[0-9a-f-]{36}\.(jpg|png|webp)$/; // meal photo file names (see server/food.js savePhoto)

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = (what) => new HttpError(404, `${what} not found.`);

// ---------- validation helpers ----------

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

function reqDate(v, field = 'date') {
  if (!isDate(v)) throw bad(`${field} must be a date like 2025-01-31.`);
  return v;
}
function reqId(v, what) {
  if (!/^\d+$/.test(String(v))) throw notFound(what);
  return Number(v);
}
function num(v, field, { min = 0 } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${field} must be a number.`);
  if (v < min) throw bad(`${field} cannot be negative.`);
  return v;
}
// Optional number: null/undefined -> null.
const optNum = (v, field) => (v == null ? null : num(v, field));
const str = (v, field) => {
  if (typeof v !== 'string') throw bad(`${field} must be text.`);
  return v.trim();
};
const obj = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Request body must be a JSON object.');
  return v;
};

// ---------- row mappers ----------

const plain = (row) => (row ? { ...row } : row); // node:sqlite rows have a null prototype

// ---------- settings / status ----------

function putSettings(body) {
  const patch = obj(body);
  for (const [k, v] of Object.entries(patch)) {
    if (typeof DEFAULT_SETTINGS[k] === 'number') num(v, k);
  }
  for (const k of ['weight_unit', 'body_unit']) {
    if (k in patch && !UNITS.includes(patch[k])) throw bad('Weight unit must be kg or lb.');
  }
  if ('weekly_goal' in patch && (!Number.isInteger(patch.weekly_goal) || patch.weekly_goal < 1 || patch.weekly_goal > 14)) {
    throw bad('The weekly workout goal must be a whole number from 1 to 14.');
  }
  if ('rest_seconds' in patch && (!Number.isInteger(patch.rest_seconds) || patch.rest_seconds < 10 || patch.rest_seconds > 900)) {
    throw bad('Rest time must be between 10 and 900 seconds.');
  }
  if ('ai_budget_month' in patch && (patch.ai_budget_month < 0 || patch.ai_budget_month > 1000)) {
    throw bad('The monthly AI budget must be between $0 and $1000.');
  }
  return saveSettings(patch);
}

function getStatus() {
  const year = new Date().getUTCFullYear();
  const u = db.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM ai_usage WHERE strftime('%Y', created_at) = ?`,
  ).get(String(year));
  return {
    ai_ready: hasCredentials(),
    model: process.env.FOOD_MODEL || 'claude-haiku-5-5',
    usage: { year, calls: u.calls, cost_usd: u.cost_usd },
  };
}

// ---------- routing ----------

const ROUTES = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  ROUTES.push({ method, re, keys, handler });
};

route('GET', '/api/settings', () => getSettings());
route('PUT', '/api/settings', ({ body }) => putSettings(body));
route('GET', '/api/status', getStatus);

registerFoodRoutes(route, { HttpError, bad, notFound, reqDate, reqId, num, str, obj, plain });
registerFastingRoutes(route, { HttpError, bad, notFound, reqDate, reqId, obj });

registerGymRoutes(route, { HttpError, bad, notFound, reqDate, reqId, num, optNum, str, obj, plain });
registerFunRoutes(route, { bad, reqDate, obj });
registerAdminRoutes(route, { HttpError, bad, reqDate, obj });
registerAssistantRoutes(route, { HttpError, bad, notFound, reqDate, reqId, obj });
registerTradingRoutes(route, { HttpError, bad, notFound, reqId, obj });
registerNotifyRoutes(route, { HttpError, bad, obj });

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readJson(req) {
  const declared = Number(req.headers['content-length']);
  if (declared > MAX_BODY) throw new HttpError(413, 'That upload is too large (10 MB limit). Try a smaller photo.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'That upload is too large (10 MB limit). Try a smaller photo.');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('The request body is not valid JSON.');
  }
}

async function handleApi(req, res, url) {
  const matches = ROUTES.filter((r) => r.re.test(url.pathname));
  if (matches.length === 0) throw new HttpError(404, 'Unknown API endpoint.');
  const r = matches.find((m) => m.method === req.method);
  if (!r) throw new HttpError(405, 'That method is not allowed here.');
  const m = r.re.exec(url.pathname);
  const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
  // There is no login, so another website open on the phone must not be able to change anything here.
  if (req.method !== 'GET' && req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Requests from other websites are not allowed.');
  const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : undefined;
  const result = await r.handler({ params, query: url.searchParams, body });
  // Handlers return data, or [status, data] for creates.
  if (result?.__raw) {
    // File downloads (CSV, database): { __raw, headers, body: Buffer }
    res.writeHead(200, { ...result.headers, 'Content-Length': result.body.length });
    res.end(result.body);
  } else if (Array.isArray(result)) send(res, result[0], result[1]);
  else send(res, 200, result);
}

// ---------- static files ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'That method is not allowed here.');
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    throw bad('Bad URL.');
  }
  if (rel.includes('\0')) throw bad('Bad URL.');
  if (rel.endsWith('/')) rel += 'index.html';
  let file;
  const isPhoto = rel.startsWith('/photos/');
  if (isPhoto) {
    const name = rel.slice('/photos/'.length);
    if (!PHOTO_NAME.test(name)) throw new HttpError(404, 'Not found');
    file = path.join(photoDir, name);
  } else {
    file = path.resolve(PUBLIC_DIR, '.' + rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden.');
  }

  let data;
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    data = await readFile(file);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': isPhoto ? 'private, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (err) {
    const known = err instanceof HttpError;
    if (!known) console.error(`${req.method} ${req.url} failed:`, err);
    if (res.headersSent) return res.end();
    const status = known ? err.status : 500;
    const message = known ? err.message : 'Something went wrong on the server. Check the server log.';
    if (req.url.startsWith('/api/')) send(res, status, { error: message });
    else {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(message);
    }
  }
});

process.on('uncaughtException', (err) => console.error('Uncaught exception:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 8787;
server.listen(PORT, HOST, () => console.log(`Mel's Workshop running at http://${HOST}:${PORT}`));
startBackups();
startTrading();
startReminders();
