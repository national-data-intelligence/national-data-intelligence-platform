/**
 * Commodity status cards (Resource, Current stock position), for the scope of
 * the region filter (national with none), latest stock month. One line above
 * the cards names the scope and month; a card carries a note only where its
 * rule or its limit would otherwise be misread (gateway rm-statboard).
 *
 * DATA CONTRACT, one row per card: kind ('adequacy'|'mos'|'stockout'|'wastage') ·
 *   label · value (text: 'n / m' for unit 'ratio') · unit ('ratio'|'months'|'count') ·
 *   note · data_month ('YYYY-MM').
 * reactsTo: geography · programme · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { iconCard } from '../_shared/charts';
import { moneyM } from '../_shared/reference';
import { naHtml, numOrNull, fmtMonth } from '../_shared/format';
import { regionName } from '../_shared/reference';

// A NULL value renders as NA, never as 0; a ratio ('26 / 34') stays text.
const fmt = (raw: unknown, unit: string) => {
  if (unit === 'ratio') return raw == null || raw === '' ? naHtml() : String(raw);
  const v = numOrNull(raw);
  if (v == null) return naHtml();
  return unit === 'percent' ? `${v}%` : unit === 'etb-m' ? moneyM(v)
    : unit === 'months' ? `${v} mo` : v.toLocaleString();
};

const def: WidgetDef = {
  id: 'rm-statboard',
  reactsTo: ['geography', 'programme', 'commodity'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No resource statboard data for the selected filters.'); return; }
    const t = ctx.theme;
    // Mock contract keys stat tiles kind='stat'; the live fetcher emits one kind
    // PER METRIC (availability/mos/stockout/…). Treat every non-integrity row as
    // a stat tile so both vocabularies render.
    const stats = rows.filter(r => r.kind !== 'integrity');
    const integ = rows.filter(r => r.kind === 'integrity');

    // Icons keyed by the fetcher's kind, so a label rename keeps its icon.
    const ICON: Record<string, string> = {
      adequacy: 'i-check-circle', availability: 'i-check-circle', mos: 'i-calendar', stockout: 'i-x-circle', wastage: 'i-pill',
    };
    const note = (r: any) => r.note
      ? `<div style="font-size:.7rem;line-height:1.3;color:${t.ink[3]}">${String(r.note)}</div>` : '';
    const card = (r: any) =>
      iconCard(t, { label: String(r.label ?? ''), value: fmt(r.value, String(r.unit ?? '')), icon: ICON[String(r.kind)] ?? 'i-chart-bar', color: t.navy['600'], extra: note(r) });
    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(String(ctx.filters.geography)) : '';
    const month = rows[0]?.data_month ? fmtMonth(rows[0].data_month) : '';
    const scopeLine = `${geo ? `${geo}, stock at the hubs serving the region` : 'National'}${month ? `, ${month}` : ''}`;

    ctx.el.style.cssText = 'display:flex;flex-direction:column;height:100%';
    ctx.el.innerHTML = `
      <div style="font-size:.72rem;color:${t.ink[3]};margin-bottom:.5rem">${scopeLine}</div>
      <div style="flex:1;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:1fr;gap:.8rem">${stats.map(card).join('')}</div>
      ${integ.length ? `<div style="margin-top:.8rem;padding-top:.7rem;border-top:1px solid ${t.line}">
        <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:${t.ink[3]};margin-bottom:.5rem">Facility Integrity</div>
        <div style="display:flex;gap:1.4rem">
          ${integ.map(r => `<div>
            <div style="font-size:1.15rem;font-weight:800;color:${t.ink[0]};font-variant-numeric:tabular-nums">${fmt(r.value, String(r.unit ?? 'count'))}</div>
            <div style="font-size:.72rem;color:${t.ink[3]}">${r.label}</div></div>`).join('')}
        </div>
      </div>` : ''}`;
    return () => { /* pure DOM */ };
  },
};
export default def;
