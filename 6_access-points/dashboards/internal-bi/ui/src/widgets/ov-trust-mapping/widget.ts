/**
 * Data coverage and quality · Registry linkage, MFR to DHIS2 (Overview §3, card 2 of 4).
 * Share of MFR facilities that have a DHIS2 facility org unit
 * (bi_quality.mart_registry_linkage). NULL when no MFR facility is in scope,
 * shown as NA.
 * DATA CONTRACT (mock: ov-trust-mapping.json) single row:
 *   value:int(%) · suffix:str · note:str(target) · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { naHtml, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-mapping',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No registry linkage for the selected filters.'); return; }
    const v = numOrNull(r.value);
    return statCard(ctx.el, {
      subtitle: 'MFR facilities with a DHIS2 org unit',
      value: v === null ? naHtml() : `${v}${r.suffix ?? ''}`,
      note: r.note ?? '',
      delta: r.delta_text ?? '',
      deltaGood: r.delta_good !== false,
    }, ctx.theme);
  },
};
export default def;
