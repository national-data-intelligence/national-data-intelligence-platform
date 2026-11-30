/**
 * Indicator results against target (Service §1).
 * One row per indicator in scope, from the gateway's shared indicator-results query (the
 * headline "Indicators meeting target" counts the same rows). Value is the indicator's own
 * reported value; Target and its direction come from the indicator reference seed; Status is
 * Met / Not met / Not assessed (no target). Reporting completeness is facilities reporting /
 * expected. Timeliness is not measurable from the source (no per-report arrival time), so it
 * arrives as null and renders NA.
 *
 * DATA CONTRACT: indicator · programme · value:num|null · unit:'percent'|'per_facility_month' ·
 *   target_pct:num|null · direction:'higher_better'|'lower_better'|null ·
 *   status:'Met'|'Not met'|'Not assessed' · completeness_pct:num|null · timeliness_pct:null.
 * reactsTo: geography · programme · period. Rows arrive sorted (Not met first) and unpaged.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { fmtNum, numOrNull } from '../_shared/format';

const STATUS_TONE: Record<string, string> = { 'Met': 'good', 'Not met': 'alert', 'Not assessed': 'neutral' };

const fmtValue = (v: unknown, unit: string): string | null => {
  if (numOrNull(v) === null) return null;
  return unit === 'percent' ? `${fmtNum(v)}%` : `${fmtNum(v)} per facility-month`;
};

const fmtTarget = (v: unknown, direction: string): string | null => {
  if (numOrNull(v) === null) return null;
  return `${direction === 'lower_better' ? '≤' : '≥'} ${fmtNum(v, 0)}%`;
};

const def: WidgetDef = {
  id: 'sv-flagship-table',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No indicators for the selected filters.'); return; }

    const shaped = rows.map(r => ({
      indicator: r.indicator ?? null,
      programme: r.programme ?? null,
      value: fmtValue(r.value, String(r.unit ?? '')),
      target: fmtTarget(r.target_pct, String(r.direction ?? '')),
      status: r.status ?? null,
      completeness: numOrNull(r.completeness_pct),
      timeliness: numOrNull(r.timeliness_pct),
    }));
    const columns: TableColumn[] = [
      { id: 'indicator', label: 'Indicator' },
      { id: 'programme', label: 'Programme' },
      { id: 'value', label: 'Value' },
      { id: 'target', label: 'Target' },
      { id: 'status', label: 'Status', format: 'pill', tone: STATUS_TONE },
      { id: 'completeness', label: 'Reporting completeness', format: 'pct' },
      { id: 'timeliness', label: 'Timeliness (NA)', format: 'pct' },
    ];

    ctx.el.innerHTML = `
      <div class="sv-fl-tbl"></div>`;
    const mount = ctx.el.querySelector<HTMLElement>('.sv-fl-tbl')!;
    return paginatedTable(mount, shaped, columns, ctx.theme, { search: true, sort: true });
  },
};
export default def;
