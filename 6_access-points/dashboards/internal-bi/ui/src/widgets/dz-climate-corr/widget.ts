/** Rainfall and cases lag correlation per disease, from
 *  bi_idsr.mart_idsr_climate_correlation. Without a region filter each bar is
 *  the national pooled value (cases and lagged rainfall standardised within each
 *  region, pooled, one common lag); with a region filter, that region's own
 *  value. The lag (weeks between rainfall and cases) is the strongest of 0, 2,
 *  4 and 8 weeks; it and the number of week pairs are in the bar's tooltip.
 *  The correlation covers its own analysis weeks, so the page period does not
 *  apply to it. */
import type { WidgetDef } from '../../runtime/types';
import { divergingBar } from '../_shared/charts';
import { isClimateSensitive, regionName } from '../_shared/reference';

const def: WidgetDef = {
  id: 'dz-climate-corr',
  reactsTo: ['geography', 'programme'],
  async render(ctx) {
    if (!isClimateSensitive(ctx.filters.programme)) {
      ctx.empty('Lag correlation applies to climate-sensitive programmes and diseases.'); return;
    }
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No lag-correlation data for the current scope.'); return; }
    const present = rows.filter(r => r.rainfall_lag_correlation != null);
    if (!present.length) { ctx.empty('Climate feed not connected'); return; }
    const national = present[0].geography_level === 'national';
    const regions = [...new Set(present.map(r => String(r.region_id ?? '')))].filter(Boolean);
    const data = present.slice(0, 10).map(r => ({
      name: `${r.disease_label}${!national && regions.length > 1 ? `, ${regionName(String(r.region_id))}` : ''}`,
      value: +Number(r.rainfall_lag_correlation).toFixed(2),
      note: `rainfall ${r.lag_weeks} weeks earlier, ${r.n_week_pairs} week pairs`,
    }));
    const t = ctx.theme;
    ctx.el.innerHTML = `
      <div class="cl-mount"></div>`;
    const mount = ctx.el.querySelector('.cl-mount') as HTMLElement;
    return divergingBar(mount, data, t, { height: 300, barWidth: 20 });
  },
};
export default def;
