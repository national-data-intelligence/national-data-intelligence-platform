/**
 * System Trust · Active-but-Silent Facilities (Overview §3, card 3 of 4).
 * answers.md Q3-ov-trust-cards. Count of facilities with no HCMIS stock event within 60 days
 * of the newest HCMIS stock date (they may still report to DHIS2). Fewer is BETTER, so a downward delta is GOOD
 * (semantic trend colouring, not arrow-based — DECISIONS §G2 / answers Q4.7).
 * DATA CONTRACT (mock: ov-trust-silent.json) single row:
 *   value:int · suffix:str · note:str · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';

const def: WidgetDef = {
  id: 'ov-trust-silent',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No active-but-silent facility data for the selected filters.'); return; }
    return statCard(ctx.el, {
      subtitle: 'Facilities with no stock report in 60 days',
      value: r.value == null ? '-' : Number(r.value).toLocaleString(),
      note: r.note ?? '',
      delta: r.delta_text ?? '',
      deltaGood: r.delta_good !== false,
    }, ctx.theme);
  },
};
export default def;
