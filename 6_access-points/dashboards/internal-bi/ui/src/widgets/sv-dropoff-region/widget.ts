/**
 * Gaps between maternal services by region (Service §2).
 * Per region, the gap between consecutive DHIS2 maternal services (ANC1 to ANC4, ANC4 to skilled
 * birth, skilled birth to PNC1) in points of ANC1, over the period window. The three gaps add up
 * to 100 minus PNC1 as % of ANC1. Separate counts, not a followed cohort. A negative gap means the
 * later service recorded more than the earlier one; when one occurs a one-line note says so.
 * DATA CONTRACT: region · anc1_anc4_gap_pts · anc4_sba_gap_pts · sba_pnc1_gap_pts ·
 *   total_gap_pts (num|null). reactsTo: geography · period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { stackedBar } from '../_shared/charts';
import { numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

const def: WidgetDef = {
  id: 'sv-dropoff-region',
  reactsTo: ['geography', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No regional maternal service data for the selected filters.'); return; }
    const t = ctx.theme;
    const cats = rows.map(r => regionName(String(r.region ?? '-')));
    const keys = ['anc1_anc4_gap_pts', 'anc4_sba_gap_pts', 'sba_pnc1_gap_pts'];
    const negative = rows.some(r => keys.some(k => (numOrNull(r[k]) ?? 0) < 0));
    ctx.el.innerHTML = `<div class="sv-do-mount"></div>${negative
      ? `<div style="font-size:.72rem;color:${t.ink[3]};margin-top:.3rem">Bars left of zero: the later service recorded more than the earlier one.</div>`
      : ''}`;
    return stackedBar(ctx.el.querySelector('.sv-do-mount') as HTMLElement, {
      categories: cats,
      series: [
        { name: 'ANC1 to ANC4, points', data: rows.map(r => numOrNull(r.anc1_anc4_gap_pts)) as number[], color: t.navy['700'] },
        { name: 'ANC4 to skilled birth, points', data: rows.map(r => numOrNull(r.anc4_sba_gap_pts)) as number[], color: t.navy['500'] },
        { name: 'Skilled birth to PNC1, points', data: rows.map(r => numOrNull(r.sba_pnc1_gap_pts)) as number[], color: t.ink[3] },
      ],
    }, t, { rowHeight: 26, barWidth: 14, legendTop: true });
  },
};
export default def;
