// Shared formatting and small HTML pieces for the trading screens. Everything from the API is escaped here or by the caller.
import { api, esc } from '../core.js';

/** UTC 'YYYY-MM-DD HH:MM:SS' (or ISO with a zone) -> Date, else null. */
export function parseTs(s) {
  if (!s) return null;
  let t = String(s).replace(' ', 'T');
  if (!/(Z|[+-]\d\d:?\d\d)$/i.test(t)) t += 'Z';
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}
export function when(s) {
  const d = parseTs(s);
  if (!d) return '';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return `Today ${time}`;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}
export function day(s) {
  const d = parseTs(s);
  return d ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
}
/** A closing price's day ('YYYY-MM-DD', a calendar day without a time zone). */
export function closeDay(date) {
  const [y, m, d] = String(date ?? '').slice(0, 10).split('-').map(Number);
  return d ? new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
}
export function clock(s) {
  const d = parseTs(s);
  return d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
}

export function money(n, digits = 2, unit = '$') {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '-';
  const v = Number(n);
  return `${v < 0 ? '-' : ''}${unit}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
// The paper account is two pots that are never converted or added together.
export const BOOKS = ['usd', 'cad'];
export const CUR = { usd: 'US$', cad: 'C$' };
export const POT = { usd: 'US', cad: 'Canada' };
export const bookOf = (symbol) => (/\.TO$/i.test(symbol ?? '') ? 'cad' : 'usd');
export const cash = (n, book, digits = 2) => money(n, digits, CUR[book] ?? '$');

/** AI costs are often fractions of a cent. */
export function cost(n) {
  const v = Number(n ?? 0);
  if (v === 0) return '$0.00';
  if (v >= 0.01) return money(v);
  return v < 0.0001 ? 'under $0.0001' : `$${v.toFixed(4)}`;
}
export function pct(n, digits = 2) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '-';
  return `${Number(n) > 0 ? '+' : ''}${Number(n).toFixed(digits)}%`;
}
export const tone = (n) => (Number(n) > 0 ? 't-up' : Number(n) < 0 ? 't-down' : '');
export const count = (n, one, many = `${one}s`) => `${Number(n ?? 0).toLocaleString('en-US')} ${Number(n) === 1 ? one : many}`;
export const shares = (n) => String(Math.round(Number(n ?? 0) * 10000) / 10000);

export function bytes(n) {
  n = Number(n ?? 0);
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

/** Only http(s) URLs become links. Returns the parsed URL or null. */
export function safeUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
  try { return new URL(value.trim()); } catch { return null; }
}
export function link(url, text, { domain = true } = {}) {
  const u = safeUrl(url);
  if (!u) return esc(text || url || '');
  return `<a class="t-link" href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(text || u.href)}</a>${
    domain ? ` <span class="muted small">${esc(u.hostname.replace(/^www\./, ''))}</span>` : ''}`;
}

export const kv = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
export const statBox = (value, label, href) => {
  const inner = `<b>${esc(value)}</b><span>${esc(label)}</span>`;
  return href ? `<a class="stat" href="${esc(href)}">${inner}</a>` : `<div class="stat">${inner}</div>`;
};
export const back = (hash, label) => `<a class="t-back" href="${hash}">&#8249; ${esc(label)}</a>`;
export const empty = (text) => `<p class="empty">${esc(text)}</p>`;

/** GET for a screen: on failure shows an inline message with Retry and returns undefined. */
export async function load(body, path, retry) {
  try {
    return await api('GET', path);
  } catch (err) {
    console.warn(err);
    if (!body.isConnected) return undefined;
    body.innerHTML = `<div class="card stack"><p class="t-down">${esc(err.message)}</p><button class="btn">Try again</button></div>`;
    body.querySelector('button').onclick = retry;
    return undefined;
  }
}

/* ---------- checks ---------- */

export const STATUS_WORD = { ok: 'Done', error: 'Error', skipped: 'Skipped', running: 'Running' };
export const dot = (status) => `<i class="t-dot ${esc(STATUS_WORD[status] ? status : 'skipped')}" role="img" aria-label="${esc(STATUS_WORD[status] ?? status)}"></i>`;
export const headlineOf = (c) => (isDaily(c) ? c.headline.replace(/^Toronto (close|orders): /, '') : c.headline) || (c.status === 'running' ? 'Checking now...'
  : c.status === 'error' ? 'This check failed' : c.status === 'skipped' ? 'Check skipped' : 'No headline');

// A 'review' is the professor handing in a playbook: no steps of its own, so it opens the version it wrote.
export const isReview = (c) => c.kind === 'review';
export const checkHref = (c) => (isReview(c) && c.status === 'ok' && c.playbook_version
  ? `#trade/playbook/${encodeURIComponent(c.playbook_version)}` : `#trade/check/${encodeURIComponent(c.id)}`);
// A 'daily' check is bookkeeping for the Canadian pot, in the evening or when a waiting order got its price: plain code, no AI.
export const isDaily = (c) => c.kind === 'daily';
/** The small tag for checks that are not the worker's own, with a space after it, or ''. */
export const kindTag = (c) => (isReview(c) ? '<span class="t-tag prof">Professor</span> ' : isDaily(c) ? `<span class="t-tag daily">${/^Toronto orders/.test(c.headline) ? 'Toronto orders' : 'Toronto close'}</span> ` : '');

/** Author of a playbook version in plain words. */
export function authorName(author) {
  if (author === 'seed') return 'Starting version';
  if (author === 'worker') return 'Worker (Haiku), during a check';
  const own = /^professor(?:\s*\((.*)\))?$/i.exec(author ?? '');
  if (own) return own[1] ? `Professor (${own[1]})` : 'Professor';
  return `Professor (${author})`;
}
