/**
 * Data coverage and quality: Cases, latest week (Overview, card 4 of 4).
 * New IDSR cases (all notifiable diseases) in the last complete week of the
 * reporting period, the same measure as Disease's "Cases, last complete week".
 * The badge counts diseases the EARS detector flags (an alarm in at least one
 * woreda) in that same week; the list names the top three with the region
 * where each peaks. The detector score orders the list in the gateway and is
 * not shown: it is not a probability. The week sits in the value's tooltip.
 * DATA CONTRACT single row:
 *   new_cases:int . data_through:date . cases_partial_week:int|null .
 *   partial_week_start:date . partial_week_days:int . alert_count:int .
 *   top_alerts:[disease, region][] . alert_model:str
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
    const alerts: any[] = Array.isArray(r.top_alerts) ? r.top_alerts : [];
    const clamp = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const list = alerts.slice(0, 3).map(a => {
      const disease = escHtml(a?.[0] ?? ''), region = escHtml(a?.[1] ?? '');
      return `<div style="display:flex;align-items:center;gap:.5rem;height:26px;border-bottom:1px solid ${t.line}">
        <span style="font-weight:600;color:${t.ink[0]};font-size:.8rem;${clamp}">${disease}</span>
        <span style="color:${t.ink[3]};font-size:.8rem;flex:1;${clamp}">${region}</span>
      </div>`;
    }).join('');
    const alertCount = numOrNull(r.alert_count) ?? 0;
    const facts = r.data_through ? `New cases in the week of ${fmtDate(r.data_through)}.` : '';
    ctx.el.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;gap:.55rem">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin-top:.25rem">
          <div data-tip-text="${escHtml(facts)}" style="font-size:1.95rem;font-weight:800;letter-spacing:-.025em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1.1">${fmtCount(r.new_cases)}</div>
          ${alertCount ? `<span data-tip-text="${escHtml(TOOLTIPS['ov-disease-snapshot:alerts'])}" style="flex-shrink:0;padding:.2rem .6rem;border-radius:999px;background:var(--alert-50);color:${t.status.alert};font-size:.8rem;font-weight:700">${alertCount} alert${alertCount === 1 ? '' : 's'}</span>` : ''}
        </div>
        ${list ? `<div style="margin-top:auto">${list}</div>` : ''}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
