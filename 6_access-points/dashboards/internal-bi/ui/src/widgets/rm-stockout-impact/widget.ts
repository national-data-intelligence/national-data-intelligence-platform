/**
 * Estimated services missed during stockouts (Resource, Stockout impact on services).
 * bi_supply.mart_stockout_service_impact, one row per region x commodity:
 *   estimated_missed_services = monthly service volume / 30 x hub days out
 *                               x the out-of-stock hub's share of the region's supply
 *   service_disruption_pct    = estimated missed / (monthly volume x 12)
 * An ESTIMATE, labelled as one; NULL where the commodity has no service link.
 * The window is the mart's: the 12 months to window_end (the latest stock
 * month). Days out are the hub days inside it; the row tooltip gives the
 * weighted days the estimate uses. No facility column: supply has no facility
 * grain. Trend is drawn only when a row carries one.
 *
 * DATA CONTRACT: commodity · region · days_out_ytd:int · weighted_days_out_12m:num|null ·
 *   hubs_out · estimated_missed_services:int|null · monthly_service_volume:int|null ·
 *   enables_indicator · service_disruption_pct:num|null · trend:'up'|'flat'|'down'|null ·
 *   window_start:'YYYY-MM' · window_end:'YYYY-MM'. reactsTo: geography · period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { regionName } from '../_shared/reference';
import { naHtml, numOrNull } from '../_shared/format';

const monthName = (v: unknown): string => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
};
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const def: WidgetDef = {
  id: 'rm-stockout-impact',
  reactsTo: ['geography', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No stockouts in the last 12 months for this scope. No estimated service impact.'); return; }
    const t = ctx.theme;
    const to = monthName(rows[0]?.window_end);
    const maxD = Math.max(6, ...rows.map(r => numOrNull(r.service_disruption_pct) ?? 0));
    const trend = (v: string): [string, string] =>
      v === 'up' ? ['Rising', t.status.alert] : v === 'down' ? ['Falling', t.status.good] : ['Steady', t.ink[3]];
    const showTrend = rows.some(r => r.trend != null);
    const FORMULA = 'Monthly service volume / 30 x days out, weighted by the share of the region\'s supply the hub carries';
    const head: [string, string][] = [
      ['Commodity', ''], ['Region', ''],
      [to ? `Days out, last 12 months to ${to}` : 'Days out, last 12 months', 'Days a hub serving the region had the commodity out of stock, inside the window'],
      ['Est. missed services', FORMULA],
      ['Service disruption', 'Estimated missed services / 12 months of service volume'],
      ...(showTrend ? [['Trend', ''] as [string, string]] : []),
    ];
    const num = (v: unknown) => (numOrNull(v) == null ? naHtml() : Number(v).toLocaleString());
    const body = rows.map(r => {
      const disr = numOrNull(r.service_disruption_pct);
      const vol = numOrNull(r.monthly_service_volume);
      const days = numOrNull(r.days_out_ytd);
      const wdays = numOrNull(r.weighted_days_out_12m);
      const share = wdays != null && days ? Math.round((wdays / days) * 100) : null;
      const rowTitle = vol != null && wdays != null && numOrNull(r.estimated_missed_services) != null
        ? `${vol.toLocaleString()} ${r.enables_indicator ? `${r.enables_indicator} ` : ''}services a month / 30 x ${wdays} days`
          + (share != null && share < 100 ? ` (${days} days out at ${r.hubs_out ?? 'the hub'}, ${share}% of the region's supply)` : '')
        : 'No service linked to this commodity';
      const trendCell = () => {
        if (r.trend == null) return `<td>${naHtml()}</td>`;
        const [arrow, col] = trend(String(r.trend));
        return `<td style="color:${col};font-weight:700">${arrow}</td>`;
      };
      return `<tr>
        <td style="font-weight:600;color:${t.ink[0]}">${r.commodity ?? '-'}</td>
        <td style="color:${t.ink[2]}">${regionName(String(r.region ?? ''))}</td>
        <td class="num" style="font-variant-numeric:tabular-nums">${num(r.days_out_ytd)}</td>
        <td class="num" style="font-variant-numeric:tabular-nums" title="${esc(rowTitle)}">${num(r.estimated_missed_services)}</td>
        <td>${disr == null ? naHtml() : `<div style="display:flex;align-items:center;gap:.5rem;min-width:120px">
          <span style="font-variant-numeric:tabular-nums;min-width:34px">${disr.toFixed(1)}%</span>
          <span style="flex:1;height:6px;border-radius:3px;background:${t.navy['50']};overflow:hidden"><span style="display:block;height:100%;width:${Math.round((disr / maxD) * 100)}%;background:${t.status.alert}"></span></span>
        </div>`}</td>
        ${showTrend ? trendCell() : ''}
      </tr>`;
    }).join('');
    ctx.el.innerHTML = `
      <div class="scrollable"><table class="dash"><thead><tr>${head.map(([h, tip]) => `<th${tip ? ` title="${esc(tip)}"` : ''}>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
