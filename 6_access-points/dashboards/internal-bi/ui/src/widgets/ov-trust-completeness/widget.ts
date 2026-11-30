/**
 * Data coverage and quality · IDSR weekly reporting (Overview §3, card 1 of 4).
 * Woredas with an IDSR report in the latest week, of the woredas that have ever
 * reported. There is no expected-woreda list yet, so a woreda that never
 * reports is not counted against the figure.
 * DATA CONTRACT (mock: ov-trust-completeness.json) single row:
 *   value:int(%) · suffix:str · note:str(target) · delta_text:str · delta_good:bool · spark:int[]
 * reactsTo: geography · programme · period.
 */
import type { WidgetDef } from '../../runtime/types';
import { statCard } from '../_shared/charts';
import { naHtml, numOrNull } from '../_shared/format';

const def: WidgetDef = {
  id: 'ov-trust-completeness',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No IDSR reporting for the selected filters.'); return; }
    const v = numOrNull(r.value);
    return statCard(ctx.el, {
      subtitle: 'Woredas reporting in the latest week, of those that have ever reported',
      value: v === null ? naHtml() : `${v}${r.suffix ?? ''}`,
      note: r.note ?? '',
      delta: r.delta_text ?? '',
      deltaGood: r.delta_good !== false,
    }, ctx.theme);
  },
};
export default def;
