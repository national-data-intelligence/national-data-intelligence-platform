/**
 * Data coverage and quality: Registry linkage (Overview, card 2 of 4).
 * Share of MFR facilities that have a DHIS2 facility org unit
 * (bi_quality.mart_registry_linkage). NULL when no MFR facility is in scope,
 * shown as NA. The card is its title and the value; the counts sit in the
 * value's tooltip.
 * DATA CONTRACT single row:
 *   value:num(%) . suffix:str . note:str("<linked> of <all> MFR facilities")
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { escHtml } from '../_shared/details';
import { naHtml, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-mapping',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No registry linkage for the selected filters.'); return; }
    const v = numOrNull(r.value);
    const facts = r.note ? `${r.note} are linked to a DHIS2 facility.` : '';
    return statCard(ctx.el, {
      value: v === null ? naHtml() : `<span data-tip-text="${escHtml(facts)}">${v}${escHtml(r.suffix ?? '')}</span>`,
    }, ctx.theme);
  },
};
export default def;
