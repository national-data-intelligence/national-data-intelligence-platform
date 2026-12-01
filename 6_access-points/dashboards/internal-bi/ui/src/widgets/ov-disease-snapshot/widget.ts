/**
 * Data coverage and quality · Disease cases, latest week (Overview §3, card 4 of 4).
 * New cases in the latest IDSR week, plus the top three diseases the outbreak
 * detector flags (with the region where each peaks). The detector score orders
 * that list in the gateway and is not shown: it is not a probability.
 * DATA CONTRACT single row:
 *   new_cases:int|null · data_through:date · alert_count:int · top_alerts: [disease:str, region:str][]
 * reactsTo: geography · programme.
 *
 * 2026-07-07: rebuilt on the shared statCard skeleton so its subtitle / metric /
 * caption rows fall on the SAME horizontal lines as the sibling trust cards
 * (owner defect #4 — this card previously had no headline metric at all).
 * Metric = new cases this week (real, from the row it already fetches); the
 * top-3 alert list renders in the statCard body zone.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { fmtCount } from '../_shared/format';

// '2026-06-29' -> '29 Jun 2026'; UTC so the date never shifts a day.
const weekLabel = (v: unknown): string => {
  const d = v ? new Date(String(v)) : null;
  return d && !isNaN(d.getTime())
    ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    : '';
};

const def: WidgetDef = {
  id: 'ov-disease-snapshot',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No disease snapshot for the selected filters.'); return; }
    const t = ctx.theme;
    // top_alerts arrives as [disease, region][] or, from older payloads, a
    // comma-joined label string with no region; normalise both.
    const raw = r.top_alerts;
    const alerts: any[] = Array.isArray(raw)
      ? raw
      : (typeof raw === 'string' && raw.trim() && raw.trim() !== '—'
          ? raw.split(',').map((s: string) => [s.trim(), '']) : []);
    const clamp = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const list = alerts.slice(0, 3).map(a => {
      const disease = a[0] ?? '-', region = a[1] ?? '';
      return `<div style="display:flex;align-items:center;gap:.5rem;height:26px;border-bottom:1px solid ${t.line}">
        <span style="font-weight:600;color:${t.ink[0]};font-size:.8rem;${clamp}">${disease}</span>
        <span style="color:${t.ink[3]};font-size:.74rem;flex:1;${clamp}">${region}</span>
      </div>`;
    }).join('');
    const alertCount = Number(r.alert_count ?? 0);
    const week = weekLabel(r.data_through);
    ctx.el.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;gap:.55rem">
        <div style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:${t.ink[3]};white-space:nowrap">${week ? `Week of ${week}` : 'Latest week'}</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin-top:-.3rem">
          <div style="font-size:1.95rem;font-weight:800;letter-spacing:-.025em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1.1">${fmtCount(r.new_cases)}</div>
          ${alertCount ? `<span style="flex-shrink:0;padding:.2rem .6rem;border-radius:999px;background:var(--alert-50);color:${t.status.alert};font-size:.72rem;font-weight:700">${alertCount} alert${alertCount === 1 ? '' : 's'}</span>` : ''}
        </div>
        ${list ? `<div style="margin-top:auto">${list}</div>` : ''}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
