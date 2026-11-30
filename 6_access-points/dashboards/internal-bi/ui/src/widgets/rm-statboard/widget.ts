/**
 * Commodity status cards + Facility Integrity (Resource §1).
 * answers.md Q3-rm-statboard. Four supply-readiness stat cards (Drugs & Supplies, Availability,
 * Stockout Rate, Inventory Value at Risk) plus a Facility Integrity strip (mapping coverage,
 * unmapped, active-but-silent) — the integrity strip promotes rm-facilities' latent value
 * (insight-notes TRANSFORM) and replaces the source-less workforce/equipment vanity cards.
 * Guardrail: silent ≠ closed; unmapped ≠ nonexistent (labelled).
 * Source: bi_supply.mart_resource_allocation + MFR/DQ (integrity).
 *
 * DATA CONTRACT (mock: rm-statboard.json) — rows keyed by `kind`:
 *   kind='stat': label · value:num · unit:'percent'|'etb-m' · target:str · delta_text:str ·
 *                delta_good:bool · spark:int[]
 *   kind='integrity': label · value:num · unit:'percent'|'count'
 * reactsTo: geography · period · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { iconCard } from '../_shared/charts';
import { moneyM } from '../_shared/reference';
import { naHtml, numOrNull } from '../_shared/format';

// A NULL value renders as NA, never as 0.
const fmt = (raw: unknown, unit: string) => {
  const v = numOrNull(raw);
  if (v == null) return naHtml();
  return unit === 'percent' ? `${v}%` : unit === 'etb-m' ? moneyM(v)
    : unit === 'months' ? `${v} mo` : v.toLocaleString();
};

const def: WidgetDef = {
  id: 'rm-statboard',
  reactsTo: ['geography', 'period', 'commodity'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No resource statboard data for the selected filters.'); return; }
    const t = ctx.theme;
    // Mock contract keys stat tiles kind='stat'; the live fetcher emits one kind
    // PER METRIC (availability/mos/stockout/…). Treat every non-integrity row as
    // a stat tile so both vocabularies render.
    const stats = rows.filter(r => r.kind !== 'integrity');
    const integ = rows.filter(r => r.kind === 'integrity');

    // Icons keyed by the fetcher's kind, so a label rename keeps its icon.
    const ICON: Record<string, string> = {
      availability: 'i-check-circle', mos: 'i-calendar', stockout: 'i-x-circle', wastage: 'i-pill',
    };
    const card = (r: any) =>
      iconCard(t, { label: String(r.label ?? ''), value: fmt(r.value, String(r.unit ?? '')), icon: ICON[String(r.kind)] ?? 'i-chart-bar', color: t.navy['600'] });

    ctx.el.style.cssText = 'display:flex;flex-direction:column;height:100%';
    ctx.el.innerHTML = `
      <div style="flex:1;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:1fr;gap:.8rem">${stats.map(card).join('')}</div>
      ${integ.length ? `<div style="margin-top:.8rem;padding-top:.7rem;border-top:1px solid ${t.line}">
        <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:${t.ink[3]};margin-bottom:.5rem">Facility Integrity</div>
        <div style="display:flex;gap:1.4rem">
          ${integ.map(r => `<div>
            <div style="font-size:1.15rem;font-weight:800;color:${t.ink[0]};font-variant-numeric:tabular-nums">${fmt(r.value, String(r.unit ?? 'count'))}</div>
            <div style="font-size:.72rem;color:${t.ink[3]}">${r.label}</div></div>`).join('')}
        </div>
      </div>` : ''}`;
    return () => { /* pure DOM */ };
  },
};
export default def;
