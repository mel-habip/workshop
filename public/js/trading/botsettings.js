// Bot settings sheet. Sends only the keys that changed.
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet } from '../core.js';

const INTERVALS = [10, 15, 20, 30];
const NUMBERS = [
  ['budget_month', 'Monthly AI budget ($)'],
  ['searches_per_day', 'Web searches per day'],
  ['fee_per_order', 'Fee per order (pot currency)'],
  ['slippage_bps', 'Slippage (hundredths of 1%)'],
  ['raw_keep_days', 'Keep full page text (days)'],
  ['starting_cash_usd', 'Starting cash, US pot (US$)'],
  ['starting_cash_cad', 'Starting cash, Canada pot (C$)'],
];

export function openBotSettings(settings, onSaved) {
  let interval = settings.interval_min;
  const sheet = openSheet(`
    <h2 class="title">Bot settings</h2>
    <div class="field"><span class="muted small">Minutes between checks</span>
      <div class="chips">${INTERVALS.map((n) => `<button class="chip t-chip${n === interval ? ' active' : ''}" data-int="${n}">${n}</button>`).join('')}</div></div>
    <div class="t-form">
      ${NUMBERS.map(([k, label]) => `<label class="field"><span>${esc(label)}</span>
        <input class="input num" type="number" inputmode="decimal" min="0" step="any" name="${k}" value="${esc(settings[k])}"></label>`).join('')}
      ${[['benchmark_usd', 'US index fund'], ['benchmark_cad', 'Canada index fund']].map(([k, label]) => `<label class="field"><span>${label}</span>
        <input class="input" name="${k}" autocapitalize="characters" autocomplete="off" spellcheck="false" value="${esc(settings[k])}"></label>`).join('')}
    </div>
    <label class="field"><span>Contact email</span>
      <input class="input" type="email" name="contact_email" autocomplete="email" value="${esc(settings.contact_email)}"></label>
    <p class="small muted">Sent to Wikipedia and the SEC with each request, as they ask of automated readers. Needed for those sources.</p>
    <p class="small muted">Slippage is how much worse than the quoted price each paper order fills. Starting cash only applies before the account has started. The two pots are never converted into each other.</p>
    <div class="row t-sticky">
      <button class="btn grow" data-no>Cancel</button>
      <button class="btn btn-primary grow" data-yes>Save</button>
    </div>`);
  for (const b of $$('[data-int]', sheet)) {
    b.onclick = () => {
      interval = Number(b.dataset.int);
      for (const o of $$('[data-int]', sheet)) o.classList.toggle('active', o === b);
    };
  }
  $('[data-no]', sheet).onclick = closeSheet;
  $('[data-yes]', sheet).onclick = () => attempt(async () => {
    const patch = {};
    if (interval !== settings.interval_min) patch.interval_min = interval;
    for (const [k, label] of NUMBERS) {
      const raw = $(`[name="${k}"]`, sheet).value.trim();
      if (raw === '' || !Number.isFinite(Number(raw))) throw new Error(`Enter a number for "${label}".`);
      if (Number(raw) !== settings[k]) patch[k] = Number(raw);
    }
    for (const k of ['benchmark_usd', 'benchmark_cad', 'contact_email']) {
      const v = $(`[name="${k}"]`, sheet).value.trim();
      if (v !== settings[k]) patch[k] = v;
    }
    if (Object.keys(patch).length) {
      await api('PUT', '/api/trading/settings', patch);
      toast('Saved');
    }
    closeSheet();
    await onSaved();
  });
}
