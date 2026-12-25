// Small inline-SVG charts for the gym screens. No libraries.
import { esc, fmtDate, fmtNum, parseDate, gymUnit } from '../core.js';
import { fmtVol } from './common.js';

/** Line chart with a change label. points: [{date, value}] oldest first (2+). `unit` is plain text. */
export function lineChart(points, unit, { height = 120, invertGood = false } = {}) {
  const W = 320, H = height, padX = 8, top = 18, bottom = 16;
  const values = points.map((p) => p.value);
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i) => padX + (i * (W - padX * 2)) / (points.length - 1);
  const y = (v) => top + (1 - (v - lo) / span) * (H - top - bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)} ${H - bottom} L${x(0).toFixed(1)} ${H - bottom} Z`;
  const first = points[0], last = points[points.length - 1];
  const change = last.value - first.value;
  const good = invertGood ? change <= 0 : change >= 0;
  const u = esc(unit);
  return `
    <div class="row between small">
      <span class="muted num">${esc(fmtNum(lo))} – ${esc(fmtNum(hi))} ${u}</span>
      <strong class="num ${good ? 'g-up' : 'g-down'}">${change > 0 ? '+' : ''}${esc(fmtNum(change))} ${u}</strong>
    </div>
    <svg class="g-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Progress over time">
      <path class="g-chart-area" d="${area}"/>
      <path class="g-chart-line" d="${line}"/>
      ${points.length <= 40 ? points.map((p, i) => `<circle class="g-chart-dot" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${i === points.length - 1 ? 3.5 : 2}"/>`).join('') : ''}
      <text class="g-chart-label" x="${x(points.length - 1).toFixed(1)}" y="${Math.max(11, y(last.value) - 7).toFixed(1)}" text-anchor="end">${esc(fmtNum(last.value))}</text>
      <text class="g-chart-axis" x="${padX}" y="${H - 3}">${esc(fmtDate(first.date))}</text>
      <text class="g-chart-axis" x="${W - padX}" y="${H - 3}" text-anchor="end">${esc(fmtDate(last.date))}</text>
    </svg>`;
}

/** Tiny line without labels, for cards. points: [{date, value}] oldest first; x spaced by date. */
export function sparkline(points, { width = 120, height = 36 } = {}) {
  if (points.length < 2) return '';
  const t = points.map((p) => parseDate(p.date).getTime());
  const t0 = t[0], tSpan = t[t.length - 1] - t0 || 1;
  const values = points.map((p) => p.value);
  const lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || 1;
  const x = (i) => 2 + ((t[i] - t0) / tSpan) * (width - 4);
  const y = (v) => 3 + (1 - (v - lo) / span) * (height - 6);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const lx = x(points.length - 1), ly = y(points[points.length - 1].value);
  return `<svg class="g-spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">
    <path class="g-chart-line" d="${d}"/><circle class="g-chart-dot" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.5"/></svg>`;
}

/** Weekly volume bars. weeks: [{start, volume}] oldest first; the last one is the current week. */
export function weekBars(weeks, { width = 170, height = 84 } = {}) {
  const max = Math.max(1, ...weeks.map((w) => w.volume));
  const n = weeks.length;
  const gap = 3;
  const bw = (width - gap * (n - 1)) / n;
  const chartH = height - 12;
  const bars = weeks.map((w, i) => {
    const h = w.volume ? Math.max(2, (w.volume / max) * (chartH - 12)) : 1;
    const cls = i === n - 1 ? 'g-bar now' : 'g-bar';
    return `<rect class="${cls}" x="${(i * (bw + gap)).toFixed(1)}" y="${(chartH - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2"><title>${esc(fmtDate(w.start))}: ${esc(fmtVol(w.volume))} ${gymUnit()}</title></rect>`;
  }).join('');
  return `<svg class="g-bars" viewBox="0 0 ${width} ${height}" role="img" aria-label="Weekly volume, last ${n} weeks">
    ${bars}
    <text class="g-chart-axis" x="0" y="${height - 1}">${esc(shortDate(weeks[0].start))}</text>
    <text class="g-chart-axis" x="${width}" y="${height - 1}" text-anchor="end">This wk</text>
    <text class="g-chart-axis" x="${width}" y="8" text-anchor="end">${esc(fmtVol(max))} ${gymUnit()}</text>
  </svg>`;
}

const shortDate = (s) => parseDate(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** 12 x 7 consistency grid (columns are Monday-first weeks). days: 84 entries oldest first. */
export function consistencyGrid(days, today) {
  const max = Math.max(1, ...days.map((d) => d.sets));
  const cells = days.map((d) => {
    let level = 0;
    if (d.workouts) level = d.sets === 0 ? 1 : Math.min(4, 1 + Math.floor((d.sets / max) * 3.99));
    const future = d.date > today;
    const label = `${fmtDate(d.date)}: ${d.workouts ? `${d.sets} sets` : 'rest'}`;
    return `<i class="g-cell l${level}${d.date === today ? ' today' : ''}${future ? ' future' : ''}" title="${esc(label)}"></i>`;
  }).join('');
  return `<div class="g-grid" role="img" aria-label="Workouts per day, last 12 weeks">${cells}</div>`;
}
