/**
 * Data coverage and quality: IDSR weekly reporting (Overview, card 1 of 4).
 * Woreda reports received over reports expected in the last complete week,
 * from the expected list (woredas assigned to the IDSR weekly form;
 * bi_idsr.mart_idsr_reporting_completeness). A woreda that sent no report
 * counts as missing; a report of zero cases counts as received.
 * DATA CONTRACT single row:
 *   value:num(%) . suffix . received:int . expected:int . delta_pts:num .
 *   week_start:date . week_end:date . spark:num[] (last 6 complete weeks)
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { fmtCount, fmtDate, fmtNum, naHtml, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-completeness',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No IDSR reporting for the selected filters.'); return; }
    const v = numOrNull(r.value);
    const d = numOrNull(r.delta_pts);
    const spark = Array.isArray(r.spark) ? r.spark.map((x: unknown) => Number(x)).filter((x: number) => Number.isFinite(x)) : [];
    return statCard(ctx.el, {
      subtitle: `Woreda reports received of those expected, week of ${fmtDate(r.week_start)}`,
      value: v === null ? naHtml() : `${fmtNum(v, 1)}${r.suffix ?? ''}`,
      note: `${fmtCount(r.received)} of ${fmtCount(r.expected)} expected reports`,
      delta: d === null ? '' : `${d > 0 ? '+' : d < 0 ? '-' : ''}${fmtNum(Math.abs(d), 1)} points on the week before`,
      deltaGood: d === null || d >= 0,
      spark: spark.length > 1 ? spark : undefined,
    }, ctx.theme);
  },
};
export default def;
