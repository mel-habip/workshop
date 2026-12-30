// Favourites (one-tap re-log of one food or a whole meal, no AI) and the "Quick log" manage sheet, which
// also lists the remembered foods ("your usuals") the AI is shown, so Mel can see and forget them.
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet } from '../core.js';
import { ICON, MEAL_LABEL, kcal, macroLine, busyButton } from './common.js';

/** Favourite chips for the quick-log row (before the "log again" chips). */
export function favChipsHtml(favs, busy) {
  return favs.map((f) => {
    const n = f.items.length;
    const label = `Log favourite ${f.name}, ${n} item${n === 1 ? '' : 's'}, ${kcal(f.calories)} kcal`;
    return `
      <button class="chip food-chip is-fav" type="button" data-act="fav-log" data-id="${esc(f.id)}" aria-label="${esc(label)}" ${busy.has(f.id) ? 'disabled' : ''}>
        <span class="food-chip-star">${ICON.star}</span>
        <span class="food-chip-name">${esc(f.name)}</span>
        <span class="food-chip-kcal num">${kcal(f.calories)}</span>
      </button>`;
  }).join('');
}

function uniqueName(base, taken) {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i += 1) if (!lower.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
  return base;
}

/**
 * Star entries as a favourite. `entries` are the day's entries of one meal; `selected` the ids ticked at
 * the start (one entry from the edit sheet, or all of them from the meal header). ctx: { favorites, saved() }.
 */
export function openSaveFavoriteSheet({ entries, selected, meal }, ctx) {
  const picked = new Set(selected);
  const taken = (ctx.favorites || []).map((f) => f.name);
  const one = entries.length === 1 || picked.size === 1;
  const first = entries.find((e) => picked.has(e.id));
  const suggested = uniqueName(one && first ? first.name : `Usual ${MEAL_LABEL[meal].toLowerCase()}`, taken);
  let saving = false;

  const sheet = openSheet(`
    <h2 class="food-sheet-title">Save as favourite</h2>
    <label class="field"><span>Name</span>
      <input class="input" data-name type="text" maxlength="60" autocapitalize="sentences" value="${esc(suggested)}">
    </label>
    ${entries.length > 1 ? `<span class="subtitle">${esc(MEAL_LABEL[meal])} foods to include</span>` : ''}
    <div class="list food-fav-pick">
      ${entries.map((e) => `
        <label class="list-item food-fav-row">
          <input type="checkbox" data-pick="${esc(e.id)}" ${picked.has(e.id) ? 'checked' : ''}>
          <span class="grow">
            <span class="food-entry-name">${esc(e.name)}</span>
            ${e.quantity ? `<span class="small muted food-entry-qty">${esc(e.quantity)}</span>` : ''}
          </span>
          <span class="num small"><strong>${kcal(e.calories)}</strong></span>
        </label>`).join('')}
    </div>
    <button class="btn btn-primary btn-block" type="button" data-save></button>
    <p class="small muted">Favourites sit at the front of Quick log. One tap logs them again, no AI.</p>`);
  const saveBtn = $('[data-save]', sheet);
  const nameIn = $('[data-name]', sheet);
  const draw = () => {
    const chosen = entries.filter((e) => picked.has(e.id));
    const total = chosen.reduce((s, e) => s + (Number(e.calories) || 0), 0);
    saveBtn.disabled = !chosen.length || saving;
    if (!saving) saveBtn.innerHTML = chosen.length ? `${ICON.star}<span>Save ${chosen.length > 1 ? `${chosen.length} foods · ` : ''}${kcal(total)} kcal</span>` : 'Pick at least one food';
  };
  sheet.addEventListener('change', (e) => {
    const box = e.target.closest('[data-pick]');
    if (!box) return;
    const id = Number(box.dataset.pick);
    if (box.checked) picked.add(id); else picked.delete(id);
    draw();
  });
  saveBtn.onclick = async () => {
    const name = nameIn.value.trim();
    if (!name) { toast('Give the favourite a name.', { error: true }); nameIn.focus(); return; }
    const ids = entries.filter((e) => picked.has(e.id)).map((e) => e.id);
    if (!ids.length || saving) return;
    saving = true;
    busyButton(saveBtn, 'Saving...');
    const fav = await attempt(() => api('POST', '/api/food/favorites', { name, entry_ids: ids }));
    saving = false;
    if (!fav) { draw(); return; }
    if (sheet.isConnected) closeSheet();
    toast(`Saved "${fav.name}" as a favourite`);
    ctx.saved(fav);
  };
  draw();
}

