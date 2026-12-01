/**
 * Hub stock: days of cover remaining (Resource, Upcoming supply risks).
 * One bar per hub x commodity with stock left, soonest at the top, from
 * bi_supply.mart_supply_stockout_forecast: days_left = stock on hand / 12-month
 * average consumption x 30, as of the hub's latest stock date. It is a
 * consumption projection, not a model: it assumes consumption stays at the
 * 12-month average and no receipts arrive.
 * Pairs already at zero stock are excluded in the gateway (they are the
 * Stockout Watch's out-of-stock count). The gateway caps the rows at 12;
 * n_pairs is the true number of pairs with stock. A region filter keeps the
 * hubs serving that region (gateway, epss_hub_catchment).
 *
 * No line is printed above the chart: the hover text names each pair, its
 * days of cover and the stock date.
 *
 * DATA CONTRACT: commodity · hub · days_left:int · as_of · n_pairs:int · floor_days · horizon_days
 * reactsTo: geography · commodity.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { numOrNull, fmtDate } from '../_shared/format';

const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');
const reducedMotion = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

const def: WidgetDef = {
  id: 'rm-forecast',
  reactsTo: ['geography', 'commodity'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No days-to-stockout forecast for the selected filters.'); return; }
    const t = ctx.theme;
    // The same commodity can appear once per hub, so each mark names its hub.
    // echarts draws the first category at the bottom, so the list goes in
    // longest first and the soonest pair lands at the top.
    const data = rows.filter(r => numOrNull(r.days_left) != null).map(r => ({
      name: r.hub ? `${String(r.commodity ?? '-')}, ${hubShort(r.hub)}` : String(r.commodity ?? '-'),
      value: Number(r.days_left),
    })).sort((a, b) => b.value - a.value);
    if (!data.length) { ctx.empty('No days-to-stockout forecast for the selected filters.'); return; }
    const asOf = rows[0]?.as_of ? fmtDate(rows[0].as_of) : '';
    const xMax = Math.max(10, Math.ceil((Math.max(...data.map(d => d.value)) * 1.1) / 10) * 10);

    // Lollipop marks on the shared slate scale, kept in its denser part so the
    // longest cover still reads: the soonest pair is the darkest.
    const vals = data.map(d => d.value);
    const sorted = [...vals].sort((a, b) => a - b);
    const colorFor = (v: number) => t.amber(1 - 0.55 * (sorted.indexOf(v) / Math.max(1, vals.length - 1)));

    const host = document.createElement('div');
    host.style.height = `${Math.max(200, data.length * 34 + 40)}px`;
    host.style.width = '100%';
    ctx.el.appendChild(host);
    const chart = echarts.init(host);
    const still = reducedMotion();
    const option: echarts.EChartsOption = {
      textStyle: { fontFamily: t.fontSans },
      // Entry animation once, on first view: stems grow from zero and the dots
      // follow. Off when the viewer asks for reduced motion.
      animation: !still,
      animationDuration: 600,
      animationEasing: 'cubicOut',
      animationDurationUpdate: 0,
      grid: { left: 200, right: 60, top: 8, bottom: 30 },
      tooltip: { formatter: (p: any) => `${p.name}<br/><b>${p.value} days</b> of cover${asOf ? `, stock as of ${asOf}` : ''}` },
      xAxis: {
        type: 'value', max: xMax,
        axisLabel: { fontSize: 13, color: t.ink[3] },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'category', data: data.map(d => d.name),
        axisLabel: { fontSize: 13, color: t.ink[1] },
        axisLine: { show: false }, axisTick: { show: false },
      },
      series: [
        { type: 'bar', barWidth: 2, silent: true, data: vals.map(v => ({ value: v, itemStyle: { color: t.line } })) },
        {
          type: 'scatter', symbolSize: 15, z: 5, animationDelay: 150,
          data: vals.map(v => ({ value: v, itemStyle: { color: colorFor(v), borderColor: t.paper, borderWidth: 1.5 } })),
          label: { show: true, position: 'right', fontSize: 13, color: t.ink[2], formatter: (p: any) => `${p.value}` },
        },
      ],
    };

    // Draw when the chart first scrolls into view, so the entry animation is seen.
    let io: IntersectionObserver | undefined;
    let drawn = false;
    const draw = () => { if (drawn) return; drawn = true; io?.disconnect(); chart.setOption(option); };
    if (still || typeof IntersectionObserver === 'undefined') draw();
    else {
      io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) draw(); }, { threshold: 0.2 });
      io.observe(host);
    }

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(host); } catch { /* window resize covers it */ }
    return () => { io?.disconnect(); window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
