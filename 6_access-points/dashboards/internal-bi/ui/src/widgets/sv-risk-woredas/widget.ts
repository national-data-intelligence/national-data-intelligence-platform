/**
 * Woredas furthest below target (Service §1).
 * One row per woreda that is below target on at least one indicator with a target: the
 * indicator where it is furthest below, the gap in points (direction-aware), and the woreda's
 * reporting completeness. Values are computed the same way as the indicator scorecard.
 * Two empty states are kept apart: "Not assessed" when no indicator in scope has a target
 * (targets_in_scope 0), and "none below target" when targets exist and every woreda meets
 * them. With no gap row the gateway sends one header row (woreda null) carrying the count.
 * DATA CONTRACT: woreda · region · indicator · gap_to_target_pts:num ·
 *   reporting_completeness_pct:num|null · targets_in_scope:int. reactsTo: geography · programme · period.
 * Rows arrive largest gap first and unpaged.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { numOrNull } from '../_shared/format';
import { regionName, levelName } from '../_shared/reference';

const def: WidgetDef = {
  id: 'sv-risk-woredas',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const all = await ctx.fetchData();
    const rows = (all ?? []).filter(r => r.woreda != null);
    if (!rows.length) {
      const nTargets = numOrNull(all?.[0]?.targets_in_scope);
      ctx.empty(nTargets === 0
        ? 'Not assessed: no indicator in this scope has a recorded target.'
        : `No ${levelName('admin3').toLowerCase()} below target${nTargets ? ` on the ${nTargets} indicator${nTargets === 1 ? '' : 's'} with a target` : ''} for the selected filters.`);
      return;
    }

    const shaped = rows.map(r => ({
      woreda: r.woreda ?? null,
      region: r.region ? regionName(String(r.region)) : null,
      indicator: r.indicator ?? null,
      gap: numOrNull(r.gap_to_target_pts),
      reporting_completeness: numOrNull(r.reporting_completeness_pct),
    }));
    const columns: TableColumn[] = [
      { id: 'woreda', label: levelName('admin3') },
      { id: 'region', label: levelName('admin1') },
      { id: 'indicator', label: 'Indicator' },
      { id: 'gap', label: 'Gap to target, points' },
      { id: 'reporting_completeness', label: 'Reporting completeness', format: 'pct' },
    ];

    ctx.el.innerHTML = `
      <div class="sv-rw-tbl"></div>`;
    const mount = ctx.el.querySelector<HTMLElement>('.sv-rw-tbl')!;
    return paginatedTable(mount, shaped, columns, ctx.theme, { search: true, sort: true });
  },
};
export default def;
