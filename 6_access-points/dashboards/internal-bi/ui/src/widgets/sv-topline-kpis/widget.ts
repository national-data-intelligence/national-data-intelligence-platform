/**
 * Service top-line KPIs (Service §0).
 * answers.md Q3-sv-topline-kpis. Verification Ratio (matched EMR events / DHIS2 reported, EMR-active),
 * Stockout-Attributable Service Loss, Effective Coverage (quality-adjusted), True Cohort Retention.
 * Guardrail G2: EMR-derived reads are EMR-active scope, not national — stated in subtitles.
 * Source: EMR + DHIS2 + Supply + MFR.
 *
 * DATA CONTRACT (mock: sv-topline-kpis.json) — one row per tile:
 *   metric · value:num · unit:'percent'|'count' · subtitle · delta_text · target_text · icon
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { kpiStrip, type KpiCell } from '../_shared/charts';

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
    // One icon per metric, all in the house navy (owner 2026-11-28: fewer colours).
    const ICON_BY_METRIC: [RegExp, string][] = [
      [/complet/i, 'i-check-circle'], [/facilit/i, 'i-hospital'], [/indicator/i, 'i-list'],
    ];
    const cells: KpiCell[] = rows.map((r) => {
      const unit = String(r.unit ?? 'count');
      const val = unit === 'percent' ? `${Number(r.value ?? 0)}%` : Number(r.value ?? 0).toLocaleString();
      const dt = String(r.delta_text ?? '');
      // "Avg Coverage" is the mean of facilities reporting ÷ expected — a reporting
      // rate, not service coverage — so it is labelled as one and drawn as a ring.
      const isRate = /avg coverage/i.test(String(r.metric ?? '')) && unit === 'percent';
      if (isRate) return { label: 'Reporting rate', value: val, ring: Number(r.value ?? 0) };
      return {
        label: String(r.metric ?? ''),
        value: val,
        delta: dt || undefined,
        deltaDir: dt.startsWith('-') || dt.startsWith('▼') ? 'down' : 'up',
        foot: r.target_text ? String(r.target_text) : undefined,
        icon: ICON_BY_METRIC.find(([re]) => re.test(String(r.metric ?? '')))?.[1] ?? 'i-chart-bar',
        iconColor: t.navy['600'],
      };
    });
    return kpiStrip(ctx.el, cells, t, 4, { iconLeft: true });
  },
};
export default def;
