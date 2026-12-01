/**
 * Malaria testing by month (Service, Indicator results against target).
 * Reuses the sv-compliance widget id: the clinical-compliance chart it held had
 * no data source and was never placed; its fetcher now serves this chart.
 *
 * Bars: malaria rapid diagnostic tests performed in the scope each month
 * (DHIS2 MAL-RDT, monthly totals), the selected period's months in full colour
 * and the earlier context months lighter (40% opacity). Where the demand model made an
 * estimate (a hub stockout month with measured days), a dashed segment on top
 * of the bar shows the estimated tests not done; the bar plus the segment is the
 * estimated demand. It is an estimate under a stated assumption, not a target
 * or a count; the method comes from the model (mart_service_demand_estimate,
 * the same model the Resource impact table reads). Line: facilities that
 * reported RDTs, so a reporting dip is not read as a stock effect.
 *
 * DATA CONTRACT (one row per month): month_id · tests · facilities_reporting ·
 *   facilities_expected · has_estimate · estimated_demand · est_missed ·
 *   not_estimated · days_out · days_with_stock · stockout_commodity · hubs_out ·
 *   method · as_of_date · in_window · window_label · chart_label.
 * reactsTo: geography · programme · period.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { numOrNull, fmtCount, fmtNum, fmtMonth } from '../_shared/format';
import { regionName } from '../_shared/reference';
import { detailsHtml, bindDetails, escHtml } from '../_shared/details';

const def: WidgetDef = {
  id: 'sv-compliance',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    const prog = ctx.filters.programme && ctx.filters.programme !== 'all' ? String(ctx.filters.programme) : '';
    if (!rows || !rows.length) {
      ctx.empty(prog && prog !== 'MALARIA'
        ? 'This chart covers malaria testing; it has no data for the selected programme.'
        : 'No malaria testing reported for the selected filters.');
      return;
    }
    const t = ctx.theme;
    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(String(ctx.filters.geography)) : 'National';
    const months = rows.map(r => fmtMonth(r.month_id));
    const tests = rows.map(r => numOrNull(r.tests));
    const gap = rows.map(r => (r.has_estimate ? numOrNull(r.est_missed) : null));
    const fac = rows.map(r => numOrNull(r.facilities_reporting));

    // The month to state in words: the latest estimated month, else the window's last month.
    const est = [...rows].reverse().find(r => r.has_estimate && numOrNull(r.est_missed) != null);
    const lastIdx = rows.length - 1;
    const keyIdx = est ? rows.indexOf(est) : lastIdx;
    const key = rows[keyIdx];
    const prev = keyIdx > 0 ? rows[keyIdx - 1] : null;
    const kT = numOrNull(key.tests), pT = prev ? numOrNull(prev.tests) : null;
    const change = kT != null && pT != null
      ? `${kT > pT ? 'up from' : kT < pT ? 'down from' : 'level with'} ${fmtCount(pT)} in ${fmtMonth(prev!.month_id)}` : '';
    const facText = numOrNull(key.facilities_reporting) != null
      ? `${fmtCount(key.facilities_reporting)}${numOrNull(key.facilities_expected) != null ? ` of ${fmtCount(key.facilities_expected)}` : ''} facilities reported` : '';
    const estText = est
      ? `; estimated demand about ${fmtCount(est.estimated_demand)}, ${fmtCount(est.est_missed)} short during the stockout`
      : '';
    const lead = `<strong>${escHtml(fmtMonth(key.month_id))}</strong>: ${fmtCount(key.tests)} tests${change ? `, ${change}` : ''}${estText}. ${facText}.`;
    const notEst = rows.reduce((n, r) => n + (numOrNull(r.not_estimated) ?? 0), 0);

    const method = est ? `<p>${escHtml(est.method ?? '')}</p>
      <p>${escHtml(fmtMonth(est.month_id))}: ${escHtml(est.stockout_commodity ?? '')} out at ${escHtml(est.hubs_out ?? '')} for ${fmtNum(est.days_out)} of the month's days. `
      + `${fmtCount(est.tests)} tests on ${fmtNum(est.days_with_stock)} days with stock gives about ${fmtCount(est.estimated_demand)} for the month. The Resource page's impact table reads the same estimate.</p>` : '';
    const notes = `${method}<p>Stock (HCMIS) and tests (DHIS2) are monthly observations; nothing here is measured within a month.</p>`
      + (notEst ? `<p>${notEst} region-month${notEst === 1 ? '' : 's'} in view had a hub at zero stock at month end with days not measured; no estimate is shown for ${notEst === 1 ? 'it' : 'them'}.</p>` : '');

    ctx.el.style.cssText = 'display:flex;flex-direction:column;height:100%';
    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]}">${escHtml(geo)}, ${escHtml(String(rows[0].chart_label ?? ''))}; rapid diagnostic tests performed (DHIS2 MAL-RDT), monthly totals</div>
      <div style="font-size:.8rem;color:${t.ink[1]};margin:.35rem 0 .2rem;line-height:1.35">${lead}</div>
      <div class="sv-tst-chart" style="flex:1;min-height:230px"></div>
      ${detailsHtml({ label: 'How the estimate is made', html: notes })}`;

    const inWin = rows.map(r => !!r.in_window);
    const chart = echarts.init(ctx.el.querySelector('.sv-tst-chart') as HTMLElement);
    chart.setOption({
      textStyle: { fontFamily: t.fontSans },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 10.5, color: t.ink[1] },
        data: ['Tests performed (left axis)', ...(est ? [{ name: 'Estimated demand not met (estimate)', itemStyle: { color: t.paper, borderColor: t.navy['700'], borderWidth: 1, borderType: 'dashed' } }] : []), 'Facilities reporting (right axis)'] },
      grid: { left: 48, right: 40, top: 44, bottom: 26 },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: (ps: any[]) => {
          const i = ps[0]?.dataIndex ?? 0; const r = rows[i];
          const lines = [`<b>${escHtml(months[i])}</b>`, `Tests performed: ${fmtCount(r.tests)}`];
          if (r.has_estimate) lines.push(`Estimated demand: ${fmtCount(r.estimated_demand)} (estimate)`);
          lines.push(`Facilities reporting: ${fmtCount(r.facilities_reporting)}${numOrNull(r.facilities_expected) != null ? ` of ${fmtCount(r.facilities_expected)}` : ''}`);
          return lines.join('<br/>');
        },
      },
      xAxis: { type: 'category', data: months, axisTick: { show: false },
        axisLabel: { fontSize: 9, color: t.ink[3], hideOverlap: true, formatter: (v: string) => v.replace(/ (\d{2})(\d{2})$/, ' $2') } },
      yAxis: [
        { type: 'value', axisLabel: { fontSize: 9, color: t.ink[3] }, splitLine: { lineStyle: { color: t.line } } },
        { type: 'value', position: 'right', minInterval: 1, axisLabel: { fontSize: 9, color: t.ink[3] }, splitLine: { show: false } },
      ],
      series: [
        { name: 'Tests performed (left axis)', type: 'bar', stack: 'demand', barWidth: '58%', color: t.navy['700'],
          data: tests.map((v, i) => ({ value: v, itemStyle: { color: t.navy['700'], opacity: inWin[i] ? 1 : 0.4, borderRadius: gap[i] ? 0 : [3, 3, 0, 0] } })) },
        ...(est ? [{ name: 'Estimated demand not met (estimate)', type: 'bar', stack: 'demand', color: t.paper,
          data: gap.map(v => (v == null ? null : { value: v, itemStyle: { color: t.paper, borderColor: t.navy['700'], borderWidth: 1.5, borderType: 'dashed', borderRadius: [3, 3, 0, 0] } })),
          label: { show: true, position: 'top', fontSize: 9.5, color: t.ink[2],
            formatter: (p: any) => (rows[p.dataIndex]?.has_estimate ? `${fmtCount(rows[p.dataIndex].estimated_demand)} est.` : '') } }] : []),
        { name: 'Facilities reporting (right axis)', type: 'line', yAxisIndex: 1, symbol: 'circle', symbolSize: 4, color: t.ink[3],
          lineStyle: { width: 1.4, color: t.ink[3] }, itemStyle: { color: t.ink[3] }, data: fac },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(chart.getDom()); } catch { /* window resize covers it */ }
    const unbind = bindDetails(ctx.el);
    return () => { unbind(); window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
