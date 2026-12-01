/**
 * Detected outbreak episodes (Disease, section 1). One row per episode from
 * bi_idsr.mart_idsr_outbreaks, anchored on the last complete week.
 * Default order (gateway): active episodes first, in the shared concern
 * priority (the Overview's Priority concerns), then the episode's own last
 * flagged week; contained episodes newest first. "Sort: priority" names that
 * order; any column, including ID, can still sort the table.
 *
 * DATA CONTRACT, one row per episode:
 *   id . disease . region . programme . declared:date . last_flagged:date .
 *   days (first to last flagged week, elapsed) . weeks_flagged . total .
 *   last_week_cases (the episode's own last flagged week) . partial_week_cases .
 *   cfr_pct . status . priority (active only) . strain_commodity / strain_mos /
 *   strain_status (active only) . episodes / active_episodes / weeks_covered /
 *   anchor_week (header).
 * reactsTo: geography, programme, period (period keeps episodes flagged in the window).
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull, fmtNum, fmtDate } from '../_shared/format';
import { detailsHtml, bindDetails } from '../_shared/details';

// Value → pill token. Both cases covered (mock ships Alert/Watch + Ready/Partial/Limited;
// the live mart ships lowercase active/contained/closed) so tone is case-robust like the pre-X5 lookup.
const STATUS_TONE: Record<string, string> = {
  Alert: 'alert', Watch: 'watch',
  active: 'alert', Active: 'alert',
  contained: 'good', Contained: 'good',
  closed: 'neutral', Closed: 'neutral',
};
const READY_TONE: Record<string, string> = {
  Ready: 'good', ready: 'good', Partial: 'watch', partial: 'watch', Limited: 'alert', limited: 'alert',
};
// mart_supply_outbreak_response.supply_status → the words shown in Supply strain.
const STRAIN_WORD: Record<string, string> = {
  ok: 'ok', tight: 'tight', critical: 'critical', stockout: 'out of stock', no_stock_data: 'no stock data',
};
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const def: WidgetDef = {
  id: 'dz-outbreaks-table',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No active outbreaks for the selected filters.'); return; }
    const t = ctx.theme;

    // Supply strain (active episodes only): the episode's response commodity with
    // the fewest months of stock in its region; a click opens Resource on that region.
    const strain = (r: Record<string, any>): string | null => {
      if (r.strain_status === 'no_countermeasure') return 'No mapped stock';
      if (!r.strain_commodity) return null;
      const mos = numOrNull(r.strain_mos);
      const word = STRAIN_WORD[String(r.strain_status)] ?? String(r.strain_status ?? '');
      // Same wording as the Overview's evidence: "out of stock" or "N months of stock".
      const text = mos === null ? `${esc(r.strain_commodity)}, ${esc(word)}`
        : mos <= 0 ? `${esc(r.strain_commodity)} out of stock`
        : `${esc(r.strain_commodity)} ${fmtNum(mos, 1)} months of stock`;
      return `<a href="#" class="dz-ob-strain" data-region="${esc(r.region)}" title="Open Resource for this region (${esc(r.strain_commodity)})" style="color:${t.navy['700']};font-weight:600;text-decoration:none">${text}</a>`;
    };
    const shaped = rows.map(r => ({
      id: r.id ?? null,
      disease: r.disease ?? null,
      region: r.region == null ? null : regionName(String(r.region)),
      woreda: r.woreda ?? null,
      declared: r.declared ?? null,
      days: numOrNull(r.days),
      total: numOrNull(r.total),
      last_week: numOrNull(r.last_week_cases),
      cfr: numOrNull(r.cfr_pct) === null ? null : `${fmtNum(r.cfr_pct, 1)}%`,
      status: r.status ?? null,
      rrt: r.rrt ?? null,
      readiness: r.readiness ?? null,
      strain: strain(r),
    }));
    const columns: TableColumn[] = [
      { id: 'id', label: 'ID' },
      { id: 'disease', label: 'Disease' },
      { id: 'region', label: 'Region' },
      { id: 'woreda', label: 'Woreda' },
      { id: 'declared', label: 'First flagged', cellClass: () => 'white-space:nowrap' },
      { id: 'days', label: 'Duration, days' },
      { id: 'total', label: 'Cases' },
      { id: 'last_week', label: 'Cases, last flagged week' },
      { id: 'cfr', label: 'CFR' },
      { id: 'status', label: 'Status', format: 'pill', tone: STATUS_TONE },
      { id: 'rrt', label: 'RRT' },
      { id: 'readiness', label: 'Readiness', format: 'pill', tone: READY_TONE },
      { id: 'strain', label: 'Supply strain' },
    ];

    // Header counts come from the fetcher (counted before its row limit).
    const first = rows[0] ?? {};
    const episodes = numOrNull(first.episodes) ?? rows.length;
    const active = numOrNull(first.active_episodes)
      ?? rows.filter(r => String(r.status ?? '').toLowerCase() === 'active').length;
    const weeks = numOrNull(first.weeks_covered);

    ctx.el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:1rem;margin-bottom:.5rem;flex-wrap:wrap">
        <div class="dz-ob-how">${detailsHtml({ label: 'How episodes are defined', html: `
          <p><strong>Active</strong>: flagged within 2 weeks of the week of ${fmtDate(first.anchor_week)}, the last complete week. Otherwise contained.</p>
          <p><strong>Flagged week</strong>: cases above the mean plus 2 SD of the 8 weeks ending 3 weeks earlier (the 2 weeks just before are left out of the baseline so a rise does not hide itself).</p>
          <p><strong>Duration</strong>: from the Monday of the first flagged week to the Sunday of the last. <strong>Cases, last flagged week</strong>: the episode's own last flagged week.</p>
          <p><strong>Order</strong>: active episodes first, in the region and disease concern priority shown on the Overview, then by cases in the last flagged week; contained episodes newest first.</p>
          <p><strong>Supply strain</strong>: for active episodes, the response commodity with the fewest months of stock in the region now.</p>` })}</div>
        <div style="display:flex;align-items:center;gap:.7rem;flex-shrink:0">
          <button type="button" class="dz-ob-sub" style="border:1px solid ${t.line};background:${t.paper};color:${t.ink[1]};border-radius:8px;padding:.3rem .7rem;font-size:.78rem;font-weight:600;cursor:pointer">Subscribe to alerts</button>
          <span style="font-size:.72rem;color:${t.ink[3]}">${active.toLocaleString()} active of ${episodes.toLocaleString()} episodes${weeks === null ? '' : `, ${weeks} weeks to ${fmtDate(first.anchor_week_end ?? first.anchor_week)}`}</span>
        </div>
      </div>
      <div class="dz-ob-tbl"></div>`;
    const sub = ctx.el.querySelector<HTMLButtonElement>('.dz-ob-sub');
    if (sub) sub.onclick = () => ctx.host.openSubscribe?.('all', ctx.filters.geography);
    const mount = ctx.el.querySelector<HTMLElement>('.dz-ob-tbl')!;
    // One delegated listener: the table redraws its rows on search, sort and paging.
    mount.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest<HTMLElement>('.dz-ob-strain');
      if (!a) return;
      e.preventDefault();
      // Region only: a commodity or programme filter hides Resource widgets that
      // cannot narrow by it (map, hotspots, forecast), which are part of what this
      // link is for. The commodity is named in the link's tooltip.
      ctx.host.openPage('resource', { geography: a.dataset.region || 'all' });
    });
    // Columns the feed never fills (woreda, rapid response team, readiness today) are
    // left out rather than shown as a column of dashes; they return when data arrives.
    const filled = columns.filter(c => shaped.some((r: Record<string, unknown>) => r[c.id] != null && r[c.id] !== ''));
    const unbindHow = bindDetails(ctx.el.querySelector<HTMLElement>('.dz-ob-how')!);
    const unbindTable = paginatedTable(mount, shaped, filled, ctx.theme, { search: true, sort: true, defaultSortLabel: 'Sort: priority' });
    return () => { unbindHow(); unbindTable(); };
  },
};
export default def;
