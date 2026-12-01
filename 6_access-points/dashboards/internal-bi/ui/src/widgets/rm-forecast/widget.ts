/**
 * Hub stock: days of cover remaining (Resource, Upcoming supply risks).
 * One bar per hub x commodity with stock left, soonest at the top, from
 * bi_supply.mart_supply_stockout_forecast: days_left = stock on hand / 12-month
 * average consumption x 30, as of the hub's latest stock date. It is a
 * consumption projection, not a model: it assumes consumption stays at the
 * 12-month average and no receipts arrive (both stated above the chart).
 * Pairs already at zero stock are excluded in the gateway (they are the
 * Stockout Watch's out-of-stock count). The gateway caps the rows at 12;
 * n_pairs is the true number of pairs with stock. A region filter keeps the
 * hubs serving that region (gateway, epss_hub_catchment).
 *
 * Model detail (behind the details control): the national stockout_forecast
 * model's count under the same horizon, with its scope (one projection per
 * commodity, national, so it cannot see a single hub), version and scoring
 * date, from GET /gw/ml/stockout_forecast/predictions. Left out when the read
 * is denied or empty.
 * DATA CONTRACT: commodity · hub · days_left:int · as_of · n_pairs:int · floor_days · horizon_days
 * reactsTo: geography · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { lollipop } from '../_shared/charts';
import { numOrNull, fmtDate } from '../_shared/format';
import { regionName } from '../_shared/reference';
import { detailsHtml, bindDetails, escHtml } from '../_shared/details';

const MODEL = 'stockout_forecast';
const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');

/** projected days of cover for a model prediction row (jsonb attrs). */
function modelDays(r: Record<string, any>): number {
  const v = Number(r?.attrs?.projected_days_remaining);
  return Number.isFinite(v) ? v : Infinity;
}

const def: WidgetDef = {
  id: 'rm-forecast',
  reactsTo: ['geography', 'commodity'],
  async render(ctx: WidgetCtx) {
    const [rows, mlRows] = await Promise.all([
      ctx.fetchData(),
      ctx.fetchEntity(`/gw/ml/${MODEL}/predictions`, { limit: '500' }),
    ]);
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
    const horizon = numOrNull(rows[0]?.horizon_days) ?? 30;
    const asOf = rows[0]?.as_of ? fmtDate(rows[0].as_of) : '';
    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(ctx.filters.geography) : '';

    // National model: one projection per commodity, national stock and use.
    const pick = ctx.filters.commodity && ctx.filters.commodity !== 'all' ? String(ctx.filters.commodity) : null;
    const ml = (mlRows ?? []).filter(r => !pick || String(r.district) === pick);
    let modelDetail = '';
    if (ml.length) {
      const out = ml.filter(r => modelDays(r) <= horizon).length;
      const version = ml.find(r => r.model_version != null)?.model_version;
      const scored = ml.map(r => String(r.predicted_at ?? '')).filter(Boolean).sort().pop();
      modelDetail = detailsHtml({
        label: 'National model',
        html: `<p><strong>${out} of ${ml.length}</strong> commodities projected out within ${horizon} days by the national stockout model`
          + `${version != null ? ` (version ${escHtml(version)}` : ''}${scored ? `${version != null ? ', ' : ' ('}scored ${escHtml(fmtDate(scored))})` : (version != null ? ')' : '')}.</p>`
          + `<p>It projects national stock and average consumption for each commodity, so it cannot see one hub running out while national stock still covers the commodity. The hub bars above are the measure for a single hub.</p>`,
      });
    }
    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]};margin-bottom:.2rem">Soonest ${data.length}${total ? ` of ${total.toLocaleString()}` : ''} hub-commodity pairs${geo ? ` at hubs serving ${escHtml(geo)}` : ''}${asOf ? `, stock as of ${asOf}` : ''}. Projection at 12-month average consumption, no receipts assumed.</div>
      <div class="rm-fc-mount"></div>
      ${modelDetail}`;
    const mount = ctx.el.querySelector('.rm-fc-mount') as HTMLElement;
    const unbind = bindDetails(ctx.el);
    const dispose = lollipop(mount, data, t, { xMax: Math.max(5, Math.ceil(Math.max(...data.map(d => d.value)) * 1.15)) });
    return () => { unbind(); dispose(); };
  },
};
export default def;
