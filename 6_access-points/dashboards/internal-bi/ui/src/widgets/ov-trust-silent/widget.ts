/**
 * Data coverage and quality: Facilities without a linked HCMIS record
 * (Overview, card 3 of 4). DHIS2 facilities (the facility list in
 * mart_facility_capacity) to which no HCMIS institution record resolves in the
 * business vault. Record linkage, not supply activity: HCMIS holds month-end
 * stock per environment, so a facility's own supply activity is not measured.
 * Fewer is better.
 * DATA CONTRACT single row: value:str(count) . facilities:int
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { fmtCount } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-silent',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No facility linkage data for the selected filters.'); return; }
    return statCard(ctx.el, {
      subtitle: 'Facilities without a linked HCMIS record (record linkage, not supply activity)',
      value: fmtCount(r.value),
      note: `of ${fmtCount(r.facilities)} DHIS2 facilities`,
    }, ctx.theme);
  },
};
export default def;
