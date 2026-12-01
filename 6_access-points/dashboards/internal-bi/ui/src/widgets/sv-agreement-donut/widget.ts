/**
 * EMR and DHIS2 agreement (Service, source comparison) over the period window.
 * A source comparison, not expected vs actual: the EMR fixture facilities are not in the
 * DHIS2 org tree, so the comparison is per region x indicator, each source's rate per
 * reporting facility-month. Agreement = smaller / larger rate. The centre is the mean
 * agreement over the compared rows; the slices are the share of those rows in each band
 * (Agree 80% or more, Moderate 60 to 79%, Low under 60%), so the centre and the slices are
 * two different aggregates (the tooltip gives each slice's share). No month-on-month delta
 * is sent while the EMR fixture is flat month to month.
 * DATA CONTRACT, single row: overall_agreement_pct · agree_pct · moderate_pct · low_pct ·
 *   compared_rows · latest_month.
 * reactsTo: geography · programme · period.
 */
import * as echarts from 'echarts';
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { NA, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'sv-agreement-donut',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No EMR/DHIS2 agreement data for the selected filters.'); return; }
    const t = ctx.theme;
    const overall = numOrNull(r.overall_agreement_pct);
    const segs = [
      { name: 'Agree 80% or more', value: numOrNull(r.agree_pct), color: t.status.good },
      { name: 'Moderate 60 to 79%', value: numOrNull(r.moderate_pct), color: t.status.watch },
      { name: 'Low under 60%', value: numOrNull(r.low_pct), color: t.status.alert },
    ];
    // Month-on-month caption only when the gateway sends a delta (it does not
    // while the EMR fixture is flat month to month).
    const delta = numOrNull(r.delta_pts);
    const mon = (m: unknown) => {
      const s = String(m ?? '');
      if (!/^\d{4}-\d{2}$/.test(s)) return '';
      return new Date(`${s}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    };
    const caption = delta === null ? ''
      : `${delta >= 0 ? '+' : ''}${delta} points, ${mon(r.latest_month)} vs previous month`;
    ctx.el.style.cssText = 'display:flex;flex-direction:column;justify-content:center;height:100%';
    ctx.el.innerHTML = `
      <div class="sv-ag-ring" style="height:252px"></div>
      <div class="sv-ag-legend" style="display:flex;flex-wrap:wrap;justify-content:center;gap:.4rem 1.2rem;margin-top:.4rem"></div>
      ${caption ? `<div style="text-align:center;margin-top:.5rem;font-size:.74rem;font-weight:600;color:${delta! >= 0 ? t.status.good : t.status.alert}">${caption}</div>` : ''}`;
    const legend = ctx.el.querySelector('.sv-ag-legend') as HTMLElement;
    legend.innerHTML = segs.map(s => `<span style="display:inline-flex;align-items:center;gap:.4rem;font-size:.78rem;color:${t.ink[1]}">
      <span style="width:9px;height:9px;border-radius:2px;background:${s.color}"></span>${s.name}</span>`).join('');
    const chart = echarts.init(ctx.el.querySelector('.sv-ag-ring') as HTMLElement);
    chart.setOption({
      textStyle: { fontFamily: t.fontSans },
      title: { text: overall === null ? NA : `${overall}%`, subtext: 'Overall agreement', left: 'center', top: '39%', textStyle: { fontSize: 28, fontWeight: 800, color: t.ink[0] }, subtextStyle: { fontSize: 10, color: t.ink[3] } },
      tooltip: { trigger: 'item', formatter: '{b}<br/><b>{c}%</b>' },
      series: [{ type: 'pie', radius: ['46%', '68%'], center: ['50%', '46%'], avoidLabelOverlap: true,
        label: { show: true, position: 'outside', formatter: '{c}%', fontSize: 11, color: t.ink[1] },
        labelLine: { show: true, length: 8, length2: 8, lineStyle: { color: t.line } },
        data: segs.map(s => ({ value: s.value, name: s.name, ...(s.value ? {} : { label: { show: false }, labelLine: { show: false } }), itemStyle: { color: s.color, borderColor: t.paper, borderWidth: 2 } })) }],
    });
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    // Follow the CARD's size too — a scope reflow (global-filter reactivity)
    // resizes the grid without a window resize; same treatment as the shared
    // bindResize in _shared/charts.ts.
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(chart.getDom()); } catch { /* window resize covers it */ }
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  },
};
export default def;
