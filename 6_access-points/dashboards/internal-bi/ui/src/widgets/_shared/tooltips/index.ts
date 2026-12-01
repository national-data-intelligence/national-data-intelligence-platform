/**
 * Card and metric tooltips for the Internal BI pages.
 *
 * Each page keeps its tooltip text in its own file (overview.ts, disease.ts,
 * resource.ts, service.ts), keyed by widget id for the card as a whole, and by
 * "<widget-id>:<metric-key>" for one number inside a card. The writing standard
 * is in internal-bi/TOOLTIPS.md.
 *
 * The page renderer puts a small info button beside a card title when the card
 * has an entry. Widgets attach metric tooltips themselves, either per element
 * with attachTooltip(el, '<widget-id>:<metric-key>') or, for markup built as a
 * string, by marking elements with data-tip="<metric-key>" and calling
 * attachTooltips(root, widgetId) once after rendering. A key with no entry
 * attaches nothing, so the element looks and behaves exactly as before.
 *
 * Inside a page, the renderer also watches every card body and attaches any
 * [data-tip] element on its own, so a widget only has to set the attribute.
 * The KPI strip helpers (kpiStrip, kpiStripIconHead, iconCard) set
 * data-tip="<tipSlug(label)>" on each tile, so a metric key is the widget id
 * plus the slug of the tile label, for example
 * "sv-topline-kpis:reporting-completeness".
 *
 * The tooltip opens on mouse hover, on keyboard focus and on tap, and closes on
 * mouse leave, blur, Escape or a tap elsewhere.
 */
import { TOOLTIPS as OVERVIEW } from './overview';
import { TOOLTIPS as DISEASE } from './disease';
import { TOOLTIPS as RESOURCE } from './resource';
import { TOOLTIPS as SERVICE } from './service';

const ALL: Record<string, string> = { ...OVERVIEW, ...DISEASE, ...RESOURCE, ...SERVICE };

/** Tooltip text for a card (widget id alone) or one metric in it
 *  (widget id plus metric key). Undefined when there is no entry. */
export function tooltipFor(widgetId: string, metricKey?: string): string | undefined {
  const key = metricKey ? `${widgetId}:${metricKey}` : widgetId;
  const text = ALL[key];
  return text && text.trim() ? text.trim() : undefined;
}

/** Metric key from a visible label: tags removed, lowercase, every run of
 *  non-alphanumeric characters turned into one hyphen, hyphens trimmed from
 *  both ends. "Reporting completeness (%)" gives "reporting-completeness". */
export function tipSlug(label: string): string {
  return String(label ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Look up a full key, "<widget-id>" or "<widget-id>:<metric-key>". */
function textForKey(key: string): string | undefined {
  const i = key.indexOf(':');
  return i < 0 ? tooltipFor(key) : tooltipFor(key.slice(0, i), key.slice(i + 1));
}

// One shared floating element for the whole app; only one tooltip shows at a time.
const POP_ID = 'bi-tip';
let pop: HTMLDivElement | null = null;
let owner: HTMLElement | null = null;
let pinned = false;
let globalsBound = false;

function popEl(): HTMLDivElement {
  if (pop && pop.isConnected) return pop;
  pop = document.createElement('div');
  pop.id = POP_ID;
  pop.className = 'tt-pop';
  pop.setAttribute('role', 'tooltip');
  pop.hidden = true;
  document.body.appendChild(pop);
  return pop;
}

function place(trigger: HTMLElement, p: HTMLElement): void {
  const r = trigger.getBoundingClientRect();
  const gap = 6, margin = 8;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  // Measure at the left edge first so the width is not squeezed by the viewport.
  p.style.left = '0px'; p.style.top = '0px';
  const w = p.offsetWidth, h = p.offsetHeight;
  const left = Math.max(margin, Math.min(r.left, vw - w - margin));
  const below = r.bottom + gap;
  const top = below + h + margin <= vh ? below : Math.max(margin, r.top - gap - h);
  p.style.left = `${Math.round(left)}px`;
  p.style.top = `${Math.round(top)}px`;
}

function hide(): void {
  if (owner) owner.removeAttribute('aria-describedby');
  owner = null;
  pinned = false;
  if (pop) pop.hidden = true;
}

function show(trigger: HTMLElement, text: string): void {
  const p = popEl();
  if (owner && owner !== trigger) owner.removeAttribute('aria-describedby');
  owner = trigger;
  p.textContent = text;
  p.hidden = false;
  trigger.setAttribute('aria-describedby', POP_ID);
  place(trigger, p);
}

function bindGlobals(): void {
  if (globalsBound) return;
  globalsBound = true;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && owner) hide(); });
  // A tap or click outside the open trigger closes a pinned tooltip.
  document.addEventListener('pointerdown', (e) => {
    if (owner && !owner.contains(e.target as Node)) hide();
  }, true);
  // The tooltip is fixed-position: follow its trigger when the page scrolls
  // (keyboard focus scrolls the trigger into view) or resizes.
  const follow = () => { if (owner && pop && !pop.hidden) place(owner, pop); };
  window.addEventListener('scroll', follow, true);
  window.addEventListener('resize', follow);
}

