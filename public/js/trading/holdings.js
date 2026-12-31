// "My holdings": what Mel really owns, typed in or read from a CSV, so the bot follows those stocks first.
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet } from '../core.js';
import { load, day, money, count, empty, bookOf } from './common.js';

const MAX_BYTES = 200 * 1024;
const UNIT = { USD: 'US$', CAD: 'C$' };
const price = (h) => (h.avg_cost == null ? '' : `${money(h.avg_cost, 2, UNIT[h.currency] ?? '$')} each`);
const shares = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 4 });
const amount = (h) => (h.shares == null ? '' : `${shares(h.shares)} ${h.shares === 1 ? 'share' : 'shares'}`);

export async function render(body) {
  const res = await load(body, '/api/trading/holdings', () => render(body));
  if (!res || !body.isConnected) return;
  const list = res.holdings;
  const refresh = async () => { if (body.isConnected) await render(body); };
  body.innerHTML = `
    <p class="small muted">Stocks you really own. The bot follows their news first and flags what matters under "For you". It cannot trade them, and its paper pots stay separate.</p>
    <p class="small muted">This list is sent to the AI provider as part of the bot's instructions. Symbols alone are enough: leave out share counts and costs if you prefer.</p>
    <div class="row">
      <button class="btn btn-primary grow" id="t-import">Import CSV</button>
      <button class="btn grow" id="t-add">Add one</button>
    </div>
    <section class="card t-listcard">${list.length ? list.map(row).join('') : empty('Nothing here yet. Import a CSV from your broker, or add a stock by hand.')}</section>
    ${list.length ? `<div class="row between"><span class="small muted">${esc(count(list.length, 'holding'))}, last changed ${esc(day(res.updated_at))}</span>
      <button class="btn btn-danger" id="t-clear">Clear all</button></div>` : ''}`;

  $('#t-import', body).onclick = () => openImport(list.length, refresh);
  $('#t-add', body).onclick = () => openForm(null, refresh);
  for (const b of $$('[data-id]', body)) b.onclick = () => openForm(list.find((h) => String(h.id) === b.dataset.id), refresh);
  const clear = $('#t-clear', body);
  if (clear) clear.onclick = () => attempt(async () => {
    if (!await confirmSheet(`Remove all ${count(list.length, 'holding')} from this list? Nothing happens to your real accounts.`, { confirmLabel: 'Clear all' })) return;
    await api('DELETE', '/api/trading/holdings');
    toast('List cleared');
    await refresh();
  });
}

function row(h) {
  return `
    <button class="list-item t-item t-held" data-id="${esc(h.id)}">
      <span class="grow">
        <span><b>${esc(h.symbol)}</b>${h.account ? ` <span class="muted small">${esc(h.account)}</span>` : ''}</span>
        ${h.name || h.note ? `<span class="muted t-meta t-clamp">${esc([h.name, h.note].filter(Boolean).join(' · '))}</span>` : ''}
      </span>
      <span class="t-right num"><span>${esc(amount(h))}</span><span class="muted">${esc(price(h))}</span></span>
    </button>`;
}

/* ---------- add or edit one ---------- */

