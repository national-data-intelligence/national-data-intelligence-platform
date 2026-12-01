/**
 * rm-stockout-risk-kpi: Upcoming supply risks strip.
 *
 * One definition of "projected out" for the section (M4, gateway fetcher on
 * bi_supply.mart_supply_stockout_forecast): hub x commodity pairs with stock
 * left whose projected days of cover fall within the stockout_forecast model
 * horizon (30 days), and the distinct commodities among them. The soonest pair
 * comes from the same rows rm-forecast charts. A region filter keeps the hubs
 * serving that region (gateway, epss_hub_catchment); the national model cell
 * stays national (its hover text says so). No line sits under a value: the
 * totals, the hub and the days of cover are in the hover text.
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
import { TOOLTIPS } from '../_shared/tooltips/resource';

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
    const cells: KpiCell[] = [];
    const keys: string[] = [];          // tooltip key per cell, same order
    let soonestTip = '';

    if (p) {
      const pairs = numOrNull(p.pairs_30d);
      const comms = numOrNull(p.commodities_30d);
      cells.push({
        icon: 'i-alert',
        iconColor: t.navy['600'],
        label: `Commodities out within ${horizon} days`,
        value: comms == null ? NA : String(comms),
        status: comms ? 'alert' : 'good',
      });
      keys.push('commodities-30d');
      cells.push({
        icon: 'i-package',
        iconColor: t.navy['600'],
        label: `Hub-commodity pairs out in ${horizon} days`,
        value: pairs == null ? NA : pairs.toLocaleString(),
        status: pairs ? 'alert' : 'good',
      });
      keys.push('pairs-30d');
      // The hub and the days of cover are in the hover text, not under the value.
      const soonDays = numOrNull(p.soonest_days);
      if (p.soonest_commodity) {
        soonestTip = `${String(p.soonest_commodity)}${p.soonest_hub ? `, ${hubShort(p.soonest_hub)} hub` : ''}, ${soonDays == null ? 'cover unknown' : `${soonDays} days of cover`}.`;
      }
      cells.push({
        icon: 'i-clock',
        iconColor: t.navy['600'],
        label: 'Soonest to run out',
        value: String(p.soonest_commodity ?? NA),
        status: 'watch',
      });
      keys.push('soonest');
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
      });
      keys.push('national-model');
    }
    if (!cells.length) { ctx.empty('No stockout projection available for the selected filters.'); return; }
    const cleanup = kpiStrip(ctx.el, cells, t, 4);
    // The metrics sit straight on the card: no inner card background, shadow or
    // border. Each metric's meaning is in its hover text.
    const tiles = [...ctx.el.querySelectorAll<HTMLElement>('.kpi')];
    tiles.forEach((k, i) => {
      Object.assign(k.style, { background: 'transparent', boxShadow: 'none', border: '0', borderRadius: '0', padding: '0', transform: 'none' });
      const tip = TOOLTIPS[`rm-stockout-risk-kpi:${keys[i]}`] ?? '';
      const full = keys[i] === 'soonest' && soonestTip ? `${soonestTip} ${tip}` : tip;
      k.querySelectorAll<HTMLElement>('[title],[data-tip-text]').forEach(x => { x.removeAttribute('title'); x.removeAttribute('data-tip-text'); });
      if (full) k.dataset.tipText = full;
    });
    // Soonest to run out: the name takes the same size as the numbers beside
    // it, on one line; a long name ends in an ellipsis and is in full on hover.
    const si = keys.indexOf('soonest');
    const sv = si >= 0 ? tiles[si]?.querySelector<HTMLElement>('.kpi-val') : null;
    const ref = tiles.find((_, i) => i !== si && /^[0-9.,\s]+$/.test(cells[i].value))?.querySelector<HTMLElement>('.kpi-val');
    if (sv) {
      Object.assign(sv.style, {
        display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        fontSize: ref?.style.fontSize || '2.15rem', fontWeight: ref?.style.fontWeight || '800',
        letterSpacing: ref?.style.letterSpacing || '-.02em', lineHeight: ref?.style.lineHeight || '40px',
      });
      sv.style.removeProperty('-webkit-line-clamp');
      sv.style.removeProperty('-webkit-box-orient');
    }
    return cleanup;
  },
};
export default def;