function isKeyboardFocus(el: HTMLElement): boolean {
  try { return el.matches(':focus-visible'); } catch { return true; }
}

/** Wire hover, keyboard focus and tap on `trigger` to show `text`. Returns a
 *  cleanup that removes the listeners (and closes the tooltip if it is open). */
function wire(trigger: HTMLElement, text: string): () => void {
  bindGlobals();
  const onEnter = (e: PointerEvent) => { if (e.pointerType === 'mouse' && !pinned) show(trigger, text); };
  const onLeave = (e: PointerEvent) => { if (e.pointerType === 'mouse' && owner === trigger && !pinned) hide(); };
  const onFocus = () => { if (isKeyboardFocus(trigger)) show(trigger, text); };
  const onBlur = () => { if (owner === trigger) hide(); };
  // Tap (touch) or click: toggle a pinned tooltip, unless the trigger is itself
  // a link or control (or sits inside one): then the click keeps its own action
  // (open a page, sort, expand) and the tooltip stays a hover and focus aid.
  // The click is never stopped, so card-level click handlers still see it.
  const actsOnClick = (): boolean => {
    if (trigger.closest('a, button, [role="button"], [role="link"], summary, select, input')) return true;
    try { return getComputedStyle(trigger).cursor === 'pointer'; } catch { return false; }
  };
  const onClick = () => {
    if (actsOnClick()) { if (owner === trigger) hide(); return; }
    if (owner === trigger && pinned) { hide(); return; }
    show(trigger, text);
    pinned = true;
  };
  const onKey = (e: KeyboardEvent) => {
    // Non-button targets get Enter and Space too, so keyboard users can pin it.
    if (trigger.tagName !== 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) {
      if (actsOnClick()) return;
      e.preventDefault();
      onClick();
    }
  };
  trigger.addEventListener('pointerenter', onEnter);
  trigger.addEventListener('pointerleave', onLeave);
  trigger.addEventListener('focus', onFocus);
  trigger.addEventListener('blur', onBlur);
  trigger.addEventListener('click', onClick);
  trigger.addEventListener('keydown', onKey);
  return () => {
    trigger.removeEventListener('pointerenter', onEnter);
    trigger.removeEventListener('pointerleave', onLeave);
    trigger.removeEventListener('focus', onFocus);
    trigger.removeEventListener('blur', onBlur);
    trigger.removeEventListener('click', onClick);
    trigger.removeEventListener('keydown', onKey);
    if (owner === trigger) hide();
  };
}

/** Make an existing element (a metric value, a label) open the tooltip for
 *  `key` ("<widget-id>:<metric-key>"). Adds keyboard focus when the element is
 *  not focusable already. No entry: nothing is attached and a no-op cleanup is
 *  returned. Adds no visible text or mark; the element only gets a help cursor
 *  and the usual focus ring when reached by keyboard. */
