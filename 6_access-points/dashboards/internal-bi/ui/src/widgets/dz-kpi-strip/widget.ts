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

/** "22 Jun" (UTC). */
const dayMonth = (v: unknown): string => {
  const d = v ? new Date(`${String(v).slice(0, 10)}T00:00:00Z`) : null;
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : NA;
};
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
    const n = weeksIn(first.window_start, first.window_end);
    const win = `${n ?? NA} weeks to ${dayMonth(first.window_end)}`;
    // first and last reporting weeks are both Mondays: the count includes both
    const repGap = weeksIn(first.reporting_first_week, first.reporting_last_week);
    const repN = repGap === null ? null : repGap + 1;
    const repWin = repN === null || repN <= 1 ? `week of ${dayMonth(first.reporting_last_week)}` : `${repN} weeks to ${dayMonth(first.window_end)}`;
    const ICON: Record<number, [string, string]> = {
      1: ['i-outbreak', t.status.alert], 2: ['i-trend-up', t.status.watch], 3: ['i-heart', t.status.alert],
      4: ['i-target', t.navy['600']], 5: ['i-check-circle', t.status.good],
    };
    const cells: KpiCell[] = rows.map((r, i) => {
      const dir = String(r.delta_direction ?? '');
      const unit = String(r.unit ?? 'count');
      const v = numOrNull(r.value);
      const value = unit === 'text' ? String(r.value ?? NA)
        : v === null ? NA : unit === 'percent' ? `${v.toFixed(Number.isInteger(v) ? 0 : 1)}%` : v.toLocaleString();
      const k = i + 1;
      const tile = String(r.tile ?? '');
      let label = tile, sub: string | undefined, foot: string | undefined;
      // Short sub and foot lines: each must fit one line of a narrow tile.
      if (/episodes/i.test(tile)) { /* scope is on the filter chips above */ }
      else if (/complete week/i.test(tile)) {
        sub = `Week of ${fmtDate(r.as_of_week)}`;
      } else if (/fatality/i.test(tile)) {
        label = `Case fatality, ${win}`;
        sub = `${fmtCount(r.current_4w)} deaths`;
        foot = `of ${fmtCount(r.previous_4w)} cases`;
      } else if (/increase/i.test(tile)) {
        label = `Largest increase, ${win}`;
        sub = numOrNull(r.current_4w) !== null ? `${fmtCount(r.current_4w)} vs ${fmtCount(r.previous_4w)} cases` : undefined;
      } else if (/reports/i.test(tile)) {
        label = `IDSR reports, ${repWin}`;
        sub = `${fmtCount(r.current_4w)} of ${fmtCount(r.previous_4w)} expected`;
      }
      return {
        label, value, sub, foot,
        icon: ICON[k]?.[0], iconColor: ICON[k]?.[1],
        status: dir === 'alert' ? 'alert' : dir === 'watch' ? 'watch' : dir === 'good' ? 'good' : 'info',
      };
    });
    return kpiStrip(ctx.el, cells, ctx.theme, 5);
  },
};
export default def;
