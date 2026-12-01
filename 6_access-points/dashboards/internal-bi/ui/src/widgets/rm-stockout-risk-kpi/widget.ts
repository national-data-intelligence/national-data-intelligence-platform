/**
 * rm-stockout-risk-kpi: Upcoming supply risks strip.
 *
 * One definition of "projected out" for the section (M4, gateway fetcher on
 * bi_supply.mart_supply_stockout_forecast): hub x commodity pairs with stock
 * left whose projected days of cover fall within the stockout_forecast model
 * horizon (30 days), and the distinct commodities among them. The soonest pair
 * comes from the same rows rm-forecast charts. A region filter keeps the hubs
 * serving that region (gateway, epss_hub_catchment).
 *
 * The national stockout model's count is not a peer of these hub figures (it
 * projects national stock per commodity and cannot see a single hub), so it
 * lives in the model detail under the days-of-cover chart (rm-forecast).
 * Everything is real-or-empty.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { kpiStrip, type KpiCell } from '../_shared/charts';
import { NA, numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

// The model horizon (bundle/seed-pack/app/ml/stockout_forecast/params.yaml);
// the gateway's M4 uses the same value and returns it as horizon_days.
const HORIZON_DAYS = 30;

const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');

const def: WidgetDef = {
  id: 'rm-stockout-risk-kpi',
  reactsTo: ['geography', 'commodity'],
  async render(ctx: WidgetCtx) {
    const hubRows = await ctx.fetchData();
    const p = hubRows?.[0];
    const t = ctx.theme;
    const horizon = numOrNull(p?.horizon_days) ?? HORIZON_DAYS;
    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(ctx.filters.geography) : '';
    const cells: KpiCell[] = [];

    if (p) {
      const pairs = numOrNull(p.pairs_30d);
      const comms = numOrNull(p.commodities_30d);
      const withStock = numOrNull(p.pairs_with_stock);
      const commTotal = numOrNull(p.commodities_total);
      cells.push({
        icon: 'i-alert',
        iconColor: t.navy['600'],
        label: `Commodities out within ${horizon} days`,
        value: comms == null ? NA : String(comms),
        status: comms ? 'alert' : 'good',
        foot: `${geo ? `At hubs serving ${geo}` : 'At one or more hubs'}${commTotal ? `, of ${commTotal}` : ''}`,
      });
      cells.push({
        icon: 'i-package',
        iconColor: t.navy['600'],
        label: `Hub-commodity pairs out in ${horizon} days`,
        value: pairs == null ? NA : pairs.toLocaleString(),
        status: pairs ? 'alert' : 'good',
        foot: `${withStock ? `Of ${withStock.toLocaleString()} with stock` : ''}${geo ? `${withStock ? ', ' : ''}hubs serving ${geo}` : ''}`,
      });
      const soonDays = numOrNull(p.soonest_days);
      cells.push({
        icon: 'i-clock',
        iconColor: t.navy['600'],
        label: 'Soonest to run out',
        value: String(p.soonest_commodity ?? NA),
        sub: p.soonest_commodity
          ? `${p.soonest_hub ? `${hubShort(p.soonest_hub)} hub, ` : ''}${soonDays == null ? 'cover unknown' : `${soonDays} days of cover`}`
          : undefined,
        status: 'watch',
      });
    }

    if (!cells.length) { ctx.empty('No stockout projection available for the selected filters.'); return; }
    return kpiStrip(ctx.el, cells, t, 4);
  },
};
export default def;
