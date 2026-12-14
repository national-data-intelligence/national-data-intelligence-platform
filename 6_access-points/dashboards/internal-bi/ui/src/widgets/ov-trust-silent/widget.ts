/**
 * Data coverage and quality · Supply-silent facilities, 60 days (Overview §3, card 3 of 4).
 * Facilities with no HCMIS stock transaction within 60 days of the newest HCMIS
 * date, including facilities with no HCMIS record. Supply data only: a different
 * population from IDSR reporting. Fewer is BETTER, so a downward delta is GOOD
 * (semantic trend colouring, not arrow-based — DECISIONS §G2 / answers Q4.7).
 * DATA CONTRACT (mock: ov-trust-silent.json) single row:
 *   value:int · suffix:str · note:str · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 * Drawn as a row of the Overview's "This week at a glance" band; zero (the
 * good outcome) carries a small green check.
 */
import type { WidgetDef } from '../../runtime/types';
import { escHtml } from '../_shared/details';
import { fmtCount, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-silent',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No supply-silent facility data for the selected filters.'); return; }
    const t = ctx.theme;
    const n = numOrNull(r.value);
    const delta = r.delta_text ? String(r.delta_text) : '';
    const deltaColor = r.delta_good !== false ? t.status.good : t.status.alert;
    const check = n === 0
      ? `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" style="vertical-align:-2px;margin-right:6px;color:${t.status.good}"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 12.5l2.6 2.5L16 9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
      : '';
    ctx.el.innerHTML = `
      <div class="ovg-fig">${check}${fmtCount(r.value)}</div>
      <div class="ovg-sub">${escHtml(r.note ?? '')}${delta ? ` <span style="color:${deltaColor}">${escHtml(delta)}</span>` : ''}</div>`;
  },
};
export default def;
