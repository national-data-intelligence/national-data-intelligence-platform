/**
 * Data coverage and quality: Supply data linkage (Overview, card 3 of 4).
 * Share of DHIS2 facilities (the facility list in mart_facility_capacity) to
 * which an HCMIS institution record resolves in the business vault. Record
 * linkage, not supply activity: HCMIS holds month-end stock per environment,
 * so a facility's own supply activity is not measured. The card is its title
 * and a thick ring filled to the linked share with the share in the middle;
 * the counts sit in the ring's tooltip.
 * The gateway returns the facilities WITHOUT a linked record (value) and the
 * DHIS2 facility total (facilities); the linked count is their difference.
 * DATA CONTRACT single row: value:str(count) . facilities:int
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { fmtCount, numOrNull } from '../_shared/format';
import { animateOnFirstView, shareColor, ringHtml } from '../ov-trust-completeness/marks';

/** One decimal, no trailing ".0", and never 100 unless every facility is linked. */
function pctText(linked: number, total: number): string {
  const p = (100 * linked) / total;
  const shown = linked < total ? Math.min(99.9, Math.round(p * 10) / 10) : 100;
  return `${shown}%`;
}

const def: WidgetDef = {
  id: 'ov-trust-silent',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    const total = numOrNull(r?.facilities);
    const without = numOrNull(r?.value);
    if (!r || total === null || total <= 0 || without === null) {
      ctx.empty('No facility linkage data for the selected filters.');
      return;
    }
    const t = ctx.theme;
    const linked = Math.max(0, total - without);
    const tip = `${fmtCount(linked)} of ${fmtCount(total)} DHIS2 facilities are linked to a record in HCMIS, the commodity management system.`;
    const center = `<span style="font-size:1.15rem;font-weight:800;letter-spacing:-.02em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1">${pctText(linked, total)}</span>`;
    ctx.el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;height:100%">
        ${ringHtml({ pct: (100 * linked) / total, color: shareColor(t), t, center, tip })}
      </div>`;
    return animateOnFirstView(ctx.el, def.id);
  },
};
export default def;
