/**
 * Service top-line KPIs (Service §0).
 * Tile 1 is "Indicators meeting target": met / eligible from the gateway's M6
 * measure (same rows as the indicator scorecard), with the window's months as
 * its subtitle. Tiles 2-4: reporting completeness, facilities reporting,
 * indicators tracked.
 *
 * DATA CONTRACT, one row per tile:
 *   metric · value (number, or 'n / m' text when unit is 'ratio', or null) ·
 *   unit:'percent'|'count'|'ratio' · subtitle · delta_text · target_text · icon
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
        sub: r.subtitle ? String(r.subtitle) : undefined,
        delta: dt || undefined,
        deltaDir: dt.startsWith('-') || dt.startsWith('▼') ? 'down' : 'up',
        foot: r.target_text ? String(r.target_text) : undefined,
        icon: ICON[raw] || (raw ? `i-${raw}` : undefined),
        iconColor: accents[i % accents.length],
      };
    });
    return kpiStripIconHead(ctx.el, cells, t, 4);
  },
};
export default def;