/* ---------- Manage sheet: favourites + your usuals ---------- */

/** ctx: { tab: 'fav' | 'mem', changed() } - changed() runs after a rename or delete. */
export function openManageSheet(ctx) {
  let tab = ctx.tab || 'fav';
  let favs = null;
  let foods = null;
  let filter = '';
  let renaming = 0;
  let closed = false;

  const sheet = openSheet(`
    <div class="food-trend-head">
      <h2 class="food-sheet-title grow">Quick log</h2>
      <div class="food-trend-ranges" role="tablist">
        <button class="chip" type="button" data-tab="fav" role="tab">Favourites</button>
        <button class="chip" type="button" data-tab="mem" role="tab">Your usuals</button>
      </div>
    </div>
    <div data-body class="food-manage"></div>`, { onClose: () => { closed = true; } });
  const body = $('[data-body]', sheet);

  async function load() {
    body.innerHTML = '<div class="food-trend-state"><span class="spinner"></span><span>Loading...</span></div>';
    const [f, m] = await Promise.all([
      attempt(() => api('GET', '/api/food/favorites')),
      attempt(() => api('GET', '/api/food/memory')),
    ]);
    if (closed) return;
    favs = f ? f.favorites || [] : [];
    foods = m ? m.foods || [] : [];
    draw();
  }

  function favHtml() {
    if (!favs.length) {
      return `<p class="food-manage-empty small muted">No favourites yet. Tap the ${ICON.star} on a meal, or on a food's edit sheet, to save it for one-tap logging.</p>`;
    }
    return `<div class="list">${favs.map((f) => (renaming === f.id ? `
      <form class="food-manage-row is-editing" data-rename-form="${esc(f.id)}">
        <input class="input grow" data-rename-input type="text" maxlength="60" value="${esc(f.name)}" aria-label="New name">
        <button class="btn btn-primary" type="submit">Save</button>
      </form>` : `
      <div class="food-manage-row">
        <div class="grow">
          <div class="food-entry-name">${esc(f.name)}</div>
          <div class="small muted food-manage-sub">${esc(f.items.map((it) => it.name).join(' · '))}</div>
        </div>
        <span class="num small food-manage-kcal"><strong>${kcal(f.calories)}</strong></span>
        <button class="btn btn-ghost btn-icon" type="button" data-rename="${esc(f.id)}" aria-label="${esc(`Rename ${f.name}`)}">${ICON.pencil}</button>
        <button class="btn btn-ghost btn-icon" type="button" data-fav-del="${esc(f.id)}" aria-label="${esc(`Delete ${f.name}`)}">${ICON.close}</button>
      </div>`)).join('')}</div>`;
  }

  function memHtml() {
    const q = filter.trim().toLowerCase();
    const list = q ? foods.filter((f) => f.name.toLowerCase().includes(q)) : foods;
    const intro = '<p class="small muted">The AI reuses these numbers, scaled to the amount. Fix an estimate to make it yours; × forgets one.</p>';
    if (!foods.length) return `${intro}<p class="food-manage-empty small muted">Nothing remembered yet.</p>`;
    return `${intro}
      ${foods.length > 8 ? `<input class="input food-manage-filter" data-filter type="search" placeholder="Filter ${foods.length} foods" value="${esc(filter)}" aria-label="Filter remembered foods">` : ''}
      <div class="list" data-mem-list>${list.map((f) => `
        <div class="food-manage-row">
          <div class="grow">
            <div class="food-manage-title"><span class="food-entry-name">${esc(f.name)}</span>${f.source === 'corrected' ? '<span class="food-tag is-edited">yours</span>' : '<span class="food-tag">saved</span>'}</div>
            <div class="food-entry-meta small">
              ${f.quantity ? `<span class="food-entry-qty muted">${esc(f.quantity)}</span>` : ''}${macroLine(f)}
              <span class="muted">×${esc(f.times_used)}</span>
            </div>
          </div>
          <span class="num small food-manage-kcal"><strong>${kcal(f.calories)}</strong></span>
          <button class="btn btn-ghost btn-icon" type="button" data-mem-del="${esc(f.id)}" aria-label="${esc(`Forget ${f.name}`)}">${ICON.close}</button>
        </div>`).join('') || '<p class="food-manage-empty small muted">No match.</p>'}</div>`;
  }

  function draw() {
    if (closed) return;
    for (const c of $$('[data-tab]', sheet)) {
      const on = c.dataset.tab === tab;
      c.classList.toggle('active', on);
      c.setAttribute('aria-selected', String(on));
      const n = c.dataset.tab === 'fav' ? favs?.length : foods?.length;
      c.textContent = `${c.dataset.tab === 'fav' ? 'Favourites' : 'Your usuals'}${n ? ` ${n}` : ''}`;
    }
    if (!favs) return;
    body.innerHTML = tab === 'fav' ? favHtml() : memHtml();
    if (renaming) $('[data-rename-input]', body)?.focus();
  }

  sheet.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { tab = t.dataset.tab; renaming = 0; draw(); return; }
    const rn = e.target.closest('[data-rename]');
    if (rn) { renaming = Number(rn.dataset.rename); draw(); return; }
    const fd = e.target.closest('[data-fav-del]');
    if (fd) {
      const f = favs.find((x) => x.id === Number(fd.dataset.favDel));
      if (!f) return;
      const ok = await confirmSheet(`Delete the favourite "${f.name}"? Logged food stays as it is.`);
      if (!ok) { openManageSheet({ ...ctx, tab: 'fav' }); return; }
      if (await attempt(() => api('DELETE', `/api/food/favorites/${f.id}`))) { toast('Favourite deleted'); ctx.changed(); }
      openManageSheet({ ...ctx, tab: 'fav' });
      return;
    }
    const md = e.target.closest('[data-mem-del]');
    if (md) {
      const id = Number(md.dataset.memDel);
      md.disabled = true;
      // Small and easy to rebuild (the next fix re-creates it), so no confirm step.
      if (await attempt(() => api('DELETE', `/api/food/memory/${id}`))) {
        foods = foods.filter((f) => f.id !== id);
        toast('Forgotten');
        draw();
      } else md.disabled = false;
    }
  });
  sheet.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-rename-form]');
    if (!form) return;
    e.preventDefault();
    const id = Number(form.dataset.renameForm);
    const name = $('[data-rename-input]', form).value.trim();
    if (!name) { toast('Give the favourite a name.', { error: true }); return; }
    const res = await attempt(() => api('PATCH', `/api/food/favorites/${id}`, { name }));
    if (!res) return;
    favs = favs.map((f) => (f.id === id ? res : f));
    renaming = 0;
    draw();
    ctx.changed();
  });
  sheet.addEventListener('input', (e) => {
    if (!e.target.matches('[data-filter]')) return;
    filter = e.target.value;
    const pos = e.target.selectionStart;
    draw();
    const f = $('[data-filter]', body);
    if (f) { f.focus(); f.setSelectionRange(pos, pos); }
  });

  draw();
  load();
}

