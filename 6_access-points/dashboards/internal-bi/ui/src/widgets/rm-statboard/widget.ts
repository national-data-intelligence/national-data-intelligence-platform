/**
 * Commodity status cards (Resource, Current stock position). The card keeps
 * the live layout: four stat tiles in a 2 x 2 grid, each a paper tile with its
 * own icon. Scope follows the region filter (national with none), latest stock
 * month (gateway rm-statboard). Stock Availability is shown as a percentage,
 * worked out from the gateway's 'n / m'. The fetcher's note field is not
 * rendered; each tile's meaning is in its hover text.
 *
 * DATA CONTRACT, one row per tile: kind ('adequacy'|'mos'|'stockout'|'wastage') ·
 *   label · value (text: 'n / m' for unit 'ratio') · unit ('ratio'|'months'|'count') ·
 *   note · data_month ('YYYY-MM'). Rows with kind 'integrity' fill the Facility
 *   Integrity strip when a fetcher sends them.
 * reactsTo: geography · programme · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { iconCard } from '../_shared/charts';
import { moneyM } from '../_shared/reference';
import { naHtml, numOrNull } from '../_shared/format';
import { TOOLTIPS } from '../_shared/tooltips/resource';

// A NULL value renders as NA, never as 0; a ratio ('26 / 34') stays text.
const fmt = (raw: unknown, unit: string) => {
  if (unit === 'ratio') return raw == null || raw === '' ? naHtml() : String(raw);
  const v = numOrNull(raw);
  if (v == null) return naHtml();
  return unit === 'percent' ? `${v}%` : unit === 'etb-m' ? moneyM(v)
    : unit === 'months' ? `${v} mo` : v.toLocaleString();
};
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const def: WidgetDef = {
  id: 'rm-statboard',
  reactsTo: ['geography', 'programme', 'commodity'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No resource statboard data for the selected filters.'); return; }
    const t = ctx.theme;
    // Every non-integrity row is a stat tile.
    const stats = rows.filter(r => r.kind !== 'integrity');
    const integ = rows.filter(r => r.kind === 'integrity');
    const national = !ctx.filters.geography || ctx.filters.geography === 'all';

    // Icons keyed by the fetcher's kind, so a label rename keeps its icon.
    const ICON: Record<string, string> = {
      adequacy: 'i-check-circle', availability: 'i-check-circle', mos: 'i-calendar', stockout: 'i-x-circle', wastage: 'i-pill',
    };
    // Tile titles as on the live page; ', national' only when no region is picked.
    const LABEL: Record<string, string> = {
      adequacy: 'Stock Availability', mos: 'Avg Months of Stock',
      stockout: national ? 'Commodities under 1 month, national' : 'Commodities under 1 month',
      wastage: 'Units wasted, latest month',
    };
    // Stock Availability reads as on live, a percentage, worked out from the
    // gateway's 'n / m' (26 / 34 gives 76.5%); the two numbers are in the hover.
    const ratio = (v: unknown) => {
      const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(String(v ?? ''));
      return m && +m[2] > 0 ? { n: +m[1], d: +m[2] } : null;
    };
    const card = (r: any) => {
      let tip = TOOLTIPS[`rm-statboard:${String(r.kind)}`] ?? '';
      let value = fmt(r.value, String(r.unit ?? ''));
      if (r.kind === 'adequacy') {
        const q = ratio(r.value);
        value = q ? `${(Math.round(1000 * q.n / q.d) / 10).toFixed(1)}%` : naHtml();
        if (q) tip = `${tip} ${q.n} of ${q.d} commodities.`;
      }
      const tile = iconCard(t, { label: LABEL[String(r.kind)] ?? String(r.label ?? ''), value, icon: ICON[String(r.kind)] ?? 'i-chart-bar', color: t.navy['600'] });
      return `<div style="min-width:0"${tip ? ` data-tip-text="${esc(tip)}"` : ''}>${tile}</div>`;
    };

    ctx.el.style.cssText = 'display:flex;flex-direction:column;height:100%';
    ctx.el.innerHTML = `
      <div style="flex:1;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:1fr;gap:.8rem">${stats.map(card).join('')}</div>
      ${integ.length ? `<div style="margin-top:.8rem;padding-top:.7rem;border-top:1px solid ${t.line}">
        <div style="font-size:.75rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:${t.ink[3]};margin-bottom:.5rem">Facility Integrity</div>
        <div style="display:flex;gap:1.4rem">
          ${integ.map(r => `<div>
            <div style="font-size:1.15rem;font-weight:800;color:${t.ink[0]};font-variant-numeric:tabular-nums">${fmt(r.value, String(r.unit ?? 'count'))}</div>
            <div style="font-size:.8rem;color:${t.ink[3]}">${r.label}</div></div>`).join('')}
        </div>
      </div>` : ''}`;
    return () => { /* pure DOM */ };
  },
};
export default def;
