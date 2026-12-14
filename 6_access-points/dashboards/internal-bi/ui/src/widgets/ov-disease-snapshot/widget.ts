/**
 * Data coverage and quality: Cases, latest week (Overview, card 4 of 4).
 * New IDSR cases (all notifiable diseases) in the last complete week of the
 * reporting period, the same measure as Disease's "Cases, last complete week".
 * The badge counts diseases the EARS detector flags (an alarm in at least one
 * woreda) in that same week. Below the total, up to three flagged diseases as
 * thick horizontal bars of their cases that week, in adjacent blue shades;
 * the cases and the region where each alarm peaks sit in the bar's tooltip.
 * The detector score orders the gateway's top three and is not shown: it is
 * not a probability. The week sits in the total's tooltip.
 * DATA CONTRACT single row:
 *   new_cases:int . data_through:date . cases_partial_week:int|null .
 *   partial_week_start:date . partial_week_days:int . alert_count:int .
 *   top_alerts:[disease, region, cases?][] . alert_model:str
 * The third element of a top_alerts entry is the disease's cases in the week
 * (a string, as Trino arrays are of one type). Without it no bar length can
 * be drawn, so the card lists the diseases with their regions instead.
 * reactsTo: geography, programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { fmtCount, fmtDate, numOrNull } from '../_shared/format';
import { escHtml } from '../_shared/details';
import { TOOLTIPS } from '../_shared/tooltips/overview';

const def: WidgetDef = {
  id: 'ov-disease-snapshot',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No disease snapshot for the selected filters.'); return; }
    const t = ctx.theme;
    const week = r.data_through ? fmtDate(r.data_through) : '';
    const alerts = (Array.isArray(r.top_alerts) ? r.top_alerts : []).slice(0, 3).map((a: any) => ({
      disease: String(a?.[0] ?? ''), region: String(a?.[1] ?? ''), cases: numOrNull(a?.[2]),
    }));
    const clamp = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const withCases = alerts.length > 0 && alerts.every(a => a.cases !== null);
    let list = '';
    if (withCases) {
      // Thick bars, longest first, scaled to the largest of the three.
      const rows = alerts.slice().sort((a, b) => (b.cases as number) - (a.cases as number));
      const max = Math.max(1, ...rows.map(a => a.cases as number));
      // One accent hue; the track is a lighter step of the same hue.
      const color = t.navy['700'];
      list = rows.map((a) => {
        const tip = `${a.disease}: ${fmtCount(a.cases)} cases${week ? ` in the week of ${week}` : ''}.`
          + (a.region ? ` The alarm is highest in ${a.region}.` : '');
        const pct = Math.max(3, (100 * (a.cases as number)) / max);
        return `<div class="ovg-bar" data-tip-text="${escHtml(tip)}">
          <span class="ovg-bar-name" style="${clamp}">${escHtml(a.disease)}</span>
          <span class="ovg-bar-track" style="background:color-mix(in srgb, ${color} 14%, transparent)"><i style="width:${pct}%;background:${color}"></i></span>
          <span class="ovg-bar-n">${fmtCount(a.cases)}</span>
        </div>`;
      }).join('');
    } else {
      list = alerts.map(a => `<div style="display:flex;align-items:center;gap:.5rem;height:26px;border-bottom:1px solid ${t.line}">
          <span style="font-weight:600;color:${t.ink[0]};font-size:.8rem;${clamp}">${escHtml(a.disease)}</span>
          <span style="color:${t.ink[3]};font-size:.8rem;flex:1;${clamp}">${escHtml(a.region)}</span>
        </div>`).join('');
    }
    const alertCount = numOrNull(r.alert_count) ?? 0;
    const facts = week ? `New cases in the week of ${week}.` : '';
    // Header row: alerts badge then the total, right-aligned like the figures
    // on the left half; the flagged diseases below as the page's only bars.
    ctx.el.innerHTML = `
      <div class="ovg-dz">
        <div class="ovg-dz-head">
          ${alertCount ? `<span class="ovg-alerts" data-tip-text="${escHtml(TOOLTIPS['ov-disease-snapshot:alerts'])}" style="color:${t.status.alert}">${alertCount} alert${alertCount === 1 ? '' : 's'}</span>` : ''}
          <div class="ovg-fig" data-tip-text="${escHtml(facts)}">${fmtCount(r.new_cases)}</div>
        </div>
        ${list ? `<div class="ovg-dz-list">${list}</div>` : ''}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
