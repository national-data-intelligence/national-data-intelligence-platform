/**
 * Data coverage and quality · Supply-silent facilities, 60 days (Overview §3, card 3 of 4).
 * Facilities with no HCMIS stock transaction within 60 days of the newest HCMIS
 * date, including facilities with no HCMIS record. Supply data only: a different
 * population from IDSR reporting. Fewer is BETTER, so a downward delta is GOOD
 * (semantic trend colouring, not arrow-based — DECISIONS §G2 / answers Q4.7).
 * DATA CONTRACT (mock: ov-trust-silent.json) single row:
 *   value:int · suffix:str · note:str · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { fmtCount } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-silent',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No supply-silent facility data for the selected filters.'); return; }
    return statCard(ctx.el, {
      subtitle: 'No HCMIS transaction in 60 days (supply, not IDSR reporting)',
      value: fmtCount(r.value),
      note: r.note ?? '',
      delta: r.delta_text ?? '',
      deltaGood: r.delta_good !== false,
    }, ctx.theme);
  },
};
export default def;
