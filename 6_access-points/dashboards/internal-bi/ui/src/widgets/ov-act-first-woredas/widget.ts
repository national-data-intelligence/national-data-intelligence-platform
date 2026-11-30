/**
 * Priority concerns: overview action queue (Overview §2).
 * Woredas in the order the outbreak detector ranks them for its latest scored
 * week; priority band Immediate · This week · Monitor. The detector score is not
 * a probability, so it orders the rows but is not printed.
 *
 * DATA CONTRACT (mart): one row per woreda:
 *   rank:int · woreda:str · region:str(region id) · evidence:str|null ·
 *   action_priority:str · data_through:date (Monday of the scored week)
 * reactsTo: geography · programme.
 *
 * 2026-07-13: rendered through the shared X5 paginatedTable (sticky header,
 * search, sort, pagination, horizontal scroll) — the standard data-table.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

const PILL_TONE: Record<string, string> = {
  High: 'alert', Immediate: 'alert',
  Elevated: 'watch', 'This week': 'watch', Watch: 'watch',
};

// '2026-06-29' -> '29 Jun 2026'; UTC so the date never shifts a day.
const weekLabel = (v: unknown): string => {
  const d = v ? new Date(String(v)) : null;
  return d && !isNaN(d.getTime())
    ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    : '';
};

const def: WidgetDef = {
  id: 'ov-act-first-woredas',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No priority concerns for the selected filters.'); return; }
    const t = ctx.theme;
    const linkColor = t.navy['700'] || t.ink[0];

    // Region names map back to their id for the Disease link.
    const regionIdByName: Record<string, string> = {};
    const shaped = rows.map((r: any) => {
      const regionId = String(r.region ?? '');
      const name = regionId ? regionName(regionId) : null;
      if (name) regionIdByName[name] = regionId;
      return {
        rank: numOrNull(r.rank),
        woreda: r.woreda ?? null,
        region: name,
        evidence: r.evidence ?? null,
        priority: r.action_priority ?? null,
      };
    });

    const alertHex = t.status.alert;
    const columns: TableColumn[] = [
      { id: 'rank', label: '#',
        cellClass: (_v, row) => `font-weight:700;color:${(row.priority === 'High' || row.priority === 'Immediate') ? alertHex : t.status.watch}` },
      { id: 'woreda', label: 'Woreda', cellClass: () => `font-weight:600;color:${t.ink[0]}` },
      { id: 'region', label: 'Region',
        cellClass: (v) => v != null ? `color:${linkColor};font-weight:600;cursor:pointer` : '' },
      { id: 'evidence', label: 'Evidence, latest week' },
      { id: 'priority', label: 'Priority', format: 'pill', tone: PILL_TONE },
    ];

    const week = weekLabel(rows[0]?.data_through);
    ctx.el.innerHTML = `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;margin-bottom:.6rem">
        <p style="font-size:.82rem;color:${t.ink[2]};margin:0">Ranked by the outbreak detector${week ? `, week of ${week}` : ''}</p>
        <button type="button" class="ov-af-link" style="flex-shrink:0;background:${t.paper};color:${t.ink[1]};
          border-radius:8px;padding:.3rem .7rem;font-size:.78rem;font-weight:600;cursor:pointer;box-shadow:0 1px 2px rgba(15,23,42,.08)">View full action queue</button>
      </div>
      <div class="ov-af-table"></div>`;

    // Disease keeps the region the Overview is scoped to, or the one clicked.
    const openDisease = (geography?: string) => {
      if (geography && geography !== 'all') ctx.host.openPage('disease', { geography });
      else ctx.host.navigateToPage('disease');
      ctx.host.focusWidget('dz-woreda-table');
    };
    const link = ctx.el.querySelector<HTMLButtonElement>('.ov-af-link');
    if (link) link.onclick = () => openDisease(ctx.filters?.geography);

    const tableEl = ctx.el.querySelector<HTMLElement>('.ov-af-table')!;
    // The region cell (third column) opens Disease scoped to that region.
    tableEl.addEventListener('click', (e) => {
      const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('tbody td');
      if (!td || td.cellIndex !== 2) return;
      const id = regionIdByName[(td.textContent || '').trim()];
      if (id) openDisease(id);
    });

    return paginatedTable(tableEl, shaped, columns, ctx.theme,
                          { search: true, sort: true, pageSize: 12 });
  },
};
export default def;
