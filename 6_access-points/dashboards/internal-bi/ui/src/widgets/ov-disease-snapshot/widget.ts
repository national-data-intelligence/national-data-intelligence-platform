/**
 * Data coverage and quality: Disease cases, last complete week (Overview, card 4 of 4).
 * New IDSR cases (all notifiable diseases) in the last complete week of the
 * reporting period, the same measure as Disease's "Cases, last complete week".
 * The week that runs past the period end is shown apart with its own label.
 * The badge counts diseases the EARS detector flags (an alarm in at least one
 * woreda) in that same week; the list names the top three with the region
 * where each peaks. The detector score orders the list in the gateway and is
 * not shown: it is not a probability.
 * DATA CONTRACT single row:
 *   new_cases:int . data_through:date . cases_partial_week:int|null .
 *   partial_week_start:date . partial_week_days:int . alert_count:int .
 *   top_alerts:[disease, region][] . alert_model:str
 * reactsTo: geography, programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { fmtCount, fmtDate, numOrNull } from '../_shared/format';
import { escHtml } from '../_shared/details';

const MODEL_NAME: Record<string, string> = { ears: 'EARS', outbreak: 'Farrington-style', seasonal: 'seasonal', ewars_lite: 'EWARS' };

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
      return `<div style="display:flex;align-items:center;gap:.5rem;height:24px;border-bottom:1px solid ${t.line}">
        <span style="font-weight:600;color:${t.ink[0]};font-size:.8rem;${clamp}">${disease}</span>
        <span style="color:${t.ink[3]};font-size:.74rem;flex:1;${clamp}">${region}</span>
      </div>`;
    }).join('');
    const alertCount = numOrNull(r.alert_count) ?? 0;
    const model = MODEL_NAME[String(r.alert_model ?? '')] || 'detector';
    const partial = numOrNull(r.cases_partial_week);
    ctx.el.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;gap:.45rem">
        <div style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:${t.ink[3]};white-space:nowrap">Week of ${escHtml(fmtDate(r.data_through))}</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin-top:-.25rem">
          <div style="font-size:1.95rem;font-weight:800;letter-spacing:-.025em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1.1">${fmtCount(r.new_cases)}</div>
          <span style="flex-shrink:0;padding:.2rem .6rem;border-radius:999px;background:${alertCount ? 'var(--alert-50)' : 'var(--paper-2)'};color:${alertCount ? t.status.alert : t.ink[2]};font-size:.72rem;font-weight:700">${alertCount} flagged</span>
        </div>
        <div style="font-size:.72rem;line-height:1.35;color:${t.ink[3]}">Diseases flagged by ${escHtml(model)} in at least one woreda</div>
        ${list ? `<div>${list}</div>` : ''}
        ${partial !== null ? `<div style="margin-top:auto;font-size:.72rem;line-height:1.35;color:${t.ink[3]}">Week of ${escHtml(fmtDate(r.partial_week_start))} (ends after the reporting period, not compared): ${fmtCount(partial)}</div>` : ''}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
