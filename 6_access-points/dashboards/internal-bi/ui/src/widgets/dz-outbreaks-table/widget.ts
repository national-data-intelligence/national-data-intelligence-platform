/**
 * Active Outbreaks — live episode roster with response readiness (Disease §3).
 * answers.md Q3-dz-outbreaks-table · insight-notes: KEEP AND EXTEND — add a readiness column per
 * episode (are RDT/ACT/vaccine in stock in the affected woredas) so the roster carries its own
 * response context. Guardrail: episode start/close logic visible; readiness bands stated.
 * Source: bi_idsr.mart_idsr_outbreaks + Supply (readiness) + MFR.
 *
 * DATA CONTRACT (mock: dz-outbreaks-table.json) — one row per outbreak episode:
 *   id:str · disease:str · region:str · woreda:str · declared:date · days:int · total:int ·
 *   new_7d:int · cfr_pct:num · status:'Alert'|'Watch' · rrt:str · readiness:'Ready'|'Partial'|'Limited'
 *   (live mart also ships lowercase active/contained/closed — all vocabularies mapped).
 *   new_7d = region × disease cases in the latest IDSR week; strain_commodity / strain_mos /
 *   strain_status = the lowest-stock response commodity (mart_supply_outbreak_response);
 *   episodes / active_episodes / weeks_covered = header counts, the same on every row.
 * reactsTo: geography · programme.
 *
 * 2026-07-12 (X5): migrated onto the shared paginatedTable (sticky header, fixed-height
 * scroll, search + click-to-sort). The right-aligned "Subscribe to alerts" control + episode
 * count live OUTSIDE the table mount so they survive the table's internal redraws. Status +
 * Readiness pills are coloured via TableColumn.tone — restoring the domain-label colours
 * (active/Alert→alert, contained→good, closed→neutral, Ready→good, Partial→watch, Limited→alert),
 * both mock (capitalised) and live-mart (lowercase) vocabularies mapped.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { numOrNull, fmtNum } from '../_shared/format';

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
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No active outbreaks for the selected filters.'); return; }
    const t = ctx.theme;

    // Supply strain: the episode's response commodity with the fewest months of
    // stock in its region; a click opens Resource Management on that region and commodity.
    const strain = (r: Record<string, any>): string | null => {
      if (r.strain_status === 'no_countermeasure') return 'No mapped stock';
      if (!r.strain_commodity) return null;
      const mos = numOrNull(r.strain_mos);
      const word = STRAIN_WORD[String(r.strain_status)] ?? String(r.strain_status ?? '');
      const text = `${esc(r.strain_commodity)} ${mos === null ? '' : `${fmtNum(mos, 2)} mo, `}${esc(word)}`;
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
      new_7d: numOrNull(r.new_7d),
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
      { id: 'days', label: 'Days' },
      { id: 'total', label: 'Total' },
      { id: 'new_7d', label: 'Cases, latest week' },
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
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:1rem;margin-bottom:.5rem">
        <div style="display:flex;align-items:center;gap:.7rem;flex-shrink:0">
          <button type="button" class="dz-ob-sub" style="border:1px solid ${t.line};background:${t.paper};color:${t.ink[1]};border-radius:8px;padding:.3rem .7rem;font-size:.78rem;font-weight:600;cursor:pointer">Subscribe to alerts</button>
          <span style="font-size:.72rem;color:${t.ink[3]}">${active.toLocaleString()} active of ${episodes.toLocaleString()} episodes${weeks === null ? '' : `, last ${weeks} weeks`}</span>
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
      // Region only: a commodity filter hides the Resource widgets that cannot
      // narrow by commodity (the outbreak table, impact, headline), which are the
      // ones this link is for. The commodity is named in the link's tooltip.
      ctx.host.openPage('resource', { geography: a.dataset.region || 'all' });
    });
    // Columns the feed never fills (woreda, rapid response team, readiness today) are
    // left out rather than shown as a column of dashes; they return when data arrives.
    const filled = columns.filter(c => shaped.some((r: Record<string, unknown>) => r[c.id] != null && r[c.id] !== ''));
    return paginatedTable(mount, shaped, filled, ctx.theme, { search: true, sort: true });
  },
};
export default def;
