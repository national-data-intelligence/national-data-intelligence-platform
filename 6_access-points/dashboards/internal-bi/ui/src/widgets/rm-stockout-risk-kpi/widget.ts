/**
 * rm-stockout-risk-kpi: Upcoming supply risks strip.
 *
 * One definition of "projected out" for the section (M4, gateway fetcher on
 * bi_supply.mart_supply_stockout_forecast): hub x commodity pairs with stock
 * left whose projected days of cover fall within the stockout_forecast model
 * horizon (30 days), and the distinct commodities among them. The soonest pair
 * comes from the same rows rm-forecast charts. A region filter keeps the hubs
 * serving that region (gateway, epss_hub_catchment); the national model cell
 * stays national and says so.
 *
 * The national ML model (GET /api/ml/stockout_forecast/predictions, via
 * fetchEntity) is shown beside it under the same 30-day horizon. Its rows are
 * one per commodity at national level, so it can read lower than the hub count:
 * a single hub can run short while national stock still covers it.
 * Everything is real-or-empty: a denied/empty read leaves that cell out.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { kpiStrip, type KpiCell } from '../_shared/charts';
import { NA, numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

const MODEL = 'stockout_forecast';
// The model horizon (bundle/seed-pack/app/ml/stockout_forecast/params.yaml);
// the gateway's M4 uses the same value and returns it as horizon_days.
const HORIZON_DAYS = 30;

/** projected days-of-cover for a prediction row (jsonb attrs → number). */
function daysLeft(r: Record<string, any>): number {
  const v = Number(r?.attrs?.projected_days_remaining);
  return Number.isFinite(v) ? v : Infinity;
}

const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');

const def: WidgetDef = {
  id: 'rm-stockout-risk-kpi',
  reactsTo: ['geography', 'commodity'],
  async render(ctx: WidgetCtx) {
    const [hubRows, mlRows] = await Promise.all([
      ctx.fetchData(),
      ctx.fetchEntity(`/gw/ml/${MODEL}/predictions`, { limit: '500' }),
    ]);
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

    // The model rows are one per commodity (district = commodity name), so a
    // picked commodity narrows them the same way it narrows the hub rows.
    const pick = ctx.filters.commodity && ctx.filters.commodity !== 'all' ? String(ctx.filters.commodity) : null;
    const ml = (mlRows ?? []).filter(r => !pick || String(r.district) === pick);
    if (ml.length) {
      const atRisk = ml.filter(r => daysLeft(r) <= horizon).length;
      cells.push({
        icon: 'i-chart-line',
        iconColor: t.navy['600'],
        label: `National model, out in ${horizon} days`,
        value: String(atRisk),
        status: atRisk > 0 ? 'alert' : 'good',
        foot: `Of ${ml.length} commodities`,
      });
    }
    if (!cells.length) { ctx.empty('No stockout projection available for the selected filters.'); return; }
    return kpiStrip(ctx.el, cells, t, 4);
  },
};
export default def;
