/** Stockout episodes, active and resolved, from bi_supply.mart_supply_stockout_events
 *  (region x commodity x hub episodes). Active and resolved episodes are shown
 *  apart (View control, counts from the gateway's n_status). Disruption by
 *  duration is the mart's severity: 3+ months Critical, 2 High, 1 Moderate.
 *  Honestly empty when stock is healthy. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

// Longest disruption gets the strongest colour.
const DISRUPTION_TONE: Record<string, string> = { Critical: 'alert', High: 'watch', Moderate: 'neutral' };
const STATUS_TONE: Record<string, string> = { active: 'alert', resolved: 'neutral' };
type Status = 'active' | 'resolved';

const def: WidgetDef = {
  id: 'rm-events',
  reactsTo: ['geography', 'commodity'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No stockout events in the current scope; stock levels are healthy.'); return; }
    const shaped = rows.map(r => ({
      when: r.episode_start_month ?? null,
      commodity: r.commodity_name ?? null,
      region: regionName(r.region_id),
      hub: r.hub_name ?? null,
      days: numOrNull(r.days_out),
      disruption: r.disruption ?? null,
      status: String(r.status ?? ''),
    }));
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
      cleanup = paginatedTable(mount, list, [
        { id: 'when', label: 'Started' },
        { id: 'commodity', label: 'Commodity' },
        { id: 'region', label: 'Region' },
        { id: 'hub', label: 'Hub' },
        { id: 'days', label: 'Days out' },
        { id: 'disruption', label: 'Disruption by duration', format: 'pill', tone: DISRUPTION_TONE },
        { id: 'status', label: 'Status', format: 'pill', tone: STATUS_TONE },
      ], ctx.theme, { search: true, sort: true, pageSize: 8 });
    };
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
