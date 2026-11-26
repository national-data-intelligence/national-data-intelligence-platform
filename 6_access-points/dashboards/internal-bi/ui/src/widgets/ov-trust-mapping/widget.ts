/**
 * System Trust · Facility Mapping Coverage (Overview §3, card 2 of 4).
 * answers.md Q3-ov-trust-cards. Share of facilities with a DHIS2 org-unit path (the
 * facility list is built from DHIS2, so this is hierarchy placement, not MFR resolution).
 * DATA CONTRACT (mock: ov-trust-mapping.json) single row:
 *   value:int(%) · suffix:str · note:str(target) · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';

const def: WidgetDef = {
  id: 'ov-trust-mapping',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No facility mapping coverage for the selected filters.'); return; }
    return statCard(ctx.el, {
      subtitle: 'Facilities placed in the DHIS2 hierarchy',
      value: r.value == null ? '-' : `${Number(r.value)}${r.suffix ?? ''}`,
      note: r.note ?? '',
      delta: r.delta_text ?? '',
      deltaGood: r.delta_good !== false,
    }, ctx.theme);
  },
};
export default def;
