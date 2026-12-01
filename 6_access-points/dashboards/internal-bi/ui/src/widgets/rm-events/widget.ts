/** Stockout episodes, active and resolved, from bi_supply.mart_supply_stockout_events
 *  (region x commodity x hub episodes). Active and resolved episodes are shown
 *  apart (View control, counts from the gateway's n_status); the page opens on
 *  Active, and the Stockout Watch pill scrolls here.
 *
 *  Days without stock carry their basis:
 *    derived_from_demand  measured from requested and issued quantities, with
 *                         the start date; an active one runs to the as-of date
 *    inferred_month       month-end stock only: an upper bound ("up to N"),
 *                         no start date
 *  Severity is the mart's, banded on those days (up to 31 Moderate, 32 to 62
 *  High, over 62 Critical). An active episode of a commodity with a programme
 *  links to the Service page with the region, programme and latest month kept.
 *  Honestly empty when stock is healthy. */
import type { WidgetDef } from '../../runtime/types';
import { paginatedTable } from '../_shared/charts';
import { regionName, PROGRAMMES } from '../_shared/reference';
import { numOrNull, fmtDate, fmtMonth, fmtNum } from '../_shared/format';

// Longest disruption gets the strongest colour.
const DISRUPTION_TONE: Record<string, string> = { Critical: 'alert', High: 'watch', Moderate: 'neutral' };
const STATUS_TONE: Record<string, string> = { Active: 'alert', Resolved: 'neutral' };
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
      const daysText = days == null ? null
        : derived ? `${fmtNum(days)}${active && r.as_of_date ? ` to ${fmtDate(r.as_of_date)}` : ''}`
          : `Up to ${Math.round(days)}`;
      const link = active && r.programme_id && known.has(String(r.programme_id))
        ? `<a href="#" class="rm-ev-svc" data-i="${i}" style="color:${t.navy['700']};text-decoration:underline dotted;text-underline-offset:2px">${r.programme_id === 'MALARIA' ? 'Malaria testing' : 'Service page'}</a>`
        : null;
      return {
        when: derived && r.stockout_start_date ? fmtDate(r.stockout_start_date) : fmtMonth(r.episode_start_month),
        commodity: r.commodity_name ?? null,
        region: regionName(r.region_id),
        hub: r.hub_name ?? null,
        days: daysText,
        basis: derived ? 'Measured' : 'Inferred',
        basis_detail: r.duration_note ?? null,
        disruption: r.disruption ?? null,
        status: String(r.status ?? ''),
        status_label: active ? 'Active' : 'Resolved',
        service: link,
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
      const cols = [
        { id: 'when', label: 'Out from' },
        { id: 'commodity', label: 'Commodity' },
        { id: 'region', label: 'Region' },
        { id: 'hub', label: 'Hub' },
        { id: 'days', label: 'Days without stock' },
        { id: 'basis', label: 'Basis', details: 'basis_detail' },
        { id: 'disruption', label: 'Severity by duration', format: 'pill' as const, tone: DISRUPTION_TONE },
        { id: 'status_label', label: 'Status', format: 'pill' as const, tone: STATUS_TONE },
        ...(list.some(r => r.service) ? [{ id: 'service', label: 'Service' }] : []),
      ];
      cleanup = paginatedTable(mount, list, cols, t, { search: true, sort: true, pageSize: 8 });
    };
    // Service link: region, programme and the latest month (the active episode's month).
    ctx.el.addEventListener('click', e => {
      const a = (e.target as HTMLElement).closest<HTMLElement>('.rm-ev-svc');
      if (!a) return;
      e.preventDefault();
      const r = rows[Number(a.dataset.i)];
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
