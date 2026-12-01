/** Rainfall and cases lag correlation per disease, from
 *  bi_idsr.mart_idsr_climate_correlation. Without a region filter each bar is
 *  the national pooled value (cases and lagged rainfall standardised within each
 *  region, pooled, one common lag); with a region filter, that region's own
 *  value. The lag (weeks between rainfall and cases) is the strongest of 0, 2,
 *  4 and 8 weeks; it and the number of week pairs are in the bar's tooltip.
 *  The correlation covers its own analysis weeks, so the page period does not
 *  apply to it.
 *  The bars slide in once, the first time the chart scrolls into view (600 ms,
 *  ease-out); later redraws, and a reduced-motion setting, draw them at once. */
import * as echarts from 'echarts';
import type { WidgetDef } from '../../runtime/types';
import { divergingBar } from '../_shared/charts';
import { isClimateSensitive, regionName } from '../_shared/reference';

const CHART_H = 300;
/** The entry animation plays once per page load. */
let entryPlayed = false;

const def: WidgetDef = {
  id: 'dz-climate-corr',
  reactsTo: ['geography', 'programme'],
  async render(ctx) {
    if (!isClimateSensitive(ctx.filters.programme)) {
      ctx.empty('Lag correlation applies to climate-sensitive programmes and diseases.'); return;
    }
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No lag-correlation data for the current scope.'); return; }
    const present = rows.filter(r => r.rainfall_lag_correlation != null);
    if (!present.length) { ctx.empty('Climate feed not connected'); return; }
    const national = present[0].geography_level === 'national';
    const regions = [...new Set(present.map(r => String(r.region_id ?? '')))].filter(Boolean);
    const data = present.slice(0, 10).map(r => ({
      name: `${r.disease_label}${!national && regions.length > 1 ? `, ${regionName(String(r.region_id))}` : ''}`,
      value: +Number(r.rainfall_lag_correlation).toFixed(2),
      note: `rainfall ${r.lag_weeks} weeks earlier, ${r.n_week_pairs} week pairs`,
    }));
    const t = ctx.theme;
    ctx.el.innerHTML = `
      <div class="cl-mount" style="min-height:${CHART_H}px"></div>`;
    const mount = ctx.el.querySelector('.cl-mount') as HTMLElement;
    let reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* no matchMedia */ }
    const animate = !entryPlayed && !reduce;
    let cleanup: (() => void) | undefined;
    let io: IntersectionObserver | undefined;
    const draw = () => {
      cleanup = divergingBar(mount, data, t, { height: CHART_H, barWidth: 20 });
      if (!animate) return;
      entryPlayed = true;
      // The chart's first resize (its size observer) ends any running animation,
      // so the entry animation is replayed once that has fired. Same chart and
      // options; only the animation is set here. The chart stays hidden (no
      // layout change) for those two frames so the bars never show at full length first.
      const host = mount.firstElementChild as HTMLElement | null;
      const chart = host ? echarts.getInstanceByDom(host) : undefined;
      if (!host || !chart) return;
      host.style.visibility = 'hidden';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (chart.isDisposed()) return;
        const opt = chart.getOption() as echarts.EChartsOption;
        chart.clear();
        chart.setOption({ ...opt, animation: true, animationDuration: 600, animationEasing: 'cubicOut', animationDurationUpdate: 0 });
        host.style.visibility = '';
      }));
    };
    if (animate && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        if (!entries.some(e => e.isIntersecting)) return;
        io?.disconnect(); io = undefined;
        draw();
      }, { threshold: 0.25 });
      io.observe(mount);
    } else {
      draw();
    }
    return () => { io?.disconnect(); cleanup?.(); };
  },
};
export default def;
