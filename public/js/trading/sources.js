// Keys for data sources (write-only) and what the bot can and cannot read.
import { api, esc, $, toast, attempt, confirmSheet } from '../core.js';
import { load, day, when, closeDay, safeUrl, empty, BOOKS, CUR, POT } from './common.js';

const ready = (ok) => `<span class="small ${ok ? 't-up' : 't-warn'}">${ok ? 'Ready' : 'Not connected'}</span>`;
const sourceRow = (title, ok, lines) => `
  <div class="t-source"><div class="row between"><b>${esc(title)}</b>${ready(ok)}</div>
    ${lines.filter(Boolean).map((t) => `<p class="small muted t-wrap">${esc(t)}</p>`).join('')}</div>`;

const SIGNAL_KEYS = /^(finra|bluesky)_/;

function priceRows(status, secrets) {
  return `${BOOKS.map((b) => {
    const p = status.price_sources?.[b];
    if (!p) return '';
    const name = p.name === 'ibkr' ? 'Interactive Brokers' : secrets.find((s) => s.name === p.name)?.label ?? p.name;
    const d = p.pricing === 'daily' ? status.daily : null;
    return sourceRow(`${POT[b]} prices (${CUR[b]})${name ? `: ${name}` : ''}`, p.ready,
      [p.note, b === 'cad' && !p.ready ? 'The Canadian pot is research only until a TSX price source is connected.' : '',
        d ? `${d.last_bar_date ? `Newest close: ${closeDay(d.last_bar_date)}. ` : ''}${d.used_today} of ${d.budget_per_day} lookups used today.` : '']);
  }).join('')}${ibkrRow(status.ibkr)}`;
}

const WORD = { live: ['Live', 't-up'], delayed: ['15 minutes delayed', 't-up'], none: ['Connected, no prices', 't-warn'] };
/** No key to save here: the login lives in a separate program on the laptop. */
function ibkrRow(i) {
  if (!i) return '';
  const [word, cls] = i.connected ? WORD[i.data] ?? WORD.none : ['Not connected', 't-warn'];
  return `
  <div class="t-source"><div class="row between"><b>Interactive Brokers</b><span class="small ${cls}">${word}</span></div>
    <p class="small muted t-wrap">${esc(i.note)}${i.last_ok_at ? ` (last price: ${esc(when(i.last_ok_at))})` : ''}</p>
    <p class="small muted t-wrap">Optional, for Toronto prices during the day. It uses a small program on the laptop that is logged in with your paper (practice) user, reads prices and cannot trade. Without a paid Toronto subscription the prices are about 15 minutes late, so a Canadian order fills at the price from when it was placed. While your own user is logged in at IBKR elsewhere, prices may stop, and the pot uses end-of-day prices.</p></div>`;
}
const signalRows = (status) => (status.signals ?? []).map((s) => sourceRow(s.label, s.ready, [s.ready ? '' : s.note])).join('');

/** One write-only key: the saved value is never sent back. */
function keyForm(s) {
  const url = safeUrl(s.url);
  return `
    <form class="card stack t-tight" data-name="${esc(s.name)}">
      <div class="row between"><b>${esc(s.label)}</b><span class="small ${s.set ? 't-up' : 'muted'}">${s.set ? `Saved${s.set_at ? ` on ${esc(day(s.set_at))}` : ''}` : 'Not saved'}</span></div>
      <p class="small muted t-wrap">${esc(s.help)}</p>
      <div class="row">
        <input class="input grow" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" aria-label="${esc(s.label)}" placeholder="${s.set ? 'Paste a new one to replace' : 'Paste it here'}">
        <button class="btn btn-primary" type="submit">Save</button>
      </div>
      <div class="row between">
        ${url ? `<a class="t-link small t-tap" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">Get it at ${esc(url.hostname.replace(/^www\./, ''))} &#8599;</a>` : '<span></span>'}
        ${s.set ? '<button class="btn btn-danger" type="button" data-remove>Remove</button>' : ''}
      </div>
    </form>`;
}

export async function render(body) {
  const [res, summary] = await Promise.all(['/api/trading/secrets', '/api/trading/summary']
    .map((path) => load(body, path, () => render(body))));
  if (!res || !summary || !body.isConnected) return;
  const group = (title, rows, secrets) => `
    <h2 class="subtitle">${title}</h2>
    ${rows ? `<section class="card stack t-tight">${rows}</section>` : ''}
    ${secrets.map(keyForm).join('')}`;
  body.innerHTML = `
    <p class="small muted">A saved key is never shown again. It is kept out of backups and exports.</p>
    ${group('Prices', priceRows(summary.status, res.secrets), res.secrets.filter((s) => !SIGNAL_KEYS.test(s.name)))}
    ${group('Crowd signals', signalRows(summary.status), res.secrets.filter((s) => SIGNAL_KEYS.test(s.name)))}
    <section class="card stack t-tight">
      <h2 class="subtitle">What it reads</h2>
      <p class="small">It searches and reads public web pages through the AI provider's web tools, and asks the crowd-signal services above. It does not get past logins or paywalls on web pages.</p>
    </section>`;

  for (const form of body.querySelectorAll('form[data-name]')) {
    const name = encodeURIComponent(form.dataset.name);
    const input = $('input', form);
    form.onsubmit = (e) => {
      e.preventDefault();
      attempt(async () => {
        const value = input.value.trim();
        if (!value) throw new Error('Paste a key first.');
        await api('PUT', `/api/trading/secrets/${name}`, { value });
        input.value = '';
        toast('Key saved');
        await render(body);
      });
    };
    const remove = $('[data-remove]', form);
    if (remove) remove.onclick = () => attempt(async () => {
      if (!await confirmSheet('Remove this key? The bot stops using this source until you add one again.', { confirmLabel: 'Remove' })) return;
      await api('DELETE', `/api/trading/secrets/${name}`);
      toast('Key removed');
      await render(body);
    });
  }
}
