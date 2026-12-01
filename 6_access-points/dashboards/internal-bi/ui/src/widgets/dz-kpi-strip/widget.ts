/**
 * Current situation: headline tiles (Disease, section 1).
 * Source: bi_idsr.mart_idsr_disease_weekly + mart_idsr_outbreaks +
 * mart_idsr_reporting_completeness (gateway fetcher dz-kpi-strip).
 *
 * Every figure is anchored on the last complete week of the reporting period.
 * The week that runs past the period end is not counted here (it is labelled
 * on the detection chart and in the Overview's concern details).
 * The case-fatality and largest-increase tiles cover a window of complete weeks
 * ending at that week (the page period, default 4 weeks); the reporting tile
 * covers the last complete week, or the period's window when a period is set,
 * and is narrowed by region only (one IDSR report per woreda covers every disease).
 *
 * DATA CONTRACT: one row per tile:
 *   tile . value . unit:'count'|'percent'|'text' . delta_direction . as_of_week .
 *   window_start . window_end . current_4w / previous_4w (tile counts) .
 *   cases_partial_week . partial_week_start . partial_week_days .
 *   reporting_first_week . reporting_last_week
 * reactsTo: geography, programme, period.
 */
import type { WidgetDef } from '../../runtime/types';
import { kpiStrip, type KpiCell } from '../_shared/charts';
import { NA, numOrNull, fmtCount, fmtDate } from '../_shared/format';

/** Whole weeks from the first week's Monday to the window's last Sunday. */
const weeksIn = (start: unknown, end: unknown): number | null => {
  const a = Date.parse(`${String(start).slice(0, 10)}T00:00:00Z`), b = Date.parse(`${String(end).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000 / 7) : null;
};

const def: WidgetDef = {
  id: 'dz-kpi-strip',
  frameless: true,   // KPI tiles ARE the cards, no wrapping card (owner 2026-07-07)
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No surveillance headline data for the selected filters.'); return; }
    const t = ctx.theme;
    const first = rows[0] ?? {};
    const n = weeksIn(first.window_start, first.window_end) ?? 4;
    const ICON: Record<number, [string, string]> = {
      1: ['i-outbreak', t.status.alert], 2: ['i-trend-up', t.status.watch], 3: ['i-heart', t.status.alert],
      4: ['i-target', t.navy['600']], 5: ['i-check-circle', t.status.good],
    };
    // No line under the values: the week, the counts behind a value and what each
    // figure means are in tooltips (hover on the value, and the metric key below).
    const keys: string[] = [];
    const facts: (string | null)[] = [];
    const cells: KpiCell[] = rows.map((r, i) => {
      const dir = String(r.delta_direction ?? '');
      const unit = String(r.unit ?? 'count');
      const v = numOrNull(r.value);
      const value = unit === 'text' ? String(r.value ?? NA)
        : v === null ? NA : unit === 'percent' ? `${v.toFixed(Number.isInteger(v) ? 0 : 1)}%` : v.toLocaleString();
      const k = i + 1;
      const tile = String(r.tile ?? '');
      let label = tile, key = 'active-episodes', fact: string | null = null;
      if (/complete week/i.test(tile)) {
        key = 'cases-week';
        fact = `${value} cases in the week of ${fmtDate(r.as_of_week)}`;
      } else if (/fatality/i.test(tile)) {
        key = 'case-fatality';
        label = `Case fatality, last ${n} weeks`;
        if (numOrNull(r.current_4w) !== null) fact = `${fmtCount(r.current_4w)} deaths among ${fmtCount(r.previous_4w)} cases`;
      } else if (/increase/i.test(tile)) {
        key = 'largest-increase';
        label = `Largest ${n}-week increase`;
        if (numOrNull(r.current_4w) !== null) fact = `${value}: ${fmtCount(r.current_4w)} cases in the last ${n} weeks against ${fmtCount(r.previous_4w)} in the ${n} weeks before`;
      } else if (/report/i.test(tile)) {
        key = 'reporting';
        if (numOrNull(r.current_4w) !== null) fact = `${fmtCount(r.current_4w)} of ${fmtCount(r.previous_4w)} expected reports received`;
      }
      keys.push(key);
      facts.push(fact);
      return {
        label, value,
        icon: ICON[k]?.[0], iconColor: ICON[k]?.[1],
        status: dir === 'alert' ? 'alert' : dir === 'watch' ? 'watch' : dir === 'good' ? 'good' : 'info',
      };
    });
    const cleanup = kpiStrip(ctx.el, cells, ctx.theme, 5);
    ctx.el.querySelectorAll<HTMLElement>('.kpi').forEach((tileEl, i) => {
      if (keys[i]) tileEl.dataset.tooltipKey = `dz-kpi-strip:${keys[i]}`;
      const val = tileEl.querySelector<HTMLElement>('.kpi-val');
      if (val && facts[i]) val.dataset.tipText = facts[i] as string;
    });
    return cleanup;
  },
};
export default def;
