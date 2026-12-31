// Inline SVG charts for trading. No libraries.
import { esc } from '../core.js';
import { cash, day, cost } from './common.js';

/** Bot value vs index fund over time. points: [{at, equity, benchmark_value}] oldest first. */
export function equityChart(points, book) {
  if (!points || points.length < 2) return '<p class="muted small center">The chart appears after a couple of checks with prices.</p>';
  const W = 340, H = 130, padX = 4, top = 14, bottom = 16;
  const all = points.flatMap((p) => [p.equity, p.benchmark_value]).filter((v) => Number.isFinite(v));
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 1) { hi += 1; lo -= 1; }
  const x = (i) => padX + (i * (W - padX * 2)) / (points.length - 1);
  const y = (v) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bottom);
  const path = (key) => {
    let pen = false;
    return points.map((p, i) => {
      if (!Number.isFinite(p[key])) { pen = false; return ''; }
      const s = `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p[key]).toFixed(1)}`;
      pen = true;
      return s;
    }).join('');
  };
  return `
    <svg class="t-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${book === 'cad' ? 'Canadian' : 'US'} pot value compared with the index fund">
      <path class="t-line bench" d="${path('benchmark_value')}"/>
      <path class="t-line bot" d="${path('equity')}"/>
      <text class="t-axis" x="${padX}" y="9">${esc(cash(hi, book, 0))}</text>
      <text class="t-axis" x="${padX}" y="${H - bottom - 2}">${esc(cash(lo, book, 0))}</text>
      <text class="t-axis" x="${padX}" y="${H - 3}">${esc(day(points[0].at))}</text>
      <text class="t-axis" x="${W - padX}" y="${H - 3}" text-anchor="end">${esc(day(points[points.length - 1].at))}</text>
    </svg>
    <div class="t-legend small"><span><i class="bot"></i>Bot</span><span><i class="bench"></i>Index fund</span></div>`;
}

/** Daily AI cost bars. days: [{date, cost_usd}] oldest first. */
export function costBars(days) {
  if (!days?.some((d) => d.cost_usd > 0)) return '<p class="muted small">No spending yet.</p>';
  const W = 340, H = 90, gap = 2, chartH = H - 13;
  const max = Math.max(...days.map((d) => d.cost_usd), 1e-9);
  const bw = (W - gap * (days.length - 1)) / days.length;
  const short = (s) => day(`${s} 12:00:00`);
  return `<svg class="t-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="AI cost per day, last ${days.length} days">
    ${days.map((d, i) => {
      const h = d.cost_usd ? Math.max(2, (d.cost_usd / max) * (chartH - 14)) : 1;
      return `<rect class="t-bar" x="${(i * (bw + gap)).toFixed(1)}" y="${(chartH - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5"><title>${esc(short(d.date))}: ${esc(cost(d.cost_usd))}</title></rect>`;
    }).join('')}
    <text class="t-axis" x="0" y="9">most: ${esc(cost(max))} a day</text>
    <text class="t-axis" x="0" y="${H - 2}">${esc(short(days[0].date))}</text>
    <text class="t-axis" x="${W}" y="${H - 2}" text-anchor="end">${esc(short(days[days.length - 1].date))}</text>
  </svg>`;
}
