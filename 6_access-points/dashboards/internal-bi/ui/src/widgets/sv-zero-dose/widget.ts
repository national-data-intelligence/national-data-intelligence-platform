/** Reported Penta 1 reach per 1,000 estimated infants, by region (Service, care pathways).
 *  bi_hmis.mart_epi_zero_dose, one year (the latest in the period window):
 *    reach = Penta 1 doses reported, annualised (doses x 12 / months observed)
 *            / expected infants (population x 3.2%, an estimate) x 1,000
 *  The doses come from the demo facility sample, not every facility, so the
 *  figure compares regions; it is not population coverage and does not match
 *  the scorecard's Penta 3 coverage (a separate hospital-reported percentage).
 *  mBrana stock columns are left out while that feed has no rows.
 *  Seven rows a page with previous / next, like the other paged tables, so
 *  the card keeps a fixed height (up to 14 regions arrive). */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable, type TableColumn } from '../_shared/charts';
import { fmtCount, fmtNum, numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

const def: WidgetDef = {
  id: 'sv-zero-dose',
  reactsTo: ['geography', 'period'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No population-year data in the current scope.'); return; }
    const t = ctx.theme;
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
    return paginatedTable(ctx.el, shaped, columns, t, { search: false, sort: true, pageSize: 7 });
  },
};
export default def;
