// Tapping a health score shows why it got it and the whole rubric (health.js). A dialog of its own, not a bottom
// sheet, so it opens on top of one without closing it. Anything with data-health="7" opens it.
import { esc, fmtNum, healthClass } from '../core.js';
import { RULES } from './health.js';

const rows = (list, sign) => list.map(([points, why]) => `<li><b class="num ${sign}">${esc(points)}</b><span>${esc(why)}</span></li>`).join('');

export function openHealthCard({ score, name, note }) {
  document.querySelector('.health-card')?.remove();
  const card = document.createElement('dialog');
  card.className = 'health-card';
  card.setAttribute('aria-label', 'Health score');
  card.innerHTML = `
    <div class="health-card-in">
      <div class="health-card-head">
        <span class="badge health-card-score ${healthClass(Number(score))}">${esc(score)}</span>
        <div class="grow">
          <h2>Health score</h2>
          ${name ? `<p class="small muted">${esc(name)}</p>` : ''}
        </div>
      </div>
      ${note ? `<p class="health-card-why">${esc(note)}</p>` : ''}
      <ul class="health-bands">
        ${RULES.bands.map(([range, what]) => `<li><span class="badge ${healthClass(Number.parseInt(range, 10))}">${esc(range)}</span><span>${esc(what)}</span></li>`).join('')}
      </ul>
      <h3 class="subtitle">How foods are scored</h3>
      <p class="small muted">Per 100 g, so eating more or less never changes it. Every food starts at 6.</p>
      <ul class="health-rules">${rows(RULES.up, 'up')}${rows(RULES.down, 'down')}</ul>
      <h3 class="subtitle">Drinks</h3>
      <p class="small">${esc(RULES.drinks)}</p>
      <h3 class="subtitle">Where a score comes from</h3>
      <p class="small muted">Foods from the USDA list are worked out by these rules. For other foods the AI is given the
        same rules and judges, so treat those as close rather than exact. Barcodes use the product's Nutri-Score
        (A 9, B 7, C 5, D 3, E 2). A day's score is the average, weighted by calories.</p>
      <button class="btn btn-block" type="button" data-close>Close</button>
    </div>`;
  card.addEventListener('click', (e) => { if (e.target === card || e.target.closest('[data-close]')) card.close(); });
  const leave = () => card.close();
  card.addEventListener('close', () => { window.removeEventListener('hashchange', leave); card.remove(); });
  window.addEventListener('hashchange', leave);
  document.body.append(card);
  card.showModal();
  card.querySelector('.health-card-in').scrollTop = 0;
}

function onTap(e) {
  const chip = e.target.closest?.('[data-health]');
  if (!chip || (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ')) return;
  // The chip sits inside rows that do something else when tapped.
  e.preventDefault();
  e.stopPropagation();
  openHealthCard({ score: fmtNum(Number(chip.dataset.health), 1), name: chip.dataset.healthName, note: chip.dataset.healthNote });
}
document.addEventListener('click', onTap, true);
document.addEventListener('keydown', onTap, true);
