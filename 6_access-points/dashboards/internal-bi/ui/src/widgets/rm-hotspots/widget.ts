/**
 * Regions with most commodities under 3 months (Resource, Where to intervene).
 * Ranked by share_under_3m (same measure as rm-map). The service columns
 * (exposed services, volume) are drawn only when a row carries a value; no
 * region-grain commodity-to-service volume is wired today.
 *
 * History: Supply Hotspots, worst regions weighted by service volume (Resource §2).
 * answers.md Q3-rm-hotspots · insight-notes: KEEP AND EXTEND — add service volume so a stockout at
 * a high-throughput region ranks above one at a quiet region (stock list → impact list).
 * Source: bi_supply + DHIS2 (service volume) + MFR.
 * DATA CONTRACT: rank · region · share_under_3m:num(%) · n_under_3m:int · n_commodities:int ·
 *   exposed_services:int|null · service_volume_month:int|null. reactsTo: geography.
 *
 * 2026-07-12 (X5 · RM-C4): migrated onto the shared paginatedTable. Rows arrive ranked
 * worst-first; the top-3 rows' share is drawn in ALERT-RED via TableColumn.cellClass
 * (index < 3). The permanently-empty 'Trend' column was REMOVED — no data source feeds it, so a
 * flat placeholder is not shown. Only columns with data remain.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

const kfmt = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

const def: WidgetDef = {
  id: 'rm-hotspots',
  reactsTo: ['geography'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No supply hotspot rows for the selected filters.'); return; }
    const t = ctx.theme;

    const shaped = rows.map(r => ({
      rank: r.rank ?? '',
      region: regionName(String(r.region ?? '')),
      share: numOrNull(r.share_under_3m) == null ? null : `${Number(r.share_under_3m).toFixed(1)}%`,
      count: numOrNull(r.n_under_3m) == null ? null
        : `${Number(r.n_under_3m)}${numOrNull(r.n_commodities) == null ? '' : ` of ${Number(r.n_commodities)}`}`,
      exposed: numOrNull(r.exposed_services) == null ? null : Number(r.exposed_services).toLocaleString(),
      volume: numOrNull(r.service_volume_month) == null ? null : kfmt(Number(r.service_volume_month)),
    }));
    const showExposed = rows.some(r => numOrNull(r.exposed_services) != null);
    const showVolume = rows.some(r => numOrNull(r.service_volume_month) != null);
    const columns: TableColumn[] = [
      { id: 'rank', label: '#' },
      { id: 'region', label: 'Region' },
      // Top-3 regions (rows arrive ranked worst-first) get the share in alert-red.
      { id: 'share', label: 'Share under 3 months', cellClass: (_v, _row, i) => (i < 3 ? `color:${t.status.alert};font-weight:700` : '') },
      { id: 'count', label: 'Commodities' },
      ...(showExposed ? [{ id: 'exposed', label: 'Exposed' }] : []),
      ...(showVolume ? [{ id: 'volume', label: 'Volume /mo' }] : []),
    ];

    // A one-line executive lead sits above the table (no nested card): paginatedTable
    // clears its own container, so the table mounts into a child while the lead stays.
    ctx.el.innerHTML = `<div class="rmh-table" style="flex:1;min-height:0"></div>`;
    const mount = ctx.el.querySelector('.rmh-table') as HTMLElement;
    // No search/sort: the incoming worst-first ranking is load-bearing (top-3 highlight = the 3 worst).
    return paginatedTable(mount, shaped, columns, ctx.theme, {});
  },
};
export default def;
