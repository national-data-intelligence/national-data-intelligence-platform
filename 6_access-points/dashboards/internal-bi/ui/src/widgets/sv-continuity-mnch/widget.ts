/**
 * Maternal services as % of ANC1 visits (Service §2).
 * DHIS2 monthly counts for ANC1, ANC4, skilled birth and PNC1, summed over the period window
 * and shown as % of ANC1. Separate counts, not a followed cohort of the same women, and not
 * population coverage.
 * The bars grow in once, the first time the chart scrolls into view (600 ms, ease-out);
 * later renders and reduced-motion users get the bars without the animation.
 * DATA CONTRACT: stage · visits:int · pct_of_anc1:num. reactsTo: geography · period.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { fmtCount, numOrNull } from '../_shared/format';

/** Set once the entry animation has played in this page session. */
let played = false;

/** Run `draw(animate)` once the host is first on screen; animate only on the first play. */
function onFirstView(host: HTMLElement, draw: (animate: boolean) => void): () => void {
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (played || reduced || typeof IntersectionObserver === 'undefined') { draw(false); return () => {}; }
  const io = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return;
    io.disconnect();
    played = true;
    draw(true);
  }, { threshold: 0.25 });
  io.observe(host);
  return () => io.disconnect();
}

const def: WidgetDef = {
  id: 'sv-continuity-mnch',
  reactsTo: ['geography', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No maternal service data for the selected filters.'); return; }
    const t = ctx.theme;
    const data = rows.map(r => ({ stage: String(r.stage ?? '-'), pct: numOrNull(r.pct_of_anc1), visits: r.visits }));
    ctx.el.innerHTML = `
      <div class="sv-cont-mount" style="height:100%;min-height:280px"></div>`;
    const host = ctx.el.querySelector('.sv-cont-mount') as HTMLElement;
    const chart = echarts.init(host);
    const stopView = onFirstView(host, animate => chart.setOption({
      animation: animate, animationDuration: 600, animationEasing: 'cubicOut',
      textStyle: { fontFamily: t.fontSans },
      grid: { left: 44, right: 16, top: 28, bottom: 30 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p: any) => `${p[0].name}<br/><b>${p[0].value}%</b> of ANC1<br/>${fmtCount(data[p[0].dataIndex]?.visits)} visits` },
      xAxis: { type: 'category', data: data.map(d => d.stage), axisLabel: { fontSize: 13, color: t.ink[2], interval: 0 }, axisTick: { show: false } },
      yAxis: { type: 'value', max: 100, name: '% of ANC1', nameTextStyle: { fontSize: 13, color: t.ink[3] }, axisLabel: { fontSize: 13, color: t.ink[3], formatter: '{value}%' }, splitLine: { show: false } },
      series: [{
        type: 'bar', barWidth: '54%',
        data: data.map((d, i) => ({ value: d.pct, itemStyle: { color: t.amber(data.length > 1 ? i / (data.length - 1) : 0), borderRadius: [4, 4, 0, 0] } })),
        label: { show: true, position: 'top', fontSize: 13, fontWeight: 700, color: t.ink[1], formatter: '{c}%' },
      }],
    }));
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    // Follow the CARD's size too: a scope reflow (global-filter reactivity)
    // resizes the grid without a window resize; same treatment as the shared
    // bindResize in _shared/charts.ts.
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(chart.getDom()); } catch { /* window resize covers it */ }
    return () => { stopView(); window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
