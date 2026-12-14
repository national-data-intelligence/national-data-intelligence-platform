/**
 * Data coverage and quality · Registry linkage, MFR to DHIS2 (Overview §3, card 2 of 4).
 * Share of MFR facilities that have a DHIS2 facility org unit
 * (bi_quality.mart_registry_linkage). NULL when no MFR facility is in scope,
 * shown as NA.
 * DATA CONTRACT (mock: ov-trust-mapping.json) single row:
 *   value:int(%) · suffix:str · note:str(target) · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 * Drawn as a row of the Overview's "This week at a glance" band: figure
 * right-aligned, note (and change, when present) under the title.
 */
import type { WidgetDef } from '../../runtime/types';
import { escHtml } from '../_shared/details';
import { naHtml, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-mapping',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No registry linkage for the selected filters.'); return; }
    const t = ctx.theme;
    const v = numOrNull(r.value);
    const delta = r.delta_text ? String(r.delta_text) : '';
    const deltaColor = r.delta_good !== false ? t.status.good : t.status.alert;
    ctx.el.innerHTML = `
      <div class="ovg-fig">${v === null ? naHtml() : `${v}${escHtml(r.suffix ?? '')}`}</div>
      <div class="ovg-sub">${escHtml(r.note ?? '')}${delta ? ` <span style="color:${deltaColor}">${escHtml(delta)}</span>` : ''}</div>`;
  },
};
export default def;
