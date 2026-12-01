/**
 * Gaps between maternal services by region (Service §2).
 * Per region, the gap between consecutive DHIS2 maternal services (ANC1 to ANC4, ANC4 to skilled
 * birth, skilled birth to PNC1) in points of ANC1, over the period window. The three gaps add up
 * to 100 minus PNC1 as % of ANC1. Separate counts, not a followed cohort. A negative gap means the
 * later service recorded more than the earlier one; when one occurs a one-line note says so.
 * Horizontal stacked bars with a compact legend at the side (owner request for this card). The
 * bars grow in once, the first time the chart scrolls into view (600 ms, ease-out); later
 * renders and reduced-motion users get the bars without the animation.
 * DATA CONTRACT: region · anc1_anc4_gap_pts · anc4_sba_gap_pts · sba_pnc1_gap_pts ·
 *   total_gap_pts (num|null). reactsTo: geography · period.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { numOrNull } from '../_shared/format';
import { regionName } from '../_shared/reference';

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

const LEGEND_W = 104;   // side legend column, text wraps inside it

const def: WidgetDef = {
  id: 'sv-dropoff-region',
  reactsTo: ['geography', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No regional maternal service data for the selected filters.'); return; }
    const t = ctx.theme;
    const cats = rows.map(r => regionName(String(r.region ?? '-')));
    const keys = ['anc1_anc4_gap_pts', 'anc4_sba_gap_pts', 'sba_pnc1_gap_pts'];
    const negative = rows.some(r => keys.some(k => (numOrNull(r[k]) ?? 0) < 0));
    ctx.el.innerHTML = `<div class="sv-do-mount" style="width:100%;height:${Math.max(340, cats.length * 26 + 60)}px"></div>${negative
      ? `<div style="font-size:.8rem;color:${t.ink[3]};margin-top:.3rem">Bars left of zero: the later service recorded more than the earlier one.</div>`
      : ''}`;
    const series = [
      { name: 'ANC1 to ANC4, points', key: keys[0], color: t.navy['700'] },
      { name: 'ANC4 to skilled birth, points', key: keys[1], color: t.navy['500'] },
      { name: 'Skilled birth to PNC1, points', key: keys[2], color: t.ink[3] },
    ];
    const host = ctx.el.querySelector('.sv-do-mount') as HTMLElement;
    const chart = echarts.init(host);
    const stopView = onFirstView(host, animate => chart.setOption({
      animation: animate, animationDuration: 600, animationEasing: 'cubicOut',
      textStyle: { fontFamily: t.fontSans },
      legend: {
        orient: 'vertical', right: 0, top: 'middle', icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 10,
        textStyle: { fontSize: 13, lineHeight: 16, color: t.ink[1], width: LEGEND_W - 16, overflow: 'break' },
      },
      grid: { left: 8, right: LEGEND_W + 12, top: 8, bottom: 24, containLabel: true },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: { type: 'value', axisLabel: { fontSize: 13, color: t.ink[3] }, splitLine: { show: false } },
      yAxis: { type: 'category', data: cats, axisLabel: { fontSize: 13, color: t.ink[1] }, axisLine: { show: false }, axisTick: { show: false } },
      series: series.map(s => ({
        name: s.name, type: 'bar', stack: 'total', barWidth: 14, itemStyle: { color: s.color },
        data: rows.map(r => numOrNull(r[s.key])),
      })),
    }));
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(host); } catch { /* window resize covers it */ }
    return () => { stopView(); window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
