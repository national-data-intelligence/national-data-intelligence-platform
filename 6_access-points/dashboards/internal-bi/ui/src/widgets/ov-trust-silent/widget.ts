/**
 * Data coverage and quality: Facilities without supply records (Overview,
 * card 3 of 4). DHIS2 facilities (the facility list in mart_facility_capacity)
 * to which no HCMIS institution record resolves in the business vault. Record
 * linkage, not supply activity: HCMIS holds month-end stock per environment,
 * so a facility's own supply activity is not measured. Fewer is better. The
 * card is its title and the value; the facility total sits in the value's
 * tooltip.
 * DATA CONTRACT single row: value:str(count) . facilities:int
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { escHtml } from '../_shared/details';
import { fmtCount } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-silent',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No facility linkage data for the selected filters.'); return; }
    const facts = `${fmtCount(r.value)} of ${fmtCount(r.facilities)} facilities have no linked HCMIS record.`;
    return statCard(ctx.el, {
      value: `<span data-tip-text="${escHtml(facts)}">${fmtCount(r.value)}</span>`,
    }, ctx.theme);
  },
};
export default def;
