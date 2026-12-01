/**
 * Data coverage and quality: IDSR weekly reporting (Overview, card 1 of 4).
 * Woreda reports received over reports expected in the last complete week,
 * from the expected list (woredas assigned to the IDSR weekly form;
 * bi_idsr.mart_idsr_reporting_completeness). A woreda that sent no report
 * counts as missing; a report of zero cases counts as received. The card is
 * its title, the value and the change on the week before; the counts and the
 * week sit in the value's tooltip.
 * DATA CONTRACT single row:
 *   value:num(%) . suffix . received:int . expected:int . delta_pts:num .
 *   week_start:date . week_end:date . spark:num[] (last 6 complete weeks)
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { escHtml } from '../_shared/details';
import { fmtCount, fmtDate, fmtNum, naHtml, numOrNull } from '../_shared/format';
import { TOOLTIPS } from '../_shared/tooltips/overview';

const def: WidgetDef = {
  id: 'ov-trust-completeness',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No IDSR reporting for the selected filters.'); return; }
    const v = numOrNull(r.value);
    const d = numOrNull(r.delta_pts);
    const facts = `${fmtCount(r.received)} of ${fmtCount(r.expected)} woredas reported, week of ${fmtDate(r.week_start)}.`;
    return statCard(ctx.el, {
      value: v === null ? naHtml() : `<span data-tip-text="${escHtml(facts)}">${fmtNum(v, 1)}${escHtml(r.suffix ?? '')}</span>`,
      delta: d === null ? ''
        : `<span style="font-size:.8rem" data-tip-text="${escHtml(TOOLTIPS['ov-trust-completeness:change'])}">${d >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(d), 1)} pp vs prior week</span>`,
      deltaGood: d === null || d >= 0,
    }, ctx.theme);
  },
};
export default def;
