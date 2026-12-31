// One check in full: what it concluded, then every step in order. Web text is only ever escaped or set as textContent.
import { api, esc, $, $$, attempt } from '../core.js';
import { load, when, closeDay, clock, cost, shares, count, dot, headlineOf, link, safeUrl, kv, back, empty, STATUS_WORD, BOOKS, POT, bookOf, cash, isReview, isDaily, kindTag } from './common.js';

const TYPES = {
  system: ['⚙️', 'System'], note: ['📝', 'Wrote'], thinking: ['💭', 'Thinking'], search: ['🔎', 'Searched'],
  search_results: ['📰', 'Results'], fetch: ['📄', 'Read page'], code: ['💻', 'Ran code'], code_output: ['🖨️', 'Code output'],
  memory_read: ['🧠', 'Looked in memory'], memory_write: ['🧠', 'Memory'], quotes: ['💲', 'Prices'], history: ['📈', 'Price history'],
  signal: ['📡', 'Looked at'], watchlist: ['👀', 'Watchlist'], order: ['🧾', 'Paper order'], playbook: ['📘', 'Playbook changed'], error: ['⚠️', 'Error'],
};

const SIGNALS = { wiki_views: 'Wikipedia page views', insiders: 'insider trades', short_volume: 'short selling', hacker_news: 'Hacker News', analyst_ratings: 'analyst ratings', bluesky: 'Bluesky posts' };

const pre = (text) => `<pre class="t-pre">${esc(text)}</pre>`;
// retrieved_at comes from the web tool; show it as local time when it parses, else as given.
const fetched = (s) => when(s) || String(s);
const para = (text) => `<p class="t-wrap">${esc(text)}</p>`;

export async function renderCheck(body, [id]) {
  const res = await load(body, `/api/trading/checks/${encodeURIComponent(id)}`, () => renderCheck(body, [id]));
  if (!res || !body.isConnected) return;
  const { check: c, events } = res;
  const block = (title, text) => (text ? `<section class="card stack t-tight"><h2 class="subtitle">${title}</h2>${para(text)}</section>` : '');

  if (isReview(c)) {
    body.innerHTML = `
      ${back('#trade/feed', 'Feed')}
      <section class="card stack t-tight">
        <div class="row t-top">${dot(c.status)}<b class="grow">${kindTag(c)}${esc(headlineOf(c))}</b></div>
        <p class="muted small">${esc([when(c.started_at), STATUS_WORD[c.status] ?? c.status, c.model].filter(Boolean).join(' · '))}</p>
        ${c.error ? `<p class="t-down t-wrap">${esc(c.error)}</p>` : ''}
        ${c.summary ? para(c.summary) : ''}
        ${c.playbook_version ? `<a class="btn" href="#trade/playbook/${esc(c.playbook_version)}">See playbook version ${esc(c.playbook_version)}</a>` : ''}
      </section>`;
    return;
  }

  body.innerHTML = `
    ${back('#trade/feed', 'Feed')}
    <section class="card stack t-tight">
      <div class="row t-top">${dot(c.status)}<b class="grow">${kindTag(c)}${esc(headlineOf(c))}</b></div>
      <p class="muted small">${esc([when(c.started_at), STATUS_WORD[c.status] ?? c.status, c.kind === 'manual' ? 'started by you' : 'scheduled', c.mode === 'research' ? 'research only (no orders)' : '', isDaily(c) && c.equity_cad != null ? `Canada pot ${cash(c.equity_cad, 'cad')}` : ''].filter(Boolean).join(' · '))}</p>
      ${c.error ? `<p class="${c.status === 'error' ? 't-down' : 't-warn'} t-wrap">${esc(c.error)}</p>` : ''}
      ${c.summary ? para(c.summary) : ''}
    </section>
    ${block('What it concluded and why', c.conclusion)}
    ${block('Note to itself', c.handoff)}
    ${isDaily(c) ? '' : `<details class="card sec">
      <summary><h2 class="subtitle">Numbers</h2><span class="sec-hint">${esc(cost(c.cost_usd))}, ${esc(count(c.searches, 'search', 'searches'))}, ${esc(count(c.fetches, 'page'))}</span></summary>
      <div class="sec-body">
        ${kv([
          ['AI model', c.model || '-'], ['Calls to the model', c.model_calls],
          ['Tokens read / written', `${Number(c.input_tokens).toLocaleString('en-US')} / ${Number(c.output_tokens).toLocaleString('en-US')}`],
          ['Web searches', c.searches], ['Pages read', c.fetches], ['Paper orders', c.orders], ['Cost', cost(c.cost_usd)],
          ...BOOKS.map((b) => [`${POT[b]} pot after`, c[`equity_${b}`] == null ? '-' : cash(c[`equity_${b}`], b)]),
        ])}
        ${c.playbook_version ? `<a class="btn" href="#trade/playbook/${esc(c.playbook_version)}">Playbook v${esc(c.playbook_version)} used</a>` : ''}
      </div>
    </details>`}
    <h2 class="subtitle">Everything it did (${events.length})</h2>
    <div class="card t-listcard" id="t-events">${events.length ? events.map(eventRow).join('') : empty('Nothing recorded for this check.')}</div>`;

  for (const b of $$('[data-raw]', body)) {
    b.onclick = () => attempt(async () => {
      b.disabled = true;
      const box = b.nextElementSibling;
      try {
        const { text } = await api('GET', `/api/trading/events/${encodeURIComponent(b.dataset.raw)}/raw`);
        box.textContent = text; // untrusted web content: never innerHTML
        box.hidden = false;
        b.hidden = true;
      } catch (err) {
        b.disabled = false;
        // api() only passes the message on; a pruned entry is the 404 case.
        if (/not found|cleared|pruned|no longer|404/i.test(err.message)) {
          box.textContent = 'Full text was cleared to save disk space';
          box.hidden = false;
          b.hidden = true;
        } else throw err;
      }
    });
  }
}