export function attachTooltip(el: HTMLElement, key: string): () => void {
  return attachText(el, textForKey(key));
}

/** Attach literal text (a value-specific hover written at render time).
 *  Empty text attaches nothing. */
export function attachTooltipText(el: HTMLElement, text: string | null | undefined): () => void {
  const t = text == null ? '' : String(text).trim();
  return attachText(el, t || undefined);
}

function attachText(el: HTMLElement, text: string | undefined): () => void {
  if (el.dataset.tipBound) return () => {};   // already attached (renderer or widget)
  if (!text) { el.dataset.tipBound = '0'; return () => {}; }   // seen, nothing to show
  el.dataset.tipBound = '1';
  el.classList.add('tt-target');
  const focusable = el.matches('a[href], button, input, select, textarea, [tabindex]');
  if (!focusable) el.tabIndex = 0;
  const off = wire(el, text);
  return () => {
    off();
    el.classList.remove('tt-target');
    delete el.dataset.tipBound;
    if (!focusable) el.removeAttribute('tabindex');
  };
}

const TIP_SELECTOR = '[data-tip],[data-tip-text]';

/** Attach every element under `root` marked either
 *    data-tip="<metric-key>"   the registry entry "<widgetId>:<metric-key>", or
 *    data-tip-text="<text>"    that literal text (value-specific hovers).
 *  A registry entry wins when an element has both. Call once after the widget
 *  renders its markup; returns one cleanup for all of them. */
export function attachTooltips(root: HTMLElement, widgetId: string): () => void {
  const offs: Array<() => void> = [];
  root.querySelectorAll<HTMLElement>(TIP_SELECTOR).forEach((el) => {
    if (el.dataset.tipBound) return;
    const k = el.dataset.tip;
    const fromKey = k ? textForKey(`${widgetId}:${k}`) : undefined;
    offs.push(attachText(el, fromKey ?? (el.dataset.tipText?.trim() || undefined)));
  });
  return () => { offs.forEach((f) => f()); };
}

/** Keep [data-tip] elements under `root` attached as the widget renders and
 *  re-renders (filter changes replace its markup). Used by the page renderer
 *  for every card body; returns a disposer. */
export function watchTooltips(root: HTMLElement, widgetId: string): () => void {
  let offs: Array<() => void> = [];
  const scan = () => {
    if (owner && !owner.isConnected) hide();   // its trigger was redrawn away
    // Only elements not seen yet; each element is looked up once.
    if (!root.querySelector('[data-tip]:not([data-tip-bound]),[data-tip-text]:not([data-tip-bound])')) return;
    offs.push(attachTooltips(root, widgetId));
  };
  scan();
  let mo: MutationObserver | undefined;
  try {
    mo = new MutationObserver(scan);
    mo.observe(root, { childList: true, subtree: true });
  } catch { /* no observer: widgets can still call attachTooltips themselves */ }
  return () => { mo?.disconnect(); offs.forEach((f) => f()); offs = []; };
}

/** The small info button the page renderer puts beside a card title. Null
 *  when the widget has no card tooltip. `title` names the card for screen
 *  readers only; nothing new is printed on the card. */
export function cardInfoButton(widgetId: string, title: string): { el: HTMLButtonElement; dispose: () => void } | null {
  const text = tooltipFor(widgetId);
  return text ? infoButton(text, title) : null;
}

/** The same button carrying given text. The page renderer uses it on a
 *  section header for widgets whose own card title is not drawn (frameless
 *  strips, or a title that repeats the section name). */
export function infoButton(text: string, title: string): { el: HTMLButtonElement; dispose: () => void } | null {
  if (!text.trim()) return null;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tt-info';
  b.setAttribute('aria-label', `About ${title}`);
  b.innerHTML = '<svg class="ico" aria-hidden="true" focusable="false"><use href="#i-info"/></svg>';
  return { el: b, dispose: wire(b, text) };
}

/** Close any open tooltip (page change, teardown). */
export function closeTooltip(): void { hide(); }
