// XP history (#xp): where the level came from. Every bit of XP by day, newest first, with the level-ups marked.
// The server builds the level from this same list (server/fun.js, xpEvents), so the numbers always add up.
import { api, esc, $, todayStr, navigate, fmtDate } from '../core.js';

const PAGE = 30; // days drawn at a time

export async function render(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const data = await api('GET', `/api/fun/xp?today=${todayStr()}`);
  const n = (v) => esc(v.toLocaleString());

  view.innerHTML = `
    <div class="fun-top">
      <button class="btn btn-ghost btn-icon fun-back" data-back aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
      <h1 class="title grow">XP history</h1>
      <span class="muted small num">Level ${n(data.level.level)} · ${n(data.level.xp)} XP</span>
    </div>
    ${data.days.length ? `<section class="card">
      <span class="subtitle">Where it came from</span>
      <div class="fun-xp-sources">${data.sources.map((s) => `<div class="row between"><span>${esc(s.label)}</span><span class="num">${n(s.xp)}</span></div>`).join('')}</div>
      <p class="muted fun-rhythm-note">Worked out from what is logged now, so editing or deleting an entry changes its XP too.</p>
    </section>
    <div class="fun-xp-days" data-days></div>
    <button class="btn" data-more>Show earlier days</button>` : '<div class="empty">No XP yet. Log a food or a workout to start.</div>'}`;

  $('[data-back]', view).onclick = () => (history.length > 1 ? history.back() : navigate('#trophies'));
  if (!data.days.length) return;

  const dayHtml = (d) => `${d.level_ups.slice().reverse().map((u) => `<div class="fun-xp-up">⬆️ Level ${n(u.level)} · ${esc(u.title)}</div>`).join('')}
    <section class="card fun-xp-day">
      <div class="row between"><b>${esc(fmtDate(d.date))}</b><span class="num"><b>+${n(d.xp)}</b> <span class="muted small">→ ${n(d.total)}</span></span></div>
      ${d.items.map((i) => `<div class="fun-xp-item">
        <span aria-hidden="true">${esc(i.art)}</span>
        <span class="grow"><span>${esc(i.label)}</span>${i.detail ? `<small>${esc(i.detail)}</small>` : ''}</span>
        <span class="num">+${n(i.xp)}</span>
      </div>`).join('')}
    </section>`;

  const list = $('[data-days]', view);
  const more = $('[data-more]', view);
  let shown = 0;
  const showMore = () => {
    list.insertAdjacentHTML('beforeend', data.days.slice(shown, shown + PAGE).map(dayHtml).join(''));
    shown += PAGE;
    more.hidden = shown >= data.days.length;
  };
  more.onclick = showMore;
  showMore();
}
