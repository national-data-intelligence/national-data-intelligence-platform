/**
 * Hub stock: days of cover remaining (Resource, Upcoming supply risks).
 * One bar per hub x commodity with stock left, soonest first, from
 * bi_supply.mart_supply_stockout_forecast (days_left = SOH / 12-month AMC x 30).
 * Pairs already at zero stock are excluded in the gateway (they are the hero's
 * out-of-stock count). The gateway caps the rows at 12; n_pairs is the true
 * number of pairs with stock, so the line above the chart states both. The
 * forecast is per hub, so a region filter keeps the hubs serving that region
 * (gateway, epss_hub_catchment) and the line says so.
 * DATA CONTRACT: commodity · hub · days_left:int · as_of · n_pairs:int · floor_days · horizon_days
 * reactsTo: geography · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { lollipop } from '../_shared/charts';
import { numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

const asOfText = (v: unknown): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
};
const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');

const def: WidgetDef = {
  id: 'rm-forecast',
  reactsTo: ['geography', 'commodity'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No days-to-stockout forecast for the selected filters.'); return; }
    const t = ctx.theme;
    // The same commodity can appear once per hub, so each bar names its hub.
    const data = rows.filter(r => numOrNull(r.days_left) != null).map(r => ({
      name: r.hub ? `${String(r.commodity ?? '-')}, ${hubShort(r.hub)}` : String(r.commodity ?? '-'),
      value: Number(r.days_left),
    })).sort((a, b) => a.value - b.value);
    if (!data.length) { ctx.empty('No days-to-stockout forecast for the selected filters.'); return; }
    const total = numOrNull(rows[0]?.n_pairs);
    const asOf = asOfText(rows[0]?.as_of);
    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(ctx.filters.geography) : '';
    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]};margin-bottom:.2rem">Soonest ${data.length}${total ? ` of ${total.toLocaleString()}` : ''} hub-commodity pairs${geo ? ` at hubs serving ${geo}` : ''}${asOf ? `, stock as of ${asOf}` : ''}</div>
      <div class="rm-fc-mount"></div>`;
    const mount = ctx.el.querySelector('.rm-fc-mount') as HTMLElement;
    return lollipop(mount, data, t, { xMax: Math.max(5, Math.ceil(Math.max(...data.map(d => d.value)) * 1.15)) });
  },
};
export default def;
