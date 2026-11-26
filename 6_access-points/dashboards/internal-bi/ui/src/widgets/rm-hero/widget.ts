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
 * reactsTo: geography · period · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { monthLabel } from '../_shared/reference';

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
    const CARD = `background:${t.paper};border-radius:16px;padding:1rem 1.1rem;box-shadow:var(--shadow-1);display:flex;flex-direction:column;gap:.35rem;min-width:0`;
    const chip = (icon: string, col: string) => `<span style="display:inline-grid;place-items:center;width:32px;height:32px;border-radius:8px;background:${tint(col, 0.12)};color:${col};flex-shrink:0"><svg class="ico" aria-hidden="true"><use href="#${icon}"/></svg></span>`;
    const label = (s: string) => `<span style="font-size:.72rem;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:${t.ink[3]}">${s}</span>`;
    // A lower impact card — vertically centered in its (tall) grid row, no bottom-pinning.
    const stat = (icon: string, col: string, lbl: string, val: string, sub: string) => `
      <div style="${CARD};justify-content:center">
        <div style="display:flex;align-items:center;gap:.55rem">${chip(icon, col)}${label(lbl)}</div>
        <div style="font-size:1.9rem;font-weight:800;letter-spacing:-.03em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1;margin-top:.1rem">${val}</div>
        <div style="font-size:.72rem;color:${t.ink[3]}">${sub}</div>
      </div>`;

    // The big number is NATIONAL (commodities whose national average months of
    // stock is under 3); the region-pair chip carries the regional picture so a
    // national 0 is never read as "no stockouts anywhere". Unmeasured tiles
    // print "-", never 0.
    const n = (v: any) => (v == null ? '-' : Number(v).toLocaleString());
    const month = r.data_month ? monthLabel(r.data_month) : '';
    const pairs = r.commodity_region_pairs == null ? null : Number(r.commodity_region_pairs);
    const total = r.total_region_pairs == null ? null : Number(r.total_region_pairs);
    const pill = (col: string, text: string) => `<span style="display:inline-flex;align-items:center;gap:.3rem;padding:.15rem .5rem;border-radius:999px;background:${tint(col, 0.10)};color:${col};font-size:.7rem;font-weight:700">
            <span style="width:.4rem;height:.4rem;border-radius:50%;background:currentColor"></span>${text}</span>`;
    ctx.el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr;gap:1rem;height:100%">
        <div style="${CARD};grid-column:1 / -1">
          <div style="display:flex;align-items:center;gap:.55rem">${chip('i-package', t.status.watch)}${label('Commodities at risk of stockout')}</div>
          <div style="display:flex;align-items:baseline;gap:.55rem;margin-top:.1rem">
            <div style="font-size:2.2rem;font-weight:800;letter-spacing:-.03em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1">${n(r.commodities_at_risk)}</div>
            <div style="font-size:.72rem;color:${t.ink[3]}">under 3 months of stock, national average${month ? `, ${month}` : ''}</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.25rem">
            ${r.already_stockout == null ? '' : pill(t.status.alert, `${n(r.already_stockout)} stocked out nationally`)}
            ${pairs == null ? '' : pill(t.status.watch, `${pairs.toLocaleString()}${total == null ? '' : ` of ${total.toLocaleString()}`} regional pairs under 3 months`)}
          </div>
        </div>
        ${stat('i-users', t.status.info, 'Services exposed', n(r.services_exposed), 'behind at-risk commodities')}
        ${stat('i-alert', t.status.alert, 'Est. service disruption', n(r.estimated_service_disruption), 'estimated missed services')}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
