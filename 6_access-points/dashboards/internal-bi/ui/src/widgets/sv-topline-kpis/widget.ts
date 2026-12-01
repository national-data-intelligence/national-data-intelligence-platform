/**
 * Service top-line KPIs (Service §0), over the period window, each with the
 * window it covers and, when a period is set, the previous window of equal
 * length (delta_text; delta_dir 'up' / 'down' colours only a measure where up
 * is better, null leaves the comparison neutral).
 * Tile 1: indicators meeting target, met / with a target (the scorecard's rows);
 *   "Not assessed" when no indicator in scope has a target.
 * Tile 2: reporting completeness, reports received of expected, window named.
 * Tile 3: facility reports per month (facility x indicator reports, monthly
 *   average; not a count of distinct facilities).
 * Tile 4: indicators tracked (the scorecard's indicators), with how many have a target.
 *
 * DATA CONTRACT, one row per tile:
 *   metric · value (number, or text when unit is 'ratio') · unit:'percent'|'count'|'ratio' ·
 *   subtitle · delta_text · delta_dir:'up'|'down'|null · target_text · icon
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { kpiStripIconHead, type KpiCell } from '../_shared/charts';
import { NA, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'sv-topline-kpis',
  frameless: true,   // KPI tiles ARE the cards — no wrapping card (owner 2026-07-07)
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No service headline metrics for the selected filters.'); return; }
    const t = ctx.theme;
    // Colored icon chips (matching the Overview Headline cards). Normalise the mock's icon names
    // to valid sprite ids; assign a distinct on-palette accent per tile.
    const ICON: Record<string, string> = { 'shield-check': 'i-shield-check', 'package-x': 'i-package', 'target': 'i-check-circle', 'users': 'i-users', 'activity': 'i-check-circle' };
    const accents = [t.status.info, t.status.alert, t.status.watch, t.status.good];
    // Sub lines as on the live page: the first tile keeps only its window; the
    // others keep their live wording. The fetcher's longer subtitles are not shown.
    const LIVE_SUB: Record<string, string> = {
      'Reporting completeness': 'Facilities reporting', 'Facility reports': 'Monthly average', 'Indicators tracked': 'HMIS indicators',
    };
    const subFor = (r: Record<string, any>): string | undefined => {
      const m = String(r.metric ?? '');
      if (LIVE_SUB[m]) return LIVE_SUB[m];
      const s = r.subtitle ? String(r.subtitle) : '';
      return s ? s.replace(/^(Of \d+ with a target|No targets in scope),\s*/, '') : undefined;
    };
    const cells: KpiCell[] = rows.map((r, i) => {
      const unit = String(r.unit ?? 'count');
      // 'n / m' stays text; a missing value (no indicator with a target in scope) shows NA.
      const n = numOrNull(r.value);
      const val = unit === 'ratio' ? (r.value == null || r.value === '' ? NA : String(r.value))
        : n === null ? NA
        : unit === 'percent' ? `${n}%` : n.toLocaleString();
      const dt = String(r.delta_text ?? '');
      const raw = String(r.icon ?? '');
      return {
        label: String(r.metric ?? ''),
        value: val,
        sub: subFor(r),
        delta: dt || undefined,
        deltaDir: r.delta_dir === 'up' ? 'up' : r.delta_dir === 'down' ? 'down' : undefined,
        foot: r.target_text ? String(r.target_text) : undefined,
        icon: ICON[raw] || (raw ? `i-${raw}` : undefined),
        iconColor: accents[i % accents.length],
      };
    });
    return kpiStripIconHead(ctx.el, cells, t, 4);
  },
};
export default def;
