/**
 * Priority concerns (Overview). One row per region x disease from
 * mart_priority_concern: the band comes from the rules in that model. The card
 * is the table alone: its catalog title matches the section header, so the
 * page draws no inner title, and the band rules sit in the tooltip. Each row's
 * evidence is the two facts that drive its priority (case change, commodity
 * shortage), in short.
 *
 * DATA CONTRACT: rank, priority_band, region_id, disease_code, disease_label,
 *   programme_id, hotspot_woreda_name, hotspot_cases_4w, cases_4w, cases_prior_4w,
 *   deaths_4w, worst_commodity_name, worst_mos, worst_supply_status, change_pct,
 *   priority_reason, as_of_week, anchor_week_end, stock_month, window_start,
 *   prior_start, prior_end, cases_partial_week, partial_week_start,
 *   partial_week_days_in_period
 * reactsTo: geography, programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { escHtml } from '../_shared/details';
import { fmtCount, fmtNum, numOrNull } from '../_shared/format';

const PILL_TONE: Record<string, string> = { Immediate: 'alert', 'This week': 'watch', Monitor: 'neutral' };

/** The decision-relevant facts only: case change and the commodity position. */
function shortEvidence(r: Record<string, any>): string {
  const pct = numOrNull(r.change_pct);
  const cases = pct === null ? 'No earlier cases to compare'
    : pct > 0 ? `Cases up ${Math.round(pct)}%` : pct < 0 ? `Cases down ${Math.round(-pct)}%` : 'Cases unchanged';
  const mos = numOrNull(r.worst_mos);
  const name = r.worst_commodity_name ? String(r.worst_commodity_name) : '';
  const stock = !name ? 'no response commodity tracked'
    : mos === null ? `${name}, no stock data`
    : mos <= 0 ? `${name} out of stock`
    : `${name} ${fmtNum(mos, 1)} months of stock`;
  return `${cases}; ${stock}`;
}

const def: WidgetDef = {
  id: 'ov-act-first-woredas',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No priority concerns for the selected filters.'); return; }
    const t = ctx.theme;
    const linkColor = t.navy['700'] || t.ink[0];

    const shaped = rows.map((r: any) => ({
      rank: numOrNull(r.rank),
      priority: r.priority_band ?? null,
      region: r.region_id ? regionName(String(r.region_id)) : null,
      concern: r.disease_label ?? null,
      woreda: r.hotspot_woreda_name
        ? `${escHtml(r.hotspot_woreda_name)} (${fmtCount(r.hotspot_cases_4w)})` : null,
      evidence: escHtml(shortEvidence(r)),
      _region: r.region_id ?? null,
      _programme: r.programme_id ?? null,
    }));

    const columns: TableColumn[] = [
      { id: 'rank', label: '#', cellClass: () => `font-weight:700;color:${t.ink[2]}` },
      { id: 'priority', label: 'Priority', format: 'pill', tone: PILL_TONE },
      { id: 'region', label: 'Region',
        cellClass: (v) => v != null ? `color:${linkColor};font-weight:600;cursor:pointer` : '' },
      { id: 'concern', label: 'Concern', cellClass: () => `font-weight:600;color:${t.ink[0]}` },
      { id: 'woreda', label: 'Most cases in, last 4 weeks' },
      { id: 'evidence', label: 'Evidence' },
    ];

    ctx.el.innerHTML = `
      <div class="ov-pc-table"></div>`;

    // The region cell opens Disease scoped to that region and the concern's programme.
    const tableEl = ctx.el.querySelector<HTMLElement>('.ov-pc-table')!;
    tableEl.addEventListener('click', (e) => {
      const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('tbody td');
      if (!td || td.cellIndex !== 2) return;
      const name = (td.textContent || '').trim();
      const row = shaped.find(r => r.region === name && r.concern === (td.nextElementSibling?.textContent || '').trim());
      if (!row?._region) return;
      ctx.host.openPage('disease', { geography: String(row._region), ...(row._programme ? { programme: String(row._programme) } : {}) });
    });

    return paginatedTable(tableEl, shaped, columns, ctx.theme, { search: true, sort: true, pageSize: 12 });
  },
};
export default def;
