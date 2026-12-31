// Plate calculator sheet: which plates go on each side of the bar. The bar and the plates Mel's gym has are
// remembered on the phone (localStorage), separately for kg and lb.
import { esc, $, $$, openSheet, closeSheet, gymUnit, fmtNum } from '../core.js';
import { num } from './common.js';
import { PLATES, BARS, loadBar, sideText } from './plates.js';

const keyOf = (unit) => `gym.plates.${unit}`;
function loadKit(unit) {
  const kit = { bar: BARS[unit][0], plates: [...PLATES[unit]] };
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(unit)) || 'null');
    if (BARS[unit].includes(saved?.bar)) kit.bar = saved.bar;
    if (Array.isArray(saved?.plates)) kit.plates = PLATES[unit].filter((p) => saved.plates.includes(p));
  } catch { /* unreadable: start from the defaults */ }
  return kit;
}

/** weight: a number in the gym unit, or null. onUse(weight): optional, adds a button that puts the weight back into the set. */
export function openPlateSheet({ weight = null, title = '', onUse = null } = {}) {
  const unit = gymUnit();
  const kit = loadKit(unit);
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Plates${title ? ` · ${esc(title)}` : ''}</h2>
    <label class="field"><span>Total weight, bar included (${unit})</span>
      <input class="input g-input" data-total inputmode="decimal" autocomplete="off" value="${weight ? fmtNum(weight, 2) : ''}"></label>
    <div class="g-plates" data-out aria-live="polite"></div>
    <div class="subtitle">Bar</div>
    <div class="row wrap g-tight">${BARS[unit].map((b) => `<button class="chip" data-bar="${b}">${b} ${unit}</button>`).join('')}</div>
    <div class="subtitle">Plates your gym has</div>
    <div class="row wrap g-tight">${PLATES[unit].map((p) => `<button class="chip" data-plate="${p}">${p}</button>`).join('')}</div>
    <div class="row">
      <button class="btn grow" data-close>Close</button>
      ${onUse ? '<button class="btn btn-primary grow" data-use hidden></button>' : ''}
    </div>`);
  const input = $('[data-total]', sheet);
  const out = $('[data-out]', sheet);
  const use = $('[data-use]', sheet);
  let result = null;

  function paint() {
    for (const [attr, on] of [['bar', (v) => v === kit.bar], ['plate', (v) => kit.plates.includes(v)]]) {
      for (const b of $$(`[data-${attr}]`, sheet)) {
        const active = on(Number(b.dataset[attr]));
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      }
    }
    const typed = num(input.value);
    result = loadBar(typed, kit.bar, kit.plates, unit);
    if (!result) {
      out.innerHTML = `<p class="muted small">${typed ? 'That is not a weight a bar can carry.' : 'Type the weight you want to lift.'}</p>`;
    } else {
      const { side, total, exact } = result;
      const biggest = PLATES[unit][0];
      const note = exact ? '' : typed < kit.bar ? `The bar alone is ${kit.bar} ${unit}.` : `Closest with these plates: ${fmtNum(total, 2)} ${unit}.`;
      out.innerHTML = `
        <div class="g-bar" aria-hidden="true"><i class="g-bar-rod"></i>${side.map((p) => `<b class="num" style="height:${Math.round(34 + 50 * Math.sqrt(p / biggest))}px">${p}</b>`).join('')}<i class="g-bar-end"></i></div>
        <div class="g-plates-text"><span class="muted small">Each side</span> <strong class="num">${side.length ? esc(sideText(side)) : 'nothing, just the bar'}</strong></div>
        ${note ? `<div class="small g-plates-note">${esc(note)}</div>` : ''}`;
    }
    if (use) {
      use.hidden = !result || (weight != null && Math.abs(result.total - weight) < 0.01);
      if (result) use.textContent = `Use ${fmtNum(result.total, 2)} ${unit}`;
    }
  }
  function changed() {
    try { localStorage.setItem(keyOf(unit), JSON.stringify(kit)); } catch { /* private mode: works for this sheet */ }
    paint();
  }

  input.oninput = paint;
  input.onfocus = () => input.select?.();
  for (const b of $$('[data-bar]', sheet)) b.onclick = () => { kit.bar = Number(b.dataset.bar); changed(); };
  for (const b of $$('[data-plate]', sheet)) {
    b.onclick = () => {
      const p = Number(b.dataset.plate);
      kit.plates = PLATES[unit].filter((x) => (x === p ? !kit.plates.includes(x) : kit.plates.includes(x)));
      changed();
    };
  }
  $('[data-close]', sheet).onclick = closeSheet;
  if (use) use.onclick = () => { closeSheet(); onUse(result.total); };
  paint();
}
