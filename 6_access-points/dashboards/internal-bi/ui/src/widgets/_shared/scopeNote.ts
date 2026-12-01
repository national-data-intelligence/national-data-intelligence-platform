/** Scope note for widgets that keep their card when a page filter is active
 *  that their data cannot apply (WidgetDef.unsupportedFilters 'note'). The
 *  widget still shows its wider figure and says plainly which filter does not
 *  narrow it, instead of the card disappearing. */
import type { WidgetCtx } from '../../runtime/types';
import { unappliedActiveDims } from '../../runtime/reactivity';
import { escHtml } from './details';

const DIM_LABEL: Record<string, string> = {
  geography: 'Region', programme: 'Programme', period: 'Period', commodity: 'Commodity',
};

/** The active page filters this widget's data does not apply, as labels. */
export function unappliedFilterLabels(ctx: WidgetCtx): string[] {
  return unappliedActiveDims(ctx.widget, ctx.filters).map(d => DIM_LABEL[d] || d);
}

/** One muted line, for example "Not narrowed by Programme: shows all diseases."
 *  Empty string when every active filter applies. `shows` says what is shown
 *  instead. */
export function scopeNoteHtml(ctx: WidgetCtx, shows: string): string {
  const dims = unappliedFilterLabels(ctx);
  if (!dims.length) return '';
  return `<p class="scope-note" style="margin:0 0 .45rem;font-size:.74rem;line-height:1.35;color:var(--ink-3)">`
    + `Not narrowed by ${escHtml(dims.join(' or '))}: ${escHtml(shows)}</p>`;
}