function openForm(h, onSaved) {
  const text = (name, label, attrs = '') => `<label class="field"><span>${label}</span><input class="input" name="${name}" autocomplete="off" value="${esc(h?.[name])}" ${attrs}></label>`;
  const number = (name, label) => text(name, label, 'type="number" inputmode="decimal" min="0" step="any" placeholder="Optional"');
  const sheet = openSheet(`
    <h2 class="title">${h ? esc(h.symbol) : 'Add a holding'}</h2>
    <form class="stack">
      <div class="t-form">
        ${text('symbol', 'Symbol (Toronto: SHOP.TO)', 'autocapitalize="characters" spellcheck="false" required')}
        ${text('account', 'Account, like TFSA', 'maxlength="40" placeholder="Optional"')}
        ${number('shares', 'Shares')}
        ${number('avg_cost', 'Average cost per share')}
        <label class="field"><span>Currency of the cost</span><select class="select" name="currency">
          ${[['', 'Not set'], ['USD', 'US dollars'], ['CAD', 'Canadian dollars']].map(([v, l]) => `<option value="${v}"${(h?.currency ?? '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        ${text('name', 'Company', 'maxlength="80" placeholder="Optional"')}
        <div class="wide">${text('note', 'Note for the bot', 'maxlength="200" placeholder="Optional, e.g. long term"')}</div>
      </div>
      <p class="small muted">Do not enter account numbers. Anything that looks like one is removed from the account label.</p>
      <div class="row t-sticky">
        ${h ? '<button class="btn btn-danger" type="button" data-delete>Delete</button>' : ''}
        <button class="btn grow" type="button" data-no>Cancel</button>
        <button class="btn btn-primary grow" type="submit">Save</button>
      </div>
    </form>`);
  const form = $('form', sheet);
  const field = (name) => form.elements.namedItem(name);
  if (!h) {
    // A cost is nearly always in the currency of the listing, so suggest that until Mel picks another.
    let picked = false;
    field('currency').onchange = () => { picked = true; };
    field('symbol').oninput = (e) => { if (!picked) field('currency').value = !e.target.value.trim() ? '' : bookOf(e.target.value.trim()) === 'cad' ? 'CAD' : 'USD'; };
    field('symbol').focus();
  }
  $('[data-no]', sheet).onclick = closeSheet;
  form.onsubmit = (e) => {
    e.preventDefault();
    attempt(async () => {
      const values = {};
      for (const name of ['symbol', 'account', 'currency', 'name', 'note']) values[name] = field(name).value.trim();
      for (const name of ['shares', 'avg_cost']) values[name] = field(name).value.trim() === '' ? null : Number(field(name).value);
      if (h) await api('PATCH', `/api/trading/holdings/${encodeURIComponent(h.id)}`, values);
      // Adding one that is already there only changes what was filled in.
      else await api('POST', '/api/trading/holdings', Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '' && v !== null)));
      closeSheet();
      toast('Saved');
      await onSaved();
    });
  };
  const del = $('[data-delete]', sheet);
  if (del) del.onclick = () => attempt(async () => {
    if (!await confirmSheet(`Remove ${h.symbol} from this list?`, { confirmLabel: 'Remove' })) return;
    await api('DELETE', `/api/trading/holdings/${encodeURIComponent(h.id)}`);
    toast('Removed');
    await onSaved();
  });
}

/* ---------- import ---------- */

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error('That file could not be opened.'));
  reader.readAsText(file);
});

function openImport(existing, onSaved) {
  const sheet = openSheet(`
    <h2 class="title">Import CSV</h2>
    <p class="small muted">Export your holdings or positions from your broker as a CSV. You see what was understood before anything is saved.</p>
    <label class="btn btn-primary t-file">Pick a file<input type="file" accept=".csv,text/csv,text/plain"></label>
    <label class="field"><span>Or paste the text (a plain list of symbols works too)</span>
      <textarea class="textarea t-paste" spellcheck="false" autocapitalize="off" placeholder="Symbol,Quantity,Average cost&#10;ABC,10,25.50"></textarea></label>
    <div class="row"><button class="btn grow" data-no>Cancel</button><button class="btn grow" data-read>Read pasted text</button></div>`, { sticky: true });
  const preview = async (csv) => {
    const res = await api('POST', '/api/trading/holdings/import', { csv, mode: 'preview' });
    if (sheet.isConnected) openPreview(res, csv, existing, onSaved);
  };
  $('[data-no]', sheet).onclick = closeSheet;
  $('[type="file"]', sheet).onchange = (e) => attempt(async () => {
    const [file] = e.target.files;
    e.target.value = ''; // so that the same file can be picked again after a fix
    if (!file) return;
    if (file.size > MAX_BYTES) throw new Error('That file is too big for a list of holdings (the limit is 200 KB).');
    await preview(await readFile(file));
  });
  $('[data-read]', sheet).onclick = () => attempt(() => preview($('textarea', sheet).value));
}

const COLUMN = { symbol: 'Symbol', shares: 'Shares', avg_cost: 'Average cost', currency: 'Currency', account: 'Account', name: 'Company', exchange: 'Exchange' };

function openPreview(res, csv, existing, onSaved) {
  const good = res.rows.filter((r) => r.ok);
  const flagged = good.filter((r) => r.problem);
  const skipped = res.rows.filter((r) => !r.ok);
  const found = Object.entries(COLUMN).filter(([k]) => res.columns[k]);
  const missing = Object.entries(COLUMN).filter(([k]) => !res.columns[k]).map(([, label]) => label.toLowerCase());
  const line = (r) => `<li><b>${esc(r.symbol || r.name || 'No symbol')}</b> <span class="muted">line ${esc(r.line)}:</span> ${esc(r.problem)}</li>`;
  const sheet = openSheet(`
    <h2 class="title">${esc(count(good.length, 'holding'))} found</h2>
    <p class="small"><span class="muted">Read from:</span> ${found.map(([k, label]) => `${label} <span class="muted">(${esc(res.columns[k])})</span>`).join(', ')}.${missing.length ? ` <span class="muted">Not found: ${esc(missing.join(', '))}.</span>` : ''}</p>
    ${flagged.length ? `<div><h3 class="subtitle t-warn">Please check (${flagged.length})</h3><ul class="t-ul small">${flagged.map(line).join('')}</ul><p class="small muted">These are still imported. Tap one in the list afterwards to correct it.</p></div>` : ''}
    ${good.length ? `<table class="t-table num"><thead><tr><th>Will be imported</th><th>Shares</th><th>Average cost</th></tr></thead><tbody>
      ${good.map((r) => `<tr><td><b>${esc(r.symbol)}</b> <span class="muted small">${esc(r.account)}</span></td><td>${r.shares == null ? '-' : esc(shares(r.shares))}</td><td>${esc(r.avg_cost == null ? '-' : money(r.avg_cost, 2, UNIT[r.currency] ?? '$'))}</td></tr>`).join('')}
    </tbody></table>` : '<p class="t-warn">Nothing in this file can be imported.</p>'}
    ${skipped.length ? `<details class="t-why"${good.length ? '' : ' open'}><summary>Left out: ${esc(count(skipped.length, 'line'))}</summary><ul class="t-ul small">${skipped.map(line).join('')}</ul></details>` : ''}
    ${good.length && existing ? `<p class="small muted">Replace removes the ${esc(count(existing, 'holding'))} there now. Add keeps them and updates the ones in this file.</p>` : ''}
    <div class="stack t-tight t-sticky">
      ${good.length ? `<div class="row">
        <button class="btn grow" data-mode="replace">Replace my list</button>
        <button class="btn btn-primary grow" data-mode="merge">Add to my list</button>
      </div>` : ''}
      <button class="btn btn-ghost" data-no>${good.length ? 'Cancel, save nothing' : 'Close'}</button>
    </div>`, { sticky: true });
  $('[data-no]', sheet).onclick = closeSheet;
  const buttons = $$('[data-mode]', sheet);
  for (const b of buttons) {
    b.onclick = () => attempt(async () => {
      for (const x of buttons) x.disabled = true;
      try {
        const done = await api('POST', '/api/trading/holdings/import', { csv, mode: b.dataset.mode });
        closeSheet();
        toast(`Saved: ${count(done.holdings.length, 'holding')} on your list`);
      } finally {
        for (const x of buttons) x.disabled = false;
      }
      await onSaved();
    });
  }
}
