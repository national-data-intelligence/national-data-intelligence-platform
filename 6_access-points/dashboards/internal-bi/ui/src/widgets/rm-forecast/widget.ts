/**
 * Hub stock: days of cover remaining (Resource, Upcoming supply risks).
 * One bar per hub x commodity with stock left, soonest at the top, from
 * bi_supply.mart_supply_stockout_forecast: days_left = stock on hand / 12-month
 * average consumption x 30, as of the hub's latest stock date. It is a
 * consumption projection, not a model: it assumes consumption stays at the
 * 12-month average and no receipts arrive.
 * Pairs already at zero stock are excluded in the gateway (they are the
 * Stockout Watch's out-of-stock count). The gateway caps the rows at 12;
 * n_pairs is the true number of pairs with stock. A region filter keeps the
 * hubs serving that region (gateway, epss_hub_catchment).
 *
 * DATA CONTRACT: commodity · hub · days_left:int · as_of · n_pairs:int · floor_days · horizon_days
 * reactsTo: geography · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { lollipop } from '../_shared/charts';
import { numOrNull, fmtDate } from '../_shared/format';
import { regionName } from '../_shared/reference';
import { escHtml } from '../_shared/details';

const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');

const def: WidgetDef = {
  id: 'rm-forecast',
  reactsTo: ['geography', 'commodity'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No days-to-stockout forecast for the selected filters.'); return; }
    const t = ctx.theme;
    // The same commodity can appear once per hub, so each bar names its hub.
    // lollipop draws its first category at the bottom, so the list goes in
    // longest first and the soonest pair lands at the top.
    const data = rows.filter(r => numOrNull(r.days_left) != null).map(r => ({
      name: r.hub ? `${String(r.commodity ?? '-')}, ${hubShort(r.hub)}` : String(r.commodity ?? '-'),
      value: Number(r.days_left),
    })).sort((a, b) => b.value - a.value);
    if (!data.length) { ctx.empty('No days-to-stockout forecast for the selected filters.'); return; }
    const total = numOrNull(rows[0]?.n_pairs);
    const asOf = rows[0]?.as_of ? fmtDate(rows[0].as_of) : '';
    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(ctx.filters.geography) : '';

    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]};margin-bottom:.2rem">Soonest ${data.length}${total ? ` of ${total.toLocaleString()}` : ''} hub-commodity pairs${geo ? ` at hubs serving ${escHtml(geo)}` : ''}${asOf ? `, stock as of ${asOf}` : ''}</div>
      <div class="rm-fc-mount"></div>`;
    const mount = ctx.el.querySelector('.rm-fc-mount') as HTMLElement;
    return lollipop(mount, data, t, { xMax: Math.max(10, Math.ceil((Math.max(...data.map(d => d.value)) * 1.1) / 10) * 10) });
  },
};
export default def;
