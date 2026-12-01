/**
 * Wastage, % of received units (Resource, History and supporting evidence).
 * wastage_score = expired or damaged units / received units x 100 over the
 * selected period, national (the mart has no region); the treemap shows the 14
 * highest. Bands: High (10% or more), Moderate (3 to 10%), Low (under 3%),
 * counted over ALL commodities with receipts (n_total and the band counts come
 * from the gateway, before its 14-row cap). Each tile is coloured by its own
 * rate on a green to amber to red ramp (the status colours), stretched over the
 * rates shown, so close rates still read as different tiles; the band is in the
 * tile's hover text.
 *
 * DATA CONTRACT: commodity · wastage_score:num(%) · use_band · n_total · n_high ·
 *   n_moderate · n_low · first_month · last_month ('YYYY-MM').
 * reactsTo: programme · period · commodity.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { NA, numOrNull } from '../_shared/format';
import { TOOLTIPS } from '../_shared/tooltips/resource';

const def: WidgetDef = {
  id: 'rm-wastage',
  reactsTo: ['programme', 'period', 'commodity'],
  async render(ctx: WidgetCtx) {
    // A commodity without a wastage value is left out, never drawn as 0%.
    const rows = (await ctx.fetchData())?.filter(r => numOrNull(r.wastage_score) != null);
    if (!rows || !rows.length) { ctx.empty('No wastage data for the selected filters.'); return; }
    const t = ctx.theme;
    // The band (hover text and band counts) comes from the gateway (use_band),
    // else from the same cut-offs.
    const bandOf = (r: any): 'High' | 'Moderate' | 'Low' => {
      const b = String(r.use_band ?? '');
      if (b === 'High' || b === 'Moderate' || b === 'Low') return b;
      const v = Number(r.wastage_score ?? 0);
      return v >= 10 ? 'High' : v >= 3 ? 'Moderate' : 'Low';
    };
    const BAND: Record<'High' | 'Moderate' | 'Low', { col: string; tip: string }> = {
      High: { col: t.status.alert, tip: TOOLTIPS['rm-wastage:high'] },
      Moderate: { col: t.status.watch, tip: TOOLTIPS['rm-wastage:moderate'] },
      Low: { col: t.status.good, tip: TOOLTIPS['rm-wastage:low'] },
    };

    // Wastage bands (share of received units wasted): High 10% or more,
    // Moderate 3 to 10%, Low under 3%, counted over every commodity with receipts.
    const r0 = rows[0];
    const nTotal = numOrNull(r0.n_total) ?? rows.length;
    const mix = [
      { label: 'High wastage', v: numOrNull(r0.n_high), col: BAND.High.col, tip: BAND.High.tip },
      { label: 'Moderate wastage', v: numOrNull(r0.n_moderate), col: BAND.Moderate.col, tip: BAND.Moderate.tip },
      { label: 'Low wastage', v: numOrNull(r0.n_low), col: BAND.Low.col, tip: BAND.Low.tip },
    ];

    ctx.el.innerHTML = `
      <div style="display:flex;gap:1rem">
        <div class="rm-wt-tree" style="flex:1;min-width:0;height:300px"></div>
        <div style="width:170px;flex-shrink:0;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:.8rem">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:${t.ink[3]}">Wastage bands</div>
          ${mix.map(m => `<div data-tip-text="${m.tip}">
            <div style="font-size:1.6rem;font-weight:800;color:${m.col};font-variant-numeric:tabular-nums;line-height:1">${m.v ?? NA}<span style="font-size:.8rem;font-weight:600;color:${t.ink[3]}"> of ${nTotal.toLocaleString()}</span></div>
            <div style="font-size:.8rem;font-weight:600;color:${t.ink[1]}">${m.label}</div></div>`).join('')}
        </div>
      </div>`;

    // Tile colour: the tile's rate placed between the lowest and highest rate
    // shown, on good (low) to watch to alert (high).
    const hex = (c: string) => { const m = /^#?([0-9a-f]{6})$/i.exec(c.trim()); const n = m ? parseInt(m[1], 16) : 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    const stops = [t.status.good, t.status.watch, t.status.alert].map(hex);
    const scores = rows.map(r => Number(r.wastage_score ?? 0));
    const min = Math.min(...scores), span = (Math.max(...scores) - min) || 1;
    const colorFor = (v: number) => {
      const x = Math.max(0, Math.min(1, (v - min) / span)) * (stops.length - 1);
      const i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
      const c = stops[i].map((a, k) => Math.round(a + (stops[i + 1][k] - a) * f));
      return `rgb(${c[0]},${c[1]},${c[2]})`;
    };

    const chart = echarts.init(ctx.el.querySelector('.rm-wt-tree') as HTMLElement);
    chart.setOption({
      textStyle: { fontFamily: t.fontSans },
      tooltip: { formatter: (p: any) => `${p.name}<br/><b>${p.value}%</b> of received units expired or damaged<br/>${p.data?.tip ?? ''}` },
      series: [{
        type: 'treemap', roam: false, nodeClick: false, breadcrumb: { show: false },
        width: '100%', height: '100%', top: 0, left: 0, right: 0, bottom: 0,
        itemStyle: { borderColor: t.paper, borderWidth: 1, gapWidth: 1 },
        label: { show: true, formatter: '{b}\n{c}%', fontSize: 13, color: '#fff', fontWeight: 600, overflow: 'truncate' },
        data: rows.map(r => { const b = BAND[bandOf(r)]; return { name: String(r.commodity ?? '-'), value: Number(r.wastage_score ?? 0), tip: b.tip, itemStyle: { color: colorFor(Number(r.wastage_score ?? 0)) } }; }),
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
