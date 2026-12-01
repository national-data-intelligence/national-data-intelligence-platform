/** Current situation: the Overview's opening band. Four national measures, each
 *  computed by the same SQL builder as the page that owns it (fetchers.py M1 to
 *  M4 and M6), each with its own period, and each card opening that page. The
 *  disease card uses the last complete week, as the Disease page does. The band
 *  is national: under a region filter it stays and says so (scope note). */
import type { WidgetDef } from '../../runtime/types';
import { kpiStrip, type KpiCell } from '../_shared/charts';
import { fmtCount, fmtDate, fmtMonth, numOrNull, NA } from '../_shared/format';
import { scopeNoteHtml } from '../_shared/scopeNote';

const def: WidgetDef = {
  id: 'ov-brief',
  frameless: true,
  reactsTo: ['geography'],
  unsupportedFilters: 'note',
  async render(ctx) {
    const rows = await ctx.fetchData();
    const r = rows?.[0];
    if (!r) { ctx.empty('No current situation available.'); return; }
    const t = ctx.theme;
    const met = numOrNull(r.met), eligible = numOrNull(r.eligible);
    // Label carries the unit, sub the detail, foot the period: each fits one line.
    const cells: KpiCell[] = [
      { label: 'Active outbreak episodes', value: fmtCount(r.active_episodes), icon: 'i-outbreak', iconColor: t.navy['600'],
        sub: `${fmtCount(r.cases_latest_week)} cases, all diseases, that week`, foot: `Last complete week, ${fmtDate(r.as_of_week)}` },
      { label: 'Hub-commodity pairs out of stock', value: fmtCount(r.pairs_out), icon: 'i-package', iconColor: t.navy['600'],
        sub: `${fmtCount(r.commodities_out)} commodities`, foot: `Stock as of ${fmtDate(r.stock_as_of)}` },
      { label: 'Hub-commodity pairs out within 30 days', value: fmtCount(r.pairs_30d), icon: 'i-clock', iconColor: t.navy['600'],
        sub: `${fmtCount(r.commodities_30d)} commodities`, foot: `Projection from ${fmtDate(r.stock_as_of)}` },
      { label: 'Indicators meeting target', value: met === null || eligible === null || eligible === 0 ? NA : `${met} / ${eligible}`,
        icon: 'i-target', iconColor: t.navy['600'],
        sub: 'Of indicators with a target', foot: `${fmtMonth(r.first_month)} to ${fmtMonth(r.last_month)}` },
    ];
    const note = scopeNoteHtml(ctx, 'national figures.');
    ctx.el.innerHTML = `${note}<div class="ov-brief-strip"></div>`;
    const dispose = kpiStrip(ctx.el.querySelector<HTMLElement>('.ov-brief-strip')!, cells, t, 4);
    // Each card opens the page that owns its measure.
    const targets = ['disease', 'resource', 'resource', 'service'];
    ctx.el.querySelectorAll<HTMLElement>('.kpi').forEach((el, i) => {
      el.style.cursor = 'pointer';
      el.title = 'Open the page this measure comes from';
      el.onclick = () => ctx.host.openPage(targets[i]);
    });
    return dispose;
  },
};
export default def;
