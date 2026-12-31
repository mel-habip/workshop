// The bot's memory: search and filter notes, and see how each one changed.
import { api, esc, $, $$, attempt } from '../core.js';
import { load, when, day, link, back, empty } from './common.js';

const PAGE = 50;
const state = { q: '', kind: '', retired: false };

const meter = (c) => (c == null ? '' : `<span class="t-conf" title="How sure it is"><span class="t-meter"><i style="width:${Math.round(Math.max(0, Math.min(1, c)) * 100)}%"></i></span>${Math.round(c * 100)}% sure</span>`);
const kindTag = (k) => `<span class="t-tag kind">${esc(k)}</span>`;

export async function renderMemory(body) {
  body.innerHTML = `
    <input class="input" id="t-q" type="search" placeholder="Search what it remembers" aria-label="Search memory" value="${esc(state.q)}">
    <div class="chips" id="t-kinds"></div>
    <label class="check t-check"><input type="checkbox" id="t-retired"${state.retired ? ' checked' : ''}> Include retired notes (ones it no longer believes)</label>
    <div class="card t-listcard" id="t-list">${empty('Loading...')}</div>
    <button class="btn btn-block" id="t-more" hidden>Load more</button>`;
  const list = $('#t-list', body);
  const more = $('#t-more', body);
  let docs = [];
  let seq = 0;

  async function fetchDocs(append) {
    const mine = ++seq;
    const p = new URLSearchParams({ q: state.q, kind: state.kind, status: state.retired ? 'all' : 'active', limit: PAGE, offset: append ? docs.length : 0 });
    let res;
    try {
      res = await api('GET', `/api/trading/memory?${p}`);
    } catch (err) {
      if (mine === seq) list.innerHTML = `<p class="empty t-down">${esc(err.message)}</p>`;
      return;
    }
    if (mine !== seq || !body.isConnected) return; // a newer search won
    docs = append ? docs.concat(res.docs) : res.docs;
    const all = res.kinds.reduce((n, k) => n + k.count, 0);
    $('#t-kinds', body).innerHTML = [{ kind: '', count: all }, ...res.kinds].map((k) =>
      `<button class="chip t-chip${k.kind === state.kind ? ' active' : ''}" data-kind="${esc(k.kind)}">${esc(k.kind || 'All')} ${esc(k.count)}</button>`).join('');
    for (const b of $$('[data-kind]', body)) b.onclick = () => { state.kind = b.dataset.kind; fetchDocs(false); };
    list.innerHTML = docs.length ? docs.map(row).join('')
      : empty(state.q || state.kind ? 'No notes match.' : 'Nothing remembered yet. Notes appear after the first checks.');
    more.hidden = docs.length >= res.total;
  }

  let debounce;
  $('#t-q', body).oninput = (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { state.q = e.target.value.trim(); if (body.isConnected) fetchDocs(false); }, 300);
  };
  $('#t-retired', body).onchange = (e) => { state.retired = e.target.checked; fetchDocs(false); };
  more.onclick = () => attempt(() => fetchDocs(true));
  await fetchDocs(false);
}

function row(d) {
  return `
    <a class="list-item t-item${d.status === 'retired' ? ' t-muted' : ''}" href="#trade/note/${esc(d.id)}">
      <span class="grow">
        <span class="t-clamp">${kindTag(d.kind)} ${d.status === 'retired' ? '<span class="t-tag">retired</span> ' : ''}${esc(d.title)}</span>
        <span class="muted t-meta row t-gap">${meter(d.confidence)}<span>${esc(day(d.updated_at))}</span>${d.revision > 1 ? `<span>changed ${esc(d.revision - 1)}×</span>` : ''}</span>
      </span>
    </a>`;
}

/** Any JSON value as readable, escaped HTML. */
function tree(v, depth = 0) {
  if (v === null || v === undefined || v === '') return '<span class="muted">(empty)</span>';
  if (typeof v === 'string') {
    if (/^https?:\/\/\S+$/i.test(v)) return link(v, v, { domain: false });
    return `<p class="t-wrap">${esc(v)}</p>`;
  }
  if (typeof v !== 'object') return `<span>${esc(v)}</span>`;
  if (depth > 6) return `<pre class="t-pre">${esc(JSON.stringify(v))}</pre>`;
  if (Array.isArray(v)) return v.length ? `<ul class="t-ul">${v.map((x) => `<li>${tree(x, depth + 1)}</li>`).join('')}</ul>` : tree(null);
  const entries = Object.entries(v);
  if (!entries.length) return tree(null);
  return `<dl class="t-tree">${entries.map(([k, x]) => `<dt>${esc(k.replaceAll('_', ' '))}</dt><dd>${tree(x, depth + 1)}</dd>`).join('')}</dl>`;
}

const ACTION = { create: 'Created', revise: 'Revised', retire: 'Retired' };
const FIELDS = [['title', 'Title'], ['kind', 'Kind'], ['body', 'Text'], ['confidence', 'How sure'], ['source', 'Source'], ['status', 'Status']];
const show = (field, v) => (field === 'confidence' && v != null ? `${Math.round(v * 100)}%` : tree(v));

function changes(prev, cur) {
  const diff = FIELDS.filter(([f]) => JSON.stringify(prev[f]) !== JSON.stringify(cur[f]));
  if (!diff.length) return '<p class="muted small">Nothing in the note itself changed.</p>';
  return diff.map(([f, label]) => `
    <div class="t-change">
      <p class="muted small">${label}</p>
      <div class="t-before"><span class="t-tag">before</span> ${show(f, prev[f])}</div>
      <div class="t-after"><span class="t-tag">after</span> ${show(f, cur[f])}</div>
    </div>`).join('');
}

export async function renderNote(body, [id]) {
  const res = await load(body, `/api/trading/memory/${encodeURIComponent(id)}`, () => renderNote(body, [id]));
  if (!res || !body.isConnected) return;
  const d = res.doc;
  const revs = [...res.revisions].sort((a, b) => b.revision - a.revision);
  body.innerHTML = `
    ${back('#trade/memory', 'Memory')}
    <section class="card stack t-tight">
      <p>${kindTag(d.kind)} <span class="t-tag ${d.status === 'retired' ? 'skipped' : ''}">${esc(d.status)}</span></p>
      <b class="t-wrap">${esc(d.title)}</b>
      <p class="muted small row t-gap">${meter(d.confidence)}<span>updated ${esc(when(d.updated_at))}</span></p>
      <div class="t-bodytext">${tree(d.body)}</div>
      ${d.source ? `<p class="small t-wrap"><span class="muted">Source:</span> ${link(d.source, d.source, { domain: false })}</p>` : ''}
    </section>
    <h2 class="subtitle">How this note changed</h2>
    ${revs.length ? revs.map((r, i) => `
      <section class="card stack t-tight">
        <div class="row between"><b>${esc(ACTION[r.action] ?? r.action)} <span class="muted small">#${esc(r.revision)}</span></b><span class="muted small">${esc(when(r.at))}</span></div>
        ${r.reason ? `<p class="small t-wrap">Why: ${esc(r.reason)}</p>` : ''}
        ${revs[i + 1] ? changes(revs[i + 1], r) : ''}
        ${r.check_id ? `<a class="t-link small t-tap" href="#trade/check/${esc(r.check_id)}">See the check that did this &#8250;</a>` : ''}
      </section>`).join('') : empty('No history recorded.')}`;
}
