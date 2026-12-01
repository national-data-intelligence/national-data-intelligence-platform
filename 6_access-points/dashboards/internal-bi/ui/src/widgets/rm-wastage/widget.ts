/**
 * Wastage, % of received units (Resource, History and supporting evidence).
 * wastage_score = expired or damaged units / received units x 100 over the
 * selected period, national (the mart has no region); the treemap shows the 14
 * highest. Bands: High (10% or more), Moderate (3 to 10%), Low (under 3%),
 * counted over ALL commodities with receipts (n_total and the band counts come
 * from the gateway, before its 14-row cap).
 *
 * DATA CONTRACT: commodity · wastage_score:num(%) · use_band · n_total · n_high ·
 *   n_moderate · n_low · first_month · last_month ('YYYY-MM').
 * reactsTo: programme · period · commodity.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { NA, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'rm-wastage',
  reactsTo: ['programme', 'period', 'commodity'],
  async render(ctx: WidgetCtx) {
    // A commodity without a wastage value is left out, never drawn as 0%.
    const rows = (await ctx.fetchData())?.filter(r => numOrNull(r.wastage_score) != null);
    if (!rows || !rows.length) { ctx.empty('No wastage data for the selected filters.'); return; }
    const t = ctx.theme;
    const ramp = t.ramps.wastageTreemap;              // high→low wastage
    const scores = rows.map(r => Number(r.wastage_score ?? 0));
    const max = Math.max(...scores), min = Math.min(...scores), span = (max - min) || 1;
    // Shade across the scores actually shown, so close scores still read as different tiles.
    const colorFor = (v: number) => ramp[Math.min(ramp.length - 1, Math.round((1 - (v - min) / span) * (ramp.length - 1)))];

    // Wastage bands (share of received units wasted): High 10% or more,
    // Moderate 3 to 10%, Low under 3%, counted over every commodity with receipts.
    const r0 = rows[0];
    const nTotal = numOrNull(r0.n_total) ?? rows.length;
    const mix = [
      { label: 'High wastage', v: numOrNull(r0.n_high), col: t.status.alert },
      { label: 'Moderate wastage', v: numOrNull(r0.n_moderate), col: t.status.watch },
      { label: 'Low wastage', v: numOrNull(r0.n_low), col: t.status.good },
    ];

    ctx.el.innerHTML = `
      <div style="display:flex;gap:1rem">
        <div class="rm-wt-tree" style="flex:1;min-width:0;height:300px"></div>
        <div style="width:170px;flex-shrink:0;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:.8rem">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:${t.ink[3]}">Wastage bands</div>
          ${mix.map(m => `<div>
            <div style="font-size:1.6rem;font-weight:800;color:${m.col};font-variant-numeric:tabular-nums;line-height:1">${m.v ?? NA}<span style="font-size:.8rem;font-weight:600;color:${t.ink[3]}"> of ${nTotal.toLocaleString()}</span></div>
            <div style="font-size:.76rem;font-weight:600;color:${t.ink[1]}">${m.label}</div></div>`).join('')}
        </div>
      </div>`;

    const chart = echarts.init(ctx.el.querySelector('.rm-wt-tree') as HTMLElement);
    chart.setOption({
      textStyle: { fontFamily: t.fontSans },
      tooltip: { formatter: (p: any) => `${p.name}<br/><b>${p.value}%</b> of received units expired or damaged` },
      series: [{
        type: 'treemap', roam: false, nodeClick: false, breadcrumb: { show: false },
        width: '100%', height: '100%', top: 0, left: 0, right: 0, bottom: 0,
        itemStyle: { borderColor: t.paper, borderWidth: 1, gapWidth: 1 },
        label: { show: true, formatter: '{b}\n{c}%', fontSize: 11, color: '#fff', fontWeight: 600, overflow: 'truncate' },
        data: rows.map(r => ({ name: String(r.commodity ?? '-'), value: Number(r.wastage_score ?? 0), itemStyle: { color: colorFor(Number(r.wastage_score ?? 0)) } })),
      }],
    });
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    // Follow the CARD's size too: a scope reflow (global-filter reactivity)
    // resizes the grid without a window resize; same treatment as the shared
    // bindResize in _shared/charts.ts.
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(chart.getDom()); } catch { /* window resize covers it */ }
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