function eventRow(e) {
  const [icon, label] = TYPES[e.type] ?? ['•', e.type];
  const d = e.data ?? {};
  const [line, detail] = describe(e, d);
  const head = e.type === 'signal' ? `Looked at ${SIGNALS[d.source] ?? d.source}:` : label;
  return `
    <details class="t-ev${e.type === 'error' ? ' error' : ''}" data-type="${esc(e.type)}">
      <summary><span aria-hidden="true">${icon}</span><span class="t-ev-line"><b>${esc(head)}</b> ${esc(line)}</span></summary>
      <div class="t-ev-body">
        ${detail}
        ${e.has_raw ? `<button class="btn" data-raw="${esc(e.id)}">Show full text</button><pre class="t-pre t-raw" hidden></pre>` : ''}
        <p class="muted t-meta">${esc(clock(e.at))}</p>
      </div>
    </details>`;
}

/** [one-line summary (plain text), expanded HTML (escaped)] */
function describe(e, d) {
  const title = e.title || '';
  switch (e.type) {
    case 'system':
      return [title || d.text, para(d.text || title)];
    case 'note': case 'thinking':
      return [d.text || title, para(d.text || title)];
    case 'error':
      return [d.message || title, `<p class="t-wrap t-down">${esc(d.message || title)}</p>`];
    case 'search':
      return [d.query || title, para(d.query || title)];
    case 'search_results': {
      const r = d.results ?? [];
      return [count(r.length, 'result'), r.length
        ? `<ul class="t-ul">${r.map((x) => `<li>${link(x.url, x.title || x.url)}${x.age ? ` <span class="muted small">${esc(x.age)}</span>` : ''}</li>`).join('')}</ul>`
        : para('Nothing found.')];
    }
    case 'fetch':
      return [d.title || safeUrl(d.url)?.hostname || title,
        `<p class="t-wrap">${link(d.url, d.title || d.url)}</p>${d.chars != null ? `<p class="muted small">${esc(Number(d.chars).toLocaleString('en-US'))} characters of text${d.retrieved_at ? `, fetched ${esc(fetched(d.retrieved_at))}` : ''}</p>` : ''}`];
    case 'code':
      return [`${d.lang || 'code'}: ${String(d.code ?? '').split('\n')[0]}`, pre(d.code ?? '')];
    case 'code_output': {
      const out = [d.stdout, d.stderr].filter(Boolean).join('\n');
      const failed = d.exit != null && Number(d.exit) !== 0;
      return [`${failed ? `failed (exit ${d.exit}) ` : ''}${out.split('\n')[0] || 'no output'}`,
        `${d.stdout ? pre(d.stdout) : ''}${d.stderr ? `<p class="small t-warn">Error output</p>${pre(d.stderr)}` : ''}${!out ? para('No output.') : ''}`];
    }
    case 'memory_read': {
      const h = d.hits ?? [];
      return [`${d.query ? `"${d.query}"` : d.kind || 'all'}: ${count(h.length, 'note')}`, h.length
        ? `<ul class="t-ul">${h.map((x) => `<li><a class="t-link" href="#trade/note/${esc(x.id)}">${esc(x.title)}</a></li>`).join('')}</ul>`
        : para('No matching notes.')];
    }
    case 'memory_write': {
      const verb = { create: 'Saved', revise: 'Revised', retire: 'Retired' }[d.action] ?? d.action;
      return [`${verb} ${d.kind || 'note'}: ${d.title || title}`,
        `${d.reason ? para(`Why: ${d.reason}`) : ''}<a class="btn" href="#trade/note/${esc(d.doc_id)}">Open note</a>`];
    }
    case 'quotes': {
      const q = Object.entries(d.quotes ?? {});
      return [q.map(([s]) => s).join(', ') || title, `${kv(q.map(([s, v]) => [s, `${cash(v?.price, bookOf(s))}${v?.end_of_day ? `, close of ${closeDay(v.date)}` : ''}`]))}${
        Object.entries(d.errors ?? {}).map(([s, why]) => `<p class="muted small t-wrap">${esc(s)}: ${esc(why)}</p>`).join('')}`];
    }
    case 'history':
      return [`${d.symbol}, last ${d.days} days`, para(`Looked at daily closing prices of ${d.symbol} for ${d.days} days.`)];
    case 'signal': {
      const lines = d.lines ?? [];
      return [`${d.query ?? ''} (${d.count ?? lines.length})`, lines.length
        ? `<ul class="t-ul">${lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : para('Nothing found.')];
    }
    case 'watchlist':
      return [(d.symbols ?? []).join(', '), `${para((d.symbols ?? []).join(', '))}${d.reason ? para(`Why: ${d.reason}`) : ''}`];
    case 'order': {
      const o = d.order ?? d;
      const no = o.status === 'rejected';
      const book = o.book ?? bookOf(o.symbol);
      const state = { rejected: 'Rejected: ', pending: 'Waiting: ', cancelled: 'Cancelled: ' }[o.status] ?? '';
      return [`${state}${o.side} ${shares(o.shares)} ${o.symbol}`, `
        ${kv([['Side', o.side], ['Symbol', o.symbol], ['Shares', shares(o.shares)], ['Pot', `${POT[book]} (${o.currency ?? book.toUpperCase()})`], ['Price', o.price != null ? cash(o.price, book) : o.status === 'pending' ? (o.pricing === 'delayed' ? 'the price from when it was placed, about 15 minutes later' : 'the next opening price') : '-'], ...(o.reserved_cash ? [['Reserved', cash(o.reserved_cash, book)]] : []), ...(o.settled_check ? [['Placed', when(o.placed_at)], ...(o.status === 'filled' ? [['Filled', when(o.at)]] : [])] : []), ...(o.fee ? [['Fee', cash(o.fee, book)]] : [])])}
        ${no ? `<p class="t-wrap t-warn">Rejected: ${esc(o.reject_reason)}</p>` : ''}
        ${o.status === 'cancelled' ? `<p class="t-wrap t-warn">Cancelled: ${esc(o.cancel_reason)}</p>` : ''}
        ${o.thesis ? para(`Reason (thesis): ${o.thesis}`) : ''}${o.exit_plan ? para(`When it will sell: ${o.exit_plan}`) : ''}`];
    }
    case 'playbook':
      return [`v${d.version}: ${d.change_note || ''}`, `${para(d.change_note || '')}<a class="btn" href="#trade/playbook/${esc(d.version)}">See version ${esc(d.version)}</a>`];
    default:
      return [title, pre(JSON.stringify(d, null, 2))];
  }
}
