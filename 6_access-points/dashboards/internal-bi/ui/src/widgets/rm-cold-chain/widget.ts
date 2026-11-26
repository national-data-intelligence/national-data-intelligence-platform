/**
 * Cold-Chain & Safety (Resource §3).
 * answers.md Q3-rm-cold-chain · insight-notes: KEEP AND EXTEND (conditional on a backing source) —
 * cold-chain integrity linked to immunization safety. Guardrail: supporting card, not an alarm
 * without investigation; do not render an empty lineage as live (G5).
 * Source: bi_supply (cold-chain) + DHIS2 (immunization) + AEFI source.
 *
 * DATA CONTRACT (mock: rm-cold-chain.json) — single row:
 *   temperature_excursions:int · affected_batches:int · recipients_exposed:int ·
 *   linked_aefi_events:int · batch_notes:str
 * reactsTo: geography · period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { monthLabel } from '../_shared/reference';

const def: WidgetDef = {
  id: 'rm-cold-chain',
  reactsTo: ['geography', 'period'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No cold-chain safety data for the selected filters.'); return; }
    const t = ctx.theme;
    // Shared card DNA — matched to the Overview Headline stat cards (paper surface, soft shadow,
    // radius 16, even padding, colored icon chip on one top row). Four distinct on-palette accents.
    const tint = (hex: string, a: number) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
      const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    };
    // Four REAL monthly national values from facility reporting. No batch-level
    // or vaccine-recipient feed exists, so batch / recipient tiles are not shown,
    // and AEFI reports are counted in the same month, not linked to excursions.
    const month = monthLabel(r.month_id);
    const prev = monthLabel(r.prev_month_id);
    const tiles = [
      { v: r.temperature_excursions, icon: 'i-thermo', col: t.status.watch, label: 'Temperature excursions', sub: month ? `${month}, national` : 'latest month, national' },
      { v: r.prev_excursions, icon: 'i-thermo', col: t.navy['600'], label: 'Excursions, previous month', sub: prev ? `${prev}, national` : 'previous month' },
      { v: r.aefi_serious, icon: 'i-syringe', col: t.status.alert, label: 'Serious AEFI reports', sub: 'same month, not linked to batches' },
      { v: r.aefi_mild, icon: 'i-users', col: t.status.info, label: 'Mild AEFI reports', sub: month ? `${month}, national` : 'same month' },
    ];
    ctx.el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:1fr;gap:1rem;height:100%">
        ${tiles.map(x => `<div style="background:${t.paper};border-radius:16px;padding:1rem 1.1rem;box-shadow:var(--shadow-1);display:flex;flex-direction:column;justify-content:center;gap:.35rem;min-width:0">
          <div style="display:flex;align-items:center;gap:.55rem">
            <span style="display:inline-grid;place-items:center;width:32px;height:32px;border-radius:8px;background:${tint(x.col, 0.12)};color:${x.col};flex-shrink:0"><svg class="ico" aria-hidden="true"><use href="#${x.icon}"/></svg></span>
            <span style="font-size:.72rem;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:${t.ink[3]}">${x.label}</span>
          </div>
          <div style="font-size:1.9rem;font-weight:800;letter-spacing:-.03em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1;margin-top:.1rem">${x.v == null ? '-' : Number(x.v).toLocaleString()}</div>
          <div style="font-size:.72rem;color:${t.ink[3]}">${x.sub}</div></div>`).join('')}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
