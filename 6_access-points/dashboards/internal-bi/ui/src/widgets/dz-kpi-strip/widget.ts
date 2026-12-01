/**
 * Current situation: headline tiles (Disease §1).
 * Source: bi_idsr.mart_idsr_disease_weekly + mart_idsr_outbreaks (gateway fetcher dz-kpi-strip).
 *
 * DATA CONTRACT: one row per tile:
 *   tile:str · value:str (count | percent | text) · unit:'count'|'percent'|'text' ·
 *   delta_direction:'good'|'watch'|'alert'|null · icon:str · as_of_week:date (latest IDSR week) ·
 *   current_4w / previous_4w:int (Largest 4-week increase only)
 * reactsTo: geography · programme · period (period moves the completeness tile only).
 */
import type { WidgetDef } from '../../runtime/types';
import { kpiStrip, type KpiCell } from '../_shared/charts';
import { NA, numOrNull, fmtCount } from '../_shared/format';

/** "2026-06-29" → "29 Jun 2026". */
const fmtDay = (v: unknown): string => {
  const d = new Date(`${String(v ?? '').slice(0, 10)}T00:00:00`);
  return isNaN(d.getTime()) ? NA : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

const def: WidgetDef = {
  id: 'dz-kpi-strip',
  frameless: true,   // KPI tiles ARE the cards — no wrapping card (owner 2026-07-07)
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No surveillance headline data for the selected filters.'); return; }
    const fmt = (v: unknown, unit: string) => {
      const n = numOrNull(v);
      if (n === null) return NA;
      return unit === 'percent' ? `${n.toFixed(Number.isInteger(n) ? 0 : 1)}%` : n.toLocaleString();
    };
    const t = ctx.theme;
    const ICON: [RegExp, string, string][] = [
      [/outbreak/i, 'i-outbreak', t.status.alert],
      [/latest week/i, 'i-trend-up', t.status.watch],
      [/fatality/i, 'i-heart', t.status.alert],
      [/increase/i, 'i-target', t.navy['600']],
      [/reported|completeness/i, 'i-check-circle', t.status.good],
    ];
    const cells: KpiCell[] = rows.map(r => {
      const dir = String(r.delta_direction ?? '');
      const tile = String(r.tile ?? '');
      const hit = ICON.find(([re]) => re.test(tile));
      // Subtitles only where the number cannot be read without them.
      const sub = /latest week/i.test(tile) ? `Week of ${fmtDay(r.as_of_week)}`
        : /increase/i.test(tile) && numOrNull(r.current_4w) !== null
          ? `${fmtCount(r.current_4w)} vs ${fmtCount(r.previous_4w)} cases`
          : undefined;
      return {
        label: tile,
        icon: hit?.[1],
        iconColor: hit?.[2],
        value: String(r.unit) === 'text' ? String(r.value ?? NA) : fmt(r.value, String(r.unit ?? 'count')),
        sub,
        status: dir === 'alert' ? 'alert' : dir === 'watch' ? 'watch' : dir === 'good' ? 'good' : 'info',
      };
    });
    return kpiStrip(ctx.el, cells, ctx.theme, 5);
  },
};
export default def;
