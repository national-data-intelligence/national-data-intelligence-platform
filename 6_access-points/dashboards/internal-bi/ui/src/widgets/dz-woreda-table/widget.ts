/**
 * Woredas to focus on (Disease, Where to focus).
 * Woredas whose cases rose in a window of complete weeks ending at the last
 * complete week, against the window of the same length before it, ranked by
 * incidence in the window per 100,000 (woreda population), ties by cases. The
 * page period sets the window length (default 4 weeks). Not a performance ranking.
 * Source: bi_idsr.mart_idsr_disease_weekly + woreda population (mart_ml_disease_input) +
 * region stock (bi_supply) + HMIS reporting (bi_hmis), joined in the gateway fetcher.
 *
 * DATA CONTRACT: one row per woreda, ranked:
 *   rank . woreda . region(id) . cases_4w . cases_prev_4w . change . incidence_100k .
 *   deaths_4w . stock_pct (region, stock_month) . reporting_pct (woreda HMIS
 *   facility reporting, hmis_month) . window_start . window_end . prior_start .
 *   window_weeks . hmis_month . stock_month
 * reactsTo: geography, programme, period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName, levelName } from '../_shared/reference';
import { numOrNull, fmtDate, fmtMonth, NA } from '../_shared/format';

const def: WidgetDef = {
  id: 'dz-woreda-table',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No woredas with rising cases for the selected filters.'); return; }

    const shaped = rows.map(r => ({
      rank: numOrNull(r.rank),
      woreda: r.woreda ?? null,
      region: r.region == null ? null : regionName(String(r.region)),
      cases: numOrNull(r.cases_4w),
      prev: numOrNull(r.cases_prev_4w),
      change: numOrNull(r.change),
      incidence: numOrNull(r.incidence_100k),
      deaths: numOrNull(r.deaths_4w),
      stock: numOrNull(r.stock_pct),
      reporting: numOrNull(r.reporting_pct),
    }));
    const first = rows[0] ?? {};
    const n = numOrNull(first.window_weeks);
    const weeks = n === null ? NA : `${n} week${n === 1 ? '' : 's'}`;
    const columns: TableColumn[] = [
      { id: 'rank', label: '#' },
      { id: 'woreda', label: levelName('admin3') },
      { id: 'region', label: levelName('admin1') },
      { id: 'cases', label: `Cases, last ${weeks}` },
      { id: 'prev', label: `Previous ${weeks}` },
      { id: 'change', label: 'Change' },
      { id: 'incidence', label: `Incidence per 100,000, last ${weeks}` },
      { id: 'deaths', label: 'Deaths' },
      { id: 'stock', label: `Region commodities with 1+ month of stock, ${fmtMonth(first.stock_month)}`, format: 'pct' },
      { id: 'reporting', label: `HMIS reporting, ${fmtMonth(first.hmis_month)}`, format: 'pct' },
    ];

    ctx.el.innerHTML = `
      <p class="widget-lead" style="color:var(--ink-3);font-size:.8rem;margin:0 0 .6rem">${weeks} to ${fmtDate(first.window_end)} against the ${weeks} before. Ranked by incidence among woredas whose cases rose; ties by cases.</p>
      <div class="dz-wt-tbl"></div>`;
    const mount = ctx.el.querySelector<HTMLElement>('.dz-wt-tbl')!;
    return paginatedTable(mount, shaped, columns, ctx.theme, { search: true, sort: true, defaultSortLabel: 'Sort: rank' });
  },
};
export default def;
