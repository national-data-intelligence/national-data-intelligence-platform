/**
 * Cold-Chain & Safety (Resource, History and supporting evidence).
 * Two measured national values for the latest month, from DHIS2 EPI reporting
 * (bi_hmis.mart_epi_cold_chain_safety): temperature excursions and AEFI
 * reports (mild + serious). No batch or recipient feed exists, so no batch or
 * recipient cards; AEFI reports are counted in the same month, not linked to
 * the excursions.
 *
 * DATA CONTRACT, single row: month_id:'YYYY-MM' · temperature_excursions:int · aefi_reports:int
 * reactsTo: geography · period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { iconCard } from '../_shared/charts';
import { naHtml, numOrNull } from '../_shared/format';
import { TOOLTIPS } from '../_shared/tooltips/resource';

const monthName = (v: unknown): string => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
};
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const def: WidgetDef = {
  id: 'rm-cold-chain',
  reactsTo: ['geography', 'period'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No cold-chain safety data for the selected filters.'); return; }
    const t = ctx.theme;
    const month = monthName(r.month_id);
    // No line under the values: the month is in each value's hover text.
    const val = (v: unknown) => (numOrNull(v) == null ? naHtml() : Number(v).toLocaleString());
    const tiles = [
      { key: 'temperature-excursions', v: r.temperature_excursions, icon: 'i-thermo', col: t.status.watch, label: 'Temperature excursions, latest month' },
      { key: 'aefi-reports', v: r.aefi_reports, icon: 'i-syringe', col: t.status.alert, label: 'AEFI reports, latest month' },
    ];
    ctx.el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr;grid-auto-rows:1fr;gap:1rem;height:100%">
        ${tiles.map(x => `<div data-tip-text="${esc(`${TOOLTIPS[`rm-cold-chain:${x.key}`] ?? ''}${month ? ` Month: ${month}.` : ''}`)}" style="min-width:0">${iconCard(t, { label: x.label, value: val(x.v), icon: x.icon, color: x.col })}</div>`).join('')}
      </div>`;
    return () => { /* pure DOM */ };
  },
};
export default def;
