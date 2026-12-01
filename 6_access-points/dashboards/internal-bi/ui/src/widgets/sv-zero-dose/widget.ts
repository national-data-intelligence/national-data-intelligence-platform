/** Reported Penta 1 reach per 1,000 estimated infants, by region (Service, care pathways).
 *  bi_hmis.mart_epi_zero_dose, one year (the latest in the period window):
 *    reach = Penta 1 doses reported, annualised (doses x 12 / months observed)
 *            / expected infants (population x 3.2%, an estimate) x 1,000
 *  The doses come from the demo facility sample, not every facility, so the
 *  figure compares regions; it is not population coverage and does not match
 *  the scorecard's Penta 3 coverage (a separate hospital-reported percentage).
 *  The year and the months it is annualised from stay visible; the denominator
 *  sits behind the details control. mBrana stock columns are left out while
 *  that feed has no rows. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable, type TableColumn } from '../_shared/charts';
import { fmtCount, fmtNum, numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';
import { detailsHtml, bindDetails } from '../_shared/details';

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
      { id: 'penta1', label: 'Penta 1 doses reported, annualised' },
      { id: 'reach', label: 'Reach per 1,000 expected infants' },
      { id: 'cold_chain', label: 'mBrana stock stress' },
      { id: 'status', label: 'Status', format: 'pill' },
    ].filter(c => c.id === 'region' || has(c.id)) as TableColumn[];
    const year = rows[0]?.year_id;
    const months = numOrNull(rows[0]?.months_observed);
    const yearLine = `${year ?? ''}${months != null && months < 12 ? `, annualised from ${months} months of reports` : ''}; compares regions, not population coverage`;
    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]};margin-bottom:.3rem">${yearLine}</div>
      <div class="sv-zd-tbl"></div>
      ${detailsHtml({ label: 'Denominator', html: `<p>Expected infants = regional population x 3.2% (crude birth rate), an estimate. Doses are those reported by the facilities in the demo sample, so a region with fewer sampled facilities reads lower whatever its vaccination level.</p><p>The scorecard's Penta 3 coverage is a separate percentage reported by hospitals and does not compare with this reach.</p>` })}`;
    const unbind = bindDetails(ctx.el);
    const table = paginatedTable(ctx.el.querySelector('.sv-zd-tbl') as HTMLElement, shaped, columns, t, { search: false, sort: true, pageSize: 14 });
    return () => { unbind(); table(); };
  },
};
export default def;
