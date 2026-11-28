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
 * reactsTo: geography.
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

const def: WidgetDef = {
  id: 'dz-outbreaks-table',
  reactsTo: ['geography'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No active outbreaks for the selected filters.'); return; }
    const t = ctx.theme;

    const shaped = rows.map(r => ({
      id: r.id ?? '-',
      disease: r.disease ?? '-',
      region: regionName(String(r.region ?? '')),
      woreda: r.woreda ?? '-',
      declared: r.declared ?? '-',
      // Missing stays missing ("-"): a NULL is not a zero.
      days: r.days == null ? null : Number(r.days),
      total: r.total == null ? null : Number(r.total).toLocaleString(),
      new_7d: r.new_7d == null ? null : Number(r.new_7d),
      cfr: r.cfr_pct == null ? null : `${Number(r.cfr_pct).toFixed(1)}%`,
      status: String(r.status ?? '-'),
      rrt: r.rrt ?? '-',
      readiness: String(r.readiness ?? '-'),
    }));
    const columns: TableColumn[] = [
      { id: 'id', label: 'ID' },
      { id: 'disease', label: 'Disease' },
      { id: 'region', label: 'Region' },
      { id: 'woreda', label: 'Woreda' },
      { id: 'declared', label: 'Flagged', cellClass: () => 'white-space:nowrap', title: 'First week the platform rule flagged the episode; not an official declaration.' },
      { id: 'days', label: 'Days' },
      { id: 'total', label: 'Total' },
      { id: 'new_7d', label: 'New 7D', title: 'Cases in the newest reported week, active episodes only.' },
      { id: 'cfr', label: 'CFR' },
      { id: 'status', label: 'Status', format: 'pill', tone: STATUS_TONE,
        title: 'Platform rule: weekly regional cases above the 8-week mean plus 2 SD and a per-disease minimum. Active = flagged in the last 14 days.' },
      { id: 'rrt', label: 'RRT' },
      { id: 'readiness', label: 'Readiness', format: 'pill', tone: READY_TONE },
    ];

    // The label counts ACTIVE episodes only; contained episodes stay in the
    // roster below them (rows arrive active first).
    const active = rows.filter(r => String(r.status ?? '').toLowerCase() === 'active').length;
    ctx.el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:1rem;margin-bottom:.5rem">
        <div style="display:flex;align-items:center;gap:.7rem;flex-shrink:0">
          <button type="button" class="dz-ob-sub" style="border:1px solid ${t.line};background:${t.paper};color:${t.ink[1]};border-radius:8px;padding:.3rem .7rem;font-size:.78rem;font-weight:600;cursor:pointer">Subscribe to alerts</button>
          <span style="font-size:.72rem;color:${t.ink[3]}">${active.toLocaleString()} active of ${rows.length.toLocaleString()} episodes</span>
        </div>
      </div>
      <div class="dz-ob-tbl"></div>`;
    const sub = ctx.el.querySelector<HTMLButtonElement>('.dz-ob-sub');
    if (sub) sub.onclick = () => ctx.host.openSubscribe?.('all', ctx.filters.geography);
    const mount = ctx.el.querySelector<HTMLElement>('.dz-ob-tbl')!;
    return paginatedTable(mount, shaped, columns, ctx.theme, { search: true, sort: true });
  },
};
export default def;
