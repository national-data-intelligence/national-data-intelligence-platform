/**
 * Data coverage and quality: Registry linkage (Overview, card 2 of 4).
 * Share of MFR facilities that have a DHIS2 facility org unit
 * (bi_quality.mart_registry_linkage). NULL when no MFR facility is in scope,
 * shown as NA. The card is its title, the share, and one thick bar split into
 * the linked part and the rest in two shades of the same hue; the counts sit
 * in the tooltips of the two parts.
 * DATA CONTRACT single row:
 *   value:num(%) . suffix:str . note:str("<linked> of <all> MFR facilities")
 * reactsTo: geography.
 */
import type { WidgetDef } from '../../runtime/types';
import { escHtml } from '../_shared/details';
import { fmtCount, naHtml, numOrNull } from '../_shared/format';
import { animateOnFirstView, barFill, barTrack, shareColor } from '../ov-trust-completeness/marks';

const def: WidgetDef = {
  id: 'ov-trust-mapping',
  reactsTo: ['geography'],
  async render(ctx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No registry linkage for the selected filters.'); return; }
    const t = ctx.theme;
    const v = numOrNull(r.value);
    // "<linked> of <all> MFR facilities" from the gateway note.
    const m = /([\d,]+)\s+of\s+([\d,]+)/.exec(String(r.note ?? ''));
    const linked = m ? Number(m[1].replace(/,/g, '')) : null;
    const all = m ? Number(m[2].replace(/,/g, '')) : null;
    const color = shareColor(t);
    const linkedTip = linked !== null && all !== null
      ? `${fmtCount(linked)} of ${fmtCount(all)} facilities on the Master Facility Registry are linked to a DHIS2 facility.`
      : (r.note ? `${r.note} are linked to a DHIS2 facility.` : '');
    const restTip = linked !== null && all !== null && all > linked
      ? `${fmtCount(all - linked)} of ${fmtCount(all)} registry facilities are still to be linked to a DHIS2 facility.`
      : '';
    const bar = v === null ? '' : barTrack(
      barFill(v, color, linkedTip)
        + (restTip ? `<div data-tip-text="${escHtml(restTip)}" style="flex:1;height:100%"></div>` : ''),
      color, t, 26);
    ctx.el.innerHTML = `
      <div style="display:flex;flex-direction:column;justify-content:center;height:100%;gap:.75rem">
        <div style="font-size:1.95rem;font-weight:800;letter-spacing:-.025em;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1">
          ${v === null ? naHtml() : `<span data-tip-text="${escHtml(linkedTip)}">${v}${escHtml(r.suffix ?? '')}</span>`}
        </div>
        ${bar}
      </div>`;
    return animateOnFirstView(ctx.el, def.id);
  },
};
export default def;
