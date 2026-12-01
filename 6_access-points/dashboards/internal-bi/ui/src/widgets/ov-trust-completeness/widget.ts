/**
 * Data coverage and quality: IDSR weekly reporting (Overview, card 1 of 4).
 * Woreda reports received over reports expected in the last complete week,
 * from the expected list (woredas assigned to the IDSR weekly form;
 * bi_idsr.mart_idsr_reporting_completeness). A woreda that sent no report
 * counts as missing; a report of zero cases counts as received. The card is
 * its title, a thick ring filled to the reporting rate with the rate in the
 * middle, and the change on the week before; the counts and the week sit in
 * the ring's tooltip.
 * DATA CONTRACT single row:
 *   value:num(%) . suffix . received:int . expected:int . delta_pts:num .
 *   week_start:date . week_end:date . spark:num[] (last 6 complete weeks)
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { escHtml } from '../_shared/details';
import { fmtCount, fmtDate, fmtNum, naHtml, numOrNull } from '../_shared/format';
import { TOOLTIPS } from '../_shared/tooltips/overview';
import { animateOnFirstView, shareColor, ringHtml } from './marks';

const def: WidgetDef = {
  id: 'ov-trust-completeness',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No IDSR reporting for the selected filters.'); return; }
    const t = ctx.theme;
    const v = numOrNull(r.value);
    const d = numOrNull(r.delta_pts);
    const facts = `${fmtCount(r.received)} of ${fmtCount(r.expected)} woredas reported, week of ${fmtDate(r.week_start)}.`;
    const center = `<span style="font-size:1.15rem;font-weight:800;letter-spacing:-.02em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1">${v === null ? naHtml() : `${fmtNum(v, 1)}${escHtml(r.suffix ?? '')}`}</span>`;
    const ring = ringHtml({ pct: v ?? 0, color: shareColor(t), t, center, tip: v === null ? '' : facts });
    const deltaColor = d === null || d >= 0 ? t.status.good : t.status.alert;
    ctx.el.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;height:100%;gap:.4rem">
        <div style="flex:1;display:flex;align-items:center;justify-content:center">${ring}</div>
        ${d === null ? '' : `<div style="font-size:.8rem;font-weight:600;color:${deltaColor}"><span data-tip-text="${escHtml(TOOLTIPS['ov-trust-completeness:change'])}">${d >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(d), 1)} pp vs prior week</span></div>`}
      </div>`;
    return animateOnFirstView(ctx.el, def.id);
  },
};
export default def;
