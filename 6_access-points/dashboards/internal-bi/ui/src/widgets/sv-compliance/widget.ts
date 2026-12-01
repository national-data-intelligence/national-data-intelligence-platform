/**
 * Malaria testing by month (Service, Indicator results against target).
 * Reuses the sv-compliance widget id: the clinical-compliance chart it held had
 * no data source and was never placed; its fetcher now serves this chart.
 *
 * Title and chart only. Bars: malaria rapid diagnostic tests performed in the
 * scope each month (DHIS2 MAL-RDT, monthly totals), the selected period's
 * months in full colour and the earlier context months lighter. Where the
 * demand model made an estimate (a hub stockout month with measured days), an
 * amber segment on top of the bar is the estimated tests not done; the bar plus
 * the segment is the estimated demand (mart_service_demand_estimate, the same
 * model the Resource impact table reads). Grey line: facilities that reported
 * RDTs, on the right axis. The three are told apart by hue; the values, with
 * "estimate" on the estimated ones, are in the tooltip.
 *
 * DATA CONTRACT (one row per month): month_id · tests · facilities_reporting ·
 *   facilities_expected · has_estimate · estimated_demand · est_missed ·
 *   not_estimated · days_out · days_with_stock · stockout_commodity · hubs_out ·
 *   method · as_of_date · in_window · window_label · chart_label.
 * reactsTo: geography · programme · period.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { numOrNull, fmtCount, fmtMonth } from '../_shared/format';
import { escHtml } from '../_shared/details';

const def: WidgetDef = {
  id: 'sv-compliance',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No malaria testing reported for the selected filters.'); return; }
    const t = ctx.theme;
    const months = rows.map(r => fmtMonth(r.month_id));
    const tests = rows.map(r => numOrNull(r.tests));
    const gap = rows.map(r => (r.has_estimate ? numOrNull(r.est_missed) : null));
    const fac = rows.map(r => numOrNull(r.facilities_reporting));
    const hasGap = gap.some(v => v != null);
    const inWin = rows.map(r => !!r.in_window);
    const EST = t.status.watch;

    ctx.el.style.cssText = 'display:flex;flex-direction:column;height:100%';
    ctx.el.innerHTML = `
      <div class="sv-tst-chart" style="flex:1;min-height:230px"></div>`;

    const chart = echarts.init(ctx.el.querySelector('.sv-tst-chart') as HTMLElement);
    chart.setOption({
      textStyle: { fontFamily: t.fontSans },
      grid: { left: 60, right: 44, top: 16, bottom: 30 },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: (ps: any[]) => {
          const i = ps[0]?.dataIndex ?? 0; const r = rows[i];
          const lines = [`<b>${escHtml(months[i])}</b>`, `Tests performed: ${fmtCount(r.tests)}`];
          if (r.has_estimate && numOrNull(r.est_missed) != null) {
            lines.push(`Estimated tests missed: ${fmtCount(r.est_missed)} (estimate)`);
            lines.push(`Estimated demand: ${fmtCount(r.estimated_demand)} (estimate)`);
          }
          lines.push(`Facilities reporting: ${fmtCount(r.facilities_reporting)}${numOrNull(r.facilities_expected) != null ? ` of ${fmtCount(r.facilities_expected)}` : ''}`);
          return lines.join('<br/>');
        },
      },
      xAxis: { type: 'category', data: months, axisTick: { show: false },
        axisLabel: { fontSize: 13, color: t.ink[3], hideOverlap: true, formatter: (v: string) => v.replace(/ (\d{2})(\d{2})$/, ' $2') } },
      yAxis: [
        { type: 'value', axisLabel: { fontSize: 13, color: t.ink[3] }, splitLine: { lineStyle: { color: t.line } } },
        { type: 'value', position: 'right', minInterval: 1, axisLabel: { fontSize: 13, color: t.ink[3] }, splitLine: { show: false } },
      ],
      series: [
        { name: 'Tests performed', type: 'bar', stack: 'demand', barWidth: '58%', color: t.navy['700'],
          data: tests.map((v, i) => ({ value: v, itemStyle: { color: t.navy['700'], opacity: inWin[i] ? 1 : 0.4, borderRadius: gap[i] ? 0 : [3, 3, 0, 0] } })) },
        ...(hasGap ? [{ name: 'Estimated tests missed', type: 'bar', stack: 'demand', color: EST,
          data: gap.map(v => (v == null ? null : { value: v, itemStyle: { color: EST, opacity: 0.55, borderColor: EST, borderWidth: 1, borderType: 'dashed', borderRadius: [3, 3, 0, 0] } })) }] : []),
        { name: 'Facilities reporting', type: 'line', yAxisIndex: 1, symbol: 'circle', symbolSize: 4, color: t.ink[3],
          lineStyle: { width: 1.4, color: t.ink[3] }, itemStyle: { color: t.ink[3] }, data: fac },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(chart.getDom()); } catch { /* window resize covers it */ }
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
