/** Shared "details" disclosure for widgets.
 *
 *  Keeps the default view short: a small text button (for example "How
 *  priorities are assigned") opens a panel with the methodology, thresholds or
 *  formulas behind a figure. Closed by default.
 *
 *  Accessibility: the control is a real <button type="button">, so Enter and
 *  Space work from the keyboard and a tap works on touch; it carries
 *  aria-expanded and aria-controls, and the panel uses the hidden attribute
 *  while closed. Styles live in styles/runtime.css (.dt-*), on the shell
 *  design tokens.
 *
 *  Two variants:
 *    detailsHtml(...)  a block control under a card's intro line
 *    detailsCellHtml(...) a compact "Details" control for one table row; the
 *                         text expands in place inside the same cell
 *  Widgets render the markup with their own template, then call
 *  bindDetails(root) once; one delegated listener serves every control inside
 *  root, including controls re-rendered later (paged tables).
 */

let seq = 0;
/** Unique id for the aria-controls link (stable within a page session). */
const nextId = (prefix: string): string => `${prefix}-${++seq}`;

/** Escape text for safe use inside HTML (detail text may come from a mart). */
export const escHtml = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export interface DetailsOpts {
  /** Visible button text, for example "How priorities are assigned". */
  label: string;
  /** Panel content as HTML (widget-authored methodology text). Use `text`
   *  instead for a value that comes from data. */
  html?: string;
  /** Panel content as plain text; escaped, line breaks kept. */
  text?: string;
  /** Start open. Default false (closed). */
  open?: boolean;
  /** Extra class on the wrapper, for layout tweaks by the widget. */
  className?: string;
}

const panelBody = (o: { html?: string; text?: string }): string =>
  o.html != null ? o.html : escHtml(o.text ?? '');

/** Block variant: a text button and its panel, closed by default. */
export function detailsHtml(o: DetailsOpts): string {
  const id = nextId('dt');
  const open = !!o.open;
  return `<div class="dt${o.className ? ` ${o.className}` : ''}">`
    + `<button type="button" class="dt-toggle" aria-expanded="${open}" aria-controls="${id}">${escHtml(o.label)}</button>`
    + `<div class="dt-panel${o.text != null && o.html == null ? ' dt-pre' : ''}" id="${id}"${open ? '' : ' hidden'}>${panelBody(o)}</div>`
    + `</div>`;
}

export interface DetailsCellOpts {
  /** Short, decision-relevant text that stays visible in the cell. */
  summary?: string;
  /** Detail text (counts, formulas) shown when the row is expanded. */
  text?: string;
  /** Detail as HTML instead of text (widget-authored only). */
  html?: string;
  /** Button text while closed / open. Defaults "Details" / "Hide details". */
  label?: string;
  openLabel?: string;
}

/** Compact variant for a table cell: summary, then a small "Details" button
 *  that expands the detail text in place inside the same cell. Returns the
 *  summary alone when there is no detail to show. */
export function detailsCellHtml(o: DetailsCellOpts): string {
  const summary = o.summary != null && o.summary !== '' ? `<span class="dt-summary">${o.summary}</span>` : '';
  const hasDetail = (o.html != null && o.html !== '') || (o.text != null && o.text !== '');
  if (!hasDetail) return summary;
  const id = nextId('dtr');
  const closed = o.label || 'Details';
  const opened = o.openLabel || 'Hide details';
  return `${summary}<span class="dt dt-compact">`
    + `<button type="button" class="dt-toggle" aria-expanded="false" aria-controls="${id}" data-label="${escHtml(closed)}" data-open-label="${escHtml(opened)}">${escHtml(closed)}</button>`
    + `<span class="dt-panel${o.html == null ? ' dt-pre' : ''}" id="${id}" hidden>${panelBody(o)}</span>`
    + `</span>`;
}

/** Open or close one control (and its panel). `panel` may be passed when the
 *  control is not attached to the document yet. */
export function setDetailsOpen(btn: HTMLButtonElement, open: boolean, panel?: HTMLElement | null): void {
  const id = btn.getAttribute('aria-controls') || '';
  const p = panel || (id ? btn.ownerDocument.getElementById(id) : null);
  btn.setAttribute('aria-expanded', String(open));
  if (p) p.hidden = !open;
  const a = btn.dataset.label, b = btn.dataset.openLabel;
  if (a && b) btn.textContent = open ? b : a;
}

/** Wire every details control inside `root` with one delegated click listener.
 *  A native button turns Enter and Space into a click, so this covers mouse,
 *  touch and keyboard. Controls added to root later (a table page redraw) are
 *  covered too. Returns a cleanup that removes the listener. */
export function bindDetails(root: HTMLElement): () => void {
  const onClick = (e: Event) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('button.dt-toggle') as HTMLButtonElement | null;
    if (!btn || !root.contains(btn) || btn.dataset.bound === '1') return;
    // Opening details must not also fire a card or row click handler above it.
    e.stopPropagation();
    setDetailsOpen(btn, btn.getAttribute('aria-expanded') !== 'true');
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}

/** DOM variant for widgets that build elements instead of HTML strings.
 *  Returns the wrapper element (already wired, no bindDetails needed) and a
 *  setter. */
export function detailsElement(o: DetailsOpts): { el: HTMLElement; setOpen: (open: boolean) => void } {
  const tpl = document.createElement('div');
  tpl.innerHTML = detailsHtml(o);
  const el = tpl.firstElementChild as HTMLElement;
  const btn = el.querySelector('button.dt-toggle') as HTMLButtonElement;
  const panel = el.querySelector('.dt-panel') as HTMLElement;
  btn.dataset.bound = '1';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setDetailsOpen(btn, btn.getAttribute('aria-expanded') !== 'true', panel);
  });
  return { el, setOpen: (open: boolean) => setDetailsOpen(btn, open, panel) };
}
