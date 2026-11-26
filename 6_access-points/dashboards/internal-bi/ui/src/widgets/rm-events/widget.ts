/** Stockout events — bi_supply.mart_supply_stockout_events (region × commodity
 *  episodes). Honestly empty when stock is healthy. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable } from '../_shared/charts';

// Severity = how long the warehouse was empty (gateway): 3+ months Critical,
// 2 months High, 1 month Moderate. Longest is the strongest colour.
const SEVERITY_TONE: Record<string, string> = { Critical: 'alert', High: 'watch', Moderate: 'neutral' };
const STATUS_TONE: Record<string, string> = { active: 'alert', resolved: 'neutral' };
import { regionName } from '../_shared/reference';

const def: WidgetDef = {
  id: 'rm-events',
  reactsTo: ['geography', 'commodity'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No stockout events in the current scope; stock levels are healthy.'); return; }
    const shaped = rows.map(r => ({
      when: r.episode_start_month ?? '-',
      commodity: r.commodity_name ?? '-',
      region: regionName(r.region_id),
      hub: r.hub_name ?? null,
      days: r.days_out == null ? null : Number(r.days_out),
      severity: String(r.severity ?? '-'),
      status: String(r.status ?? '-'),
    }));
    return paginatedTable(ctx.el, shaped, [
      { id: 'when', label: 'Started' },
      { id: 'commodity', label: 'Commodity' },
      { id: 'region', label: 'Region' },
      { id: 'hub', label: 'Warehouse' },
      { id: 'days', label: 'Days out' },
      { id: 'severity', label: 'Severity', format: 'pill', tone: SEVERITY_TONE,
        title: 'How long the warehouse was empty: 1 month Moderate, 2 months High, 3 or more Critical.' },
      { id: 'status', label: 'Status', format: 'pill', tone: STATUS_TONE },
    ], ctx.theme, { search: true, sort: true, pageSize: 8 });
  },
};
export default def;
