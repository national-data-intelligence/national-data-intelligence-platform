/** Act this week — bi_supply.mart_supply_outbreak_response. THE warehouse
 *  join: IDSR outbreak pressure (4-week cases + trend) × response-commodity
 *  stock (catchment-blended mos), ranked by act_score. supply_status
 *  'no_countermeasure' is an HONEST absence (no tracked commodity answers
 *  that disease), never rendered as missing data. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'rm-act-week',
  reactsTo: ['geography'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No active outbreak signal in the current scope.'); return; }
    const shaped = rows.map(r => ({
      region: regionName(r.region_id),
      disease: r.disease_label ?? r.disease_code ?? '-',
      cases: numOrNull(r.cases_4w),
      trend: r.trend_ratio == null ? null
        : Number(r.trend_ratio) > 1.05 ? `up ${Number(r.trend_ratio).toFixed(2)}x`
        : Number(r.trend_ratio) < 0.95 ? `down ${Number(r.trend_ratio).toFixed(2)}x`
        : `steady ${Number(r.trend_ratio).toFixed(2)}x`,
      commodity: r.commodity_name ?? 'No tracked countermeasure',
      role: r.commodity_role ?? null,
      mos: r.mos == null ? null : Number(r.mos).toFixed(1),
      status: String(r.supply_status ?? '-').replace(/_/g, ' '),
    }));
    return paginatedTable(ctx.el, shaped, [
      { id: 'region', label: 'Region' },
      { id: 'disease', label: 'Disease' },
      { id: 'cases', label: 'Cases, last 4 weeks' },
      { id: 'trend', label: 'Trend' },
      { id: 'commodity', label: 'Response commodity' },
      { id: 'role', label: 'Role', format: 'pill' },
      { id: 'mos', label: 'Months of stock, region' },
      { id: 'status', label: 'Stock status', format: 'pill' },
    ], ctx.theme, { search: true, sort: false, pageSize: 8 });
  },
};
export default def;
