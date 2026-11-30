/** Zero-dose children × vaccine last mile — HLR Table 8's named indicator
 *  from THREE feeds (DHIS2 immunization + population, mBrana cold-chain).
 *  expected_infants is a LABELED estimate (population × 3.2% CBR). Hotspot =
 *  many unreached children AND a struggling supply chain to reach them. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable, type TableColumn } from '../_shared/charts';
import { fmtCount, fmtNum, numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

const def: WidgetDef = {
  id: 'sv-zero-dose',
  reactsTo: ['geography'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No population-year data in the current scope.'); return; }
    // The hotspot flag needs the mBrana stock signal; without it the status is unknown, not 'watch'.
    // Columns whose every value is missing (mBrana has no rows live) are left out.
    const shaped = rows.map(r => ({
      region: regionName(r.region_id),
      infants: numOrNull(r.expected_infants) === null ? null : fmtCount(r.expected_infants),
      penta1: numOrNull(r.penta1_annualized) === null ? null : fmtCount(r.penta1_annualized),
      reach: numOrNull(r.reach_index) === null ? null : fmtNum(r.reach_index),
      cold_chain: numOrNull(r.mbrana_zero_stock_pct) === null ? null : `${fmtNum(r.mbrana_zero_stock_pct)}% logs at zero`,
      status: r.hotspot ? 'hotspot' : numOrNull(r.mbrana_zero_stock_pct) === null ? null : 'watch',
    }));
    const has = (id: string) => shaped.some(r => (r as Record<string, unknown>)[id] != null);
    const columns: TableColumn[] = [
      { id: 'region', label: 'Region' },
      { id: 'infants', label: 'Expected infants (est.)' },
      { id: 'penta1', label: 'Penta-1 (annualized)' },
      { id: 'reach', label: 'Reach / 1,000 infants' },
      { id: 'cold_chain', label: 'mBrana stock stress' },
      { id: 'status', label: 'Status', format: 'pill' },
    ].filter(c => c.id === 'region' || has(c.id)) as TableColumn[];
    const table = paginatedTable(ctx.el, shaped, columns, ctx.theme, { search: false, sort: true, pageSize: 14 });
    return table;
  },
};
export default def;
