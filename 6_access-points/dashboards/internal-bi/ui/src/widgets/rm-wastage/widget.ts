/**
 * Wastage, % of received units (Resource, History and supporting evidence).
 * wastage_score = expired or damaged units / received units x 100 over the
 * selected period, national (the mart has no region). A ranked bar of the 14
 * highest; the line above names that selection (top 14 of all commodities
 * with receipts) and the window. Bands: High (10% or more), Moderate (3 to
 * 10%), Low (under 3%), counted over ALL commodities with receipts (n_total
 * and the band counts are computed before the gateway's 14-row cap).
 *
 * DATA CONTRACT: commodity · wastage_score:num(%) · use_band · n_total · n_high ·
 *   n_moderate · n_low · first_month · last_month ('YYYY-MM').
 * reactsTo: programme · period · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { lollipop } from '../_shared/charts';
import { NA, numOrNull, fmtMonth } from '../_shared/format';

const def: WidgetDef = {
  id: 'rm-wastage',
  reactsTo: ['programme', 'period', 'commodity'],
  async render(ctx: WidgetCtx) {
    // A commodity without a wastage value is left out, never drawn as 0%.
    const rows = (await ctx.fetchData())?.filter(r => numOrNull(r.wastage_score) != null);
    if (!rows || !rows.length) { ctx.empty('No wastage data for the selected filters.'); return; }
    const t = ctx.theme;
    const r0 = rows[0];
    const nTotal = numOrNull(r0.n_total) ?? rows.length;
    const m1 = fmtMonth(r0.first_month), m2 = fmtMonth(r0.last_month);
    const window = r0.first_month && r0.last_month ? (m1 === m2 ? m1 : `${m1} to ${m2}`) : '';
    // lollipop draws its first category at the bottom: ascending in, highest on top.
    const data = rows.map(r => ({ name: String(r.commodity ?? '-'), value: Number(r.wastage_score) }))
      .sort((a, b) => a.value - b.value);
    const mix = [
      { label: 'High wastage', sub: '10% or more', v: numOrNull(r0.n_high), col: t.status.alert },
      { label: 'Moderate wastage', sub: '3 to 10%', v: numOrNull(r0.n_moderate), col: t.status.watch },
      { label: 'Low wastage', sub: 'under 3%', v: numOrNull(r0.n_low), col: t.status.good },
    ];
    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]};margin-bottom:.2rem">Highest ${rows.length} of ${nTotal.toLocaleString()} commodities with receipts, national${window ? `, ${window}` : ''}</div>
      <div style="display:flex;gap:1rem">
        <div class="rm-wt-bar" style="flex:1;min-width:0"></div>
        <div style="width:150px;flex-shrink:0;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:.8rem">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:${t.ink[3]}">All ${nTotal.toLocaleString()} commodities</div>
          ${mix.map(m => `<div>
            <div style="font-size:1.6rem;font-weight:800;color:${m.col};font-variant-numeric:tabular-nums;line-height:1">${m.v ?? NA}</div>
            <div style="font-size:.76rem;font-weight:600;color:${t.ink[1]}">${m.label}</div>
            <div style="font-size:.7rem;color:${t.ink[3]}">${m.sub}</div></div>`).join('')}
        </div>
      </div>`;
    const mount = ctx.el.querySelector('.rm-wt-bar') as HTMLElement;
    return lollipop(mount, data, t, { pct: true, highIsBad: true, xMax: Math.max(5, Math.ceil(Math.max(...data.map(d => d.value)) * 1.2)) });
  },
};
export default def;
