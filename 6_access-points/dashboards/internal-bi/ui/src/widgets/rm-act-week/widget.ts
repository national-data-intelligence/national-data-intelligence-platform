/** Outbreaks and response stock (Where to intervene): one row per outbreak x
 *  response commodity from bi_supply.mart_supply_outbreak_response, ordered by
 *  the concern's priority band, then the commodity's months of stock, then
 *  cases. Band and reason come from mart_priority_concern, the same rules as
 *  the Overview. supply_status 'no_countermeasure' is an honest absence (no
 *  tracked commodity answers that disease), never missing data. Follows the
 *  region and programme filters. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'rm-act-week',
  reactsTo: ['geography', 'programme'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No active outbreak signal in the current scope.'); return; }
    const shaped = rows.map(r => ({
      priority: r.priority_band ?? null,
      region: regionName(r.region_id),
      disease: r.disease_label ?? r.disease_code ?? null,
      cases: numOrNull(r.cases_4w),
      commodity: r.commodity_name ?? 'No tracked countermeasure',
      role: r.commodity_role ?? null,
      mos: r.mos == null ? null : Number(r.mos).toFixed(1),
      status: r.supply_status == null ? null : String(r.supply_status).replace(/_/g, ' '),
      reason: r.priority_reason ?? null,
    }));
    return paginatedTable(ctx.el, shaped, [
      { id: 'priority', label: 'Priority', format: 'pill', tone: { Immediate: 'alert', 'This week': 'watch', Monitor: 'neutral' } },
      { id: 'region', label: 'Region' },
      { id: 'disease', label: 'Disease' },
      { id: 'cases', label: 'Cases, last 4 weeks' },
      { id: 'commodity', label: 'Response commodity' },
      { id: 'role', label: 'Role', format: 'pill' },
      { id: 'mos', label: 'Months of stock, region' },
      { id: 'status', label: 'Stock status', format: 'pill' },
      { id: 'reason', label: 'Priority reason' },
    ], ctx.theme, { search: true, sort: false, pageSize: 8 });
  },
};
export default def;
