/**
 * Priority concerns (Overview). One row per region x disease from
 * mart_priority_concern: the band and the reason both come from the rules in
 * that model, so the table shows why each concern has its priority.
 *
 * DATA CONTRACT: rank · priority_band · region_id · disease_code · disease_label ·
 *   programme_id · hotspot_woreda_name · hotspot_cases_4w · cases_4w · cases_prior_4w ·
 *   deaths_4w · worst_commodity_name · worst_mos · worst_supply_status ·
 *   priority_reason · as_of_week · stock_month
 * reactsTo: geography · programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { fmtCount, fmtDate, fmtMonth, numOrNull } from '../_shared/format';

const PILL_TONE: Record<string, string> = { Immediate: 'alert', 'This week': 'watch', Monitor: 'neutral' };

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
        ? `${r.hotspot_woreda_name} (${fmtCount(r.hotspot_cases_4w)})` : null,
      evidence: r.priority_reason ?? null,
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

    const first = rows[0] ?? {};
    ctx.el.innerHTML = `
      <p style="font-size:.8rem;line-height:1.45;color:${t.ink[2]};margin:0 0 .6rem">
        Immediate: cases rising and a response commodity under 1 month of stock. This week: cases rising and
        under 3 months, or no response commodity tracked. Rising means at least 20% and 5 cases above the
        previous 4 weeks. Cases to the week of ${fmtDate(first.as_of_week)}; stock ${fmtMonth(first.stock_month)}.
      </p>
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
