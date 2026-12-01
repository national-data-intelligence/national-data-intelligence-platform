/** Stockout episodes, active and resolved, from bi_supply.mart_supply_stockout_events
 *  (region x commodity x hub episodes). Active and resolved episodes are shown
 *  apart (View control, counts from the gateway's n_status); the page opens on
 *  Active, and the Stockout Watch pill scrolls here.
 *
 *  Days out are measured from requested and issued quantities
 *  (derived_from_demand, with the start date) or, from month-end stock only,
 *  an upper bound (inferred_month); the cell's hover text gives the basis.
 *  Disruption is the mart's severity, banded on those days (up to 31 Moderate,
 *  32 to 62 High, over 62 Critical). The commodity cell of an active episode
 *  with a programme opens the Service page with the region, programme and
 *  latest month kept.
 *  Honestly empty when stock is healthy. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable, type TableColumn } from '../_shared/charts';
import { regionName, PROGRAMMES } from '../_shared/reference';
import { numOrNull, fmtDate, fmtMonth } from '../_shared/format';

// Longest disruption gets the strongest colour.
const DISRUPTION_TONE: Record<string, string> = { Critical: 'alert', High: 'watch', Moderate: 'neutral' };
const STATUS_TONE: Record<string, string> = { active: 'alert', resolved: 'neutral' };
type Status = 'active' | 'resolved';

const def: WidgetDef = {
  id: 'rm-events',
  reactsTo: ['geography', 'programme', 'commodity'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No stockout events in the current scope; stock levels are healthy.'); return; }
    const t = ctx.theme;
    const known = new Set(PROGRAMMES.map(p => p.code));
    const shaped = rows.map((r, i) => {
      const derived = r.duration_basis === 'derived_from_demand';
      const days = numOrNull(r.days_out);
      const active = r.status === 'active';
      // An active episode of a commodity with a programme opens the Service page
      // from its commodity cell.
      const linked = active && !!r.programme_id && known.has(String(r.programme_id));
      return {
        when: derived && r.stockout_start_date ? fmtDate(r.stockout_start_date) : fmtMonth(r.episode_start_month),
        commodity: r.commodity_name ?? null,
        region: regionName(r.region_id),
        hub: r.hub_name ?? null,
        days: days == null ? null : Math.round(days * 10) / 10,
        days_tip: r.duration_note ?? null,
        disruption: r.disruption ?? null,
        status: String(r.status ?? ''),
        _i: i,
        _link: linked,
        link_tip: linked ? `Open ${r.programme_id === 'MALARIA' ? 'malaria testing' : 'this programme'} on the Service page` : null,
      };
    });
    // True per-status totals (counted before the gateway's row cap).
    const total = (s: Status) => {
      const hit = rows.find(r => r.status === s);
      return hit ? Number(hit.n_status ?? 0) : 0;
    };
    let view: Status = total('active') > 0 ? 'active' : 'resolved';
    ctx.el.innerHTML = `
      <div class="local-controls"><span class="lc-label">View</span><div class="seg">
        ${(['active', 'resolved'] as Status[]).map(s => `<button data-status="${s}"${s === view ? ' class="active"' : ''}>${s === 'active' ? 'Active' : 'Resolved'} (${total(s).toLocaleString()})</button>`).join('')}
      </div></div>
      <div class="rm-ev-table" style="flex:1;min-height:0"></div>`;
    const mount = ctx.el.querySelector('.rm-ev-table') as HTMLElement;
    let cleanup: (() => void) | undefined;
    const draw = () => {
      if (cleanup) cleanup();
      const list = shaped.filter(r => r.status === view);
      if (!list.length) {
        mount.innerHTML = `<div class="widget-empty">No ${view} stockout episodes in the current scope.</div>`;
        cleanup = undefined;
        return;
      }
      const cols: TableColumn[] = [
        { id: 'when', label: 'Started' },
        { id: 'commodity', label: 'Commodity', title: 'link_tip',
          cellClass: (_v, r) => (r._link ? `color:${t.navy['700']};font-weight:600;cursor:pointer` : '') },
        { id: 'region', label: 'Region' },
        { id: 'hub', label: 'Hub' },
        { id: 'days', label: 'Days out', title: 'days_tip' },
        { id: 'disruption', label: 'Disruption by duration', format: 'pill', tone: DISRUPTION_TONE },
        { id: 'status', label: 'Status', format: 'pill', tone: STATUS_TONE },
      ];
      cleanup = paginatedTable(mount, list, cols, t, { search: true, sort: true, pageSize: 8 });
    };
    // Service link from the commodity cell: region, programme and the latest
    // month (the active episode's month).
    mount.addEventListener('click', e => {
      const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('tbody td');
      if (!td || td.cellIndex !== 1) return;
      const cells = [...(td.parentElement?.children ?? [])].map(c => (c.textContent || '').trim());
      const hit = shaped.find(x => x._link && x.status === view && x.commodity === cells[1] && x.region === cells[2] && (x.hub ?? '') === cells[3]);
      if (!hit) return;
      const r = rows[hit._i];
      // period_month names the month on the Service period chip (an active episode runs in the latest month).
      ctx.host.openPage('service', {
        geography: String(r.region_id), programme: String(r.programme_id), period: 'last_4wk',
        ...(r.episode_end_month ? { period_month: String(r.episode_end_month).slice(0, 7) } : {}),
      });
    });
    ctx.el.querySelectorAll<HTMLElement>('[data-status]').forEach(b => {
      b.onclick = () => {
        view = b.dataset.status as Status;
        ctx.el.querySelectorAll<HTMLElement>('[data-status]').forEach(x => x.classList.toggle('active', x.dataset.status === view));
        draw();
      };
    });
    draw();
    return () => { if (cleanup) cleanup(); };
  },
};
export default def;
