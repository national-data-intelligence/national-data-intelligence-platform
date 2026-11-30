/**
 * Stockout Watch — headline hero (Resource §1).
 * answers.md Q3-rm-hero · insight-notes: KEEP AND EXTEND — the AMC-based stockout count is real
 * warehouse output; add a secondary read (services exposed behind the stockouts) so the headline
 * is IMPACT, not just inventory. Guardrail G6: no population-impact claim until a denominator lands
 * (we show services exposed via DHIS2 volume, NOT population).
 * Source: bi_supply.mart_resource_allocation/stockout_forecast (+ DHIS2 service volume + MFR).
 *
 * DATA CONTRACT (mock: rm-hero.json) — single row:
 *   commodities_at_risk:int · commodity_region_pairs:int · already_stockout:int ·
 *   value_at_risk_etb:num · services_exposed:int · estimated_service_disruption:int ·
 *   urgent_items:str ("name|days;name|days;…")
 * Live fetcher adds: commodities_total · total_region_pairs · data_month ·
 *   pairs_out · commodities_out · out_as_of · out_where (M3) · missed_window_start · missed_window_end.
 * reactsTo: geography · period · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { iconCard } from '../_shared/charts';
import { NA, naHtml, numOrNull, fmtCount } from '../_shared/format';

/** 'YYYY-MM' or 'YYYY-MM-DD' -> 'Jun 2026' ('' when absent). */
const monthName = (v: unknown): string => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
};
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const def: WidgetDef = {
  id: 'rm-hero',
  reactsTo: ['geography', 'period', 'commodity'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No stockout headline data for the selected filters.'); return; }
    const t = ctx.theme;
    // Shared card DNA — copied from the Overview Headline stat cards (ov-benchmarks) so these read
    // as the same, considered system: paper surface, soft shadow, radius 16, even 1rem 1.1rem padding.
    // Borderless (owner rule: cards never have borders) — the soft shadow carries the elevation.
    const tint = (hex: string, a: number) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
      const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    };
    const pill = (col: string, text: string, title: string) => `<span title="${esc(title)}" style="display:inline-flex;align-items:center;gap:.3rem;align-self:flex-start;padding:.15rem .5rem;border-radius:999px;background:${tint(col, 0.10)};color:${col};font-size:.7rem;font-weight:700">
      <span style="width:.4rem;height:.4rem;border-radius:50%;background:currentColor"></span>${text}</span>`;

    // Headline (M5): national commodities under 3 months, of those with a
    // months-of-stock value. Out of stock now (M3) is a separate measure from
    // hub stock on hand at zero, never mixed with the projections.
    const atRisk = numOrNull(r.commodities_at_risk);
    const total = numOrNull(r.commodities_total);
    const month = monthName(r.data_month);
    const outPairs = numOrNull(r.pairs_out);
    const outMonth = monthName(r.out_as_of);
    const outText = `Out of stock now: ${outPairs == null ? NA : outPairs.toLocaleString()} hub-commodity pairs`
      + (outMonth && outMonth !== month ? `, ${outMonth}` : '');
    const outTitle = `Hub stock on hand at zero${r.out_as_of ? `, as of ${r.out_as_of}` : ''}: `
      + (outPairs ? String(r.out_where ?? '') : 'none');
    const pairs = numOrNull(r.commodity_region_pairs);
    const pairsTotal = numOrNull(r.total_region_pairs);
    const pills = [
      pill(outPairs ? t.status.alert : t.ink[3], outText, outTitle),
      pairs == null || !pairsTotal ? ''
        : pill(t.status.watch, `${pairs.toLocaleString()} of ${pairsTotal.toLocaleString()} region-commodity pairs under 3 months`,
          `Region and commodity pairs with under 3 months of stock${month ? `, ${month}` : ''}`),
    ].join('');
    const extra = `<div style="font-size:.72rem;color:${t.ink[3]}">${total ? `of ${total.toLocaleString()} commodities` : ''}${total && month ? ', ' : ''}${month}</div>
      <div style="display:flex;flex-wrap:wrap;gap:.35rem">${pills}</div>`;
    const missedTo = monthName(r.missed_window_end);
    const val = (v: unknown) => (numOrNull(v) == null ? naHtml() : fmtCount(v));
    ctx.el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr;gap:1rem;height:100%">
        <div style="grid-column:1 / -1">${iconCard(t, { label: 'Commodities under 3 months, national', value: atRisk == null || !total ? naHtml() : String(atRisk), icon: 'i-package', color: t.navy['600'], extra, big: true })}</div>
        ${iconCard(t, { label: 'Services exposed', value: val(r.services_exposed), icon: 'i-users', color: t.navy['600'] })}
        ${iconCard(t, { label: missedTo ? `Estimated services missed, last 12 months to ${missedTo}` : 'Estimated services missed', value: val(r.estimated_service_disruption), icon: 'i-trend-down', color: t.navy['600'] })}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
