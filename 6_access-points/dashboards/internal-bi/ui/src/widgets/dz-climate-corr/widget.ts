/** Rainfall and cases correlation per disease, from
 *  bi_idsr.mart_idsr_climate_correlation. Without a region filter each bar is
 *  the national pooled value (cases and lagged rainfall standardised within each
 *  region, pooled, one common lag); with a region filter, that region's own
 *  value. The lag (weeks between rainfall and cases) is the strongest of 0, 2,
 *  4 and 8 weeks and is shown on each bar. The correlation covers its own
 *  analysis weeks, so the page period does not change it (scope note). The
 *  climate series is synthetic context: descriptive, not a forecast. */
import type { WidgetDef } from '../../runtime/types';
import { divergingBar } from '../_shared/charts';
import { isClimateSensitive, regionName } from '../_shared/reference';
import { fmtDate } from '../_shared/format';
import { detailsHtml, bindDetails, escHtml } from '../_shared/details';
import { scopeNoteHtml } from '../_shared/scopeNote';

const VARIABLE: Record<string, string> = { rainfall_mm: 'Rainfall' };

const def: WidgetDef = {
  id: 'dz-climate-corr',
  reactsTo: ['geography', 'programme', 'period'],
  unsupportedFilters: 'note',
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
      name: `${r.disease_label}${!national && regions.length > 1 ? `, ${regionName(String(r.region_id))}` : ''}, ${r.lag_weeks} wk lag`,
      value: +Number(r.rainfall_lag_correlation).toFixed(2),
      note: `rainfall ${r.lag_weeks} weeks earlier, ${r.n_week_pairs} week pairs`,
    }));
    const starts = present.map(r => String(r.analysis_start)).sort();
    const ends = present.map(r => String(r.analysis_end)).sort();
    const variable = VARIABLE[String(present[0].climate_variable)] ?? String(present[0].climate_variable);
    const geo = national ? `national, pooled over ${present[0].n_regions} regions` : regions.map(regionName).join(', ');
    const t = ctx.theme;
    const method = [...new Set(present.map(r => String(r.method ?? '')))].filter(Boolean)
      .map(m => `<p>${escHtml(m)}.</p>`).join('');
    ctx.el.innerHTML = `
      ${scopeNoteHtml(ctx, `the correlation covers its own analysis weeks.`)}
      <p style="margin:0 0 .35rem;font-size:.76rem;line-height:1.4;color:${t.ink[2]}">${escHtml(variable)} against weekly cases, ${escHtml(geo)}, weeks from ${escHtml(fmtDate(starts[0]))} to ${escHtml(fmtDate(ends[ends.length - 1]))}.</p>
      <div class="cl-mount"></div>
      <div class="cl-how">${detailsHtml({ label: 'How this is computed', html: `${method}<p>The lag is the number of weeks rainfall is taken before the cases. The climate series is synthetic: the figure shows how the warehouse joins climate to cases, not evidence of an effect.</p>` })}</div>`;
    const mount = ctx.el.querySelector('.cl-mount') as HTMLElement;
    const dispose = divergingBar(mount, data, t, { height: Math.max(200, data.length * 30 + 40), barWidth: 18 });
    const unbind = bindDetails(ctx.el.querySelector<HTMLElement>('.cl-how')!);
    return () => { dispose(); unbind(); };
  },
};
export default def;
