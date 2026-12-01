/** Region x commodity months-on-hand heatmap, bi_supply.mart_supply_region_stock
 *  (HCMIS EPSS hub to region_id). Low stock = red, healthy = green. Rows open on
 *  the shortage: the commodity with the lowest months of stock across the
 *  regions shown comes first (ties by name), so under a region filter the
 *  stocked-out commodity is the first row. */
import type { WidgetDef } from '../../runtime/types';
import { heatmap, STOCK_RAMP } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'rm-stock-heatmap',
  reactsTo: ['geography', 'commodity'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No regional stock data for the current scope.'); return; }
    const regions = [...new Set(rows.map(r => String(r.region_id)))].sort();
    // A missing months-of-stock value stays an empty cell, never 0 months.
    const byCommodity: Record<string, Record<string, number | null>> = {};
    for (const r of rows) (byCommodity[String(r.commodity_name)] ||= {})[String(r.region_id)] = numOrNull(r.mos);
    // No display cap: the heatmap scrolls and paginates, so every commodity is reachable.
    // Shortage first: lowest months of stock across the regions shown, then name.
    const lowest = (c: string) => Math.min(...Object.values(byCommodity[c]).map(v => (v == null ? Infinity : v)));
    const commodities = Object.keys(byCommodity).sort((a, b) => (lowest(a) - lowest(b)) || a.localeCompare(b));
    const heatRows = commodities.map(c => ({ name: c, probs: regions.map(reg => (byCommodity[c][reg] ?? null)) }));
    ctx.el.style.display = 'flex';
    ctx.el.style.flexDirection = 'column';
    ctx.el.innerHTML = `<div class="rm-hm-mount" style="flex:1;min-height:0"></div>`;
    const mount = ctx.el.querySelector('.rm-hm-mount') as HTMLElement;
    return heatmap(mount, heatRows, regions.map(regionName), ctx.theme, {
      max: 6, ramp: STOCK_RAMP, fmt: (v: number) => `${v.toFixed(1)}mo`, label: 'Stock',
      rowTitle: 'Commodity', colTitle: 'Region', rowNoun: 'commodities', legend: false,
    });
  },
};
export default def;
