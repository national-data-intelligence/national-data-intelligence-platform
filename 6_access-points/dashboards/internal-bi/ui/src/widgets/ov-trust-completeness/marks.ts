/**
 * Chart marks for the four cards under "Data coverage and quality" on
 * Overview: a thick ring and a thick horizontal bar, drawn in the navy and
 * blue family of the theme, with the unfilled part a light tint of the same hue.
 *
 * Entry animation: the marks grow in once per card, the first time the card
 * scrolls into view (600 ms, ease-out). Later renders and reduced-motion
 * users get the final marks without the animation. Nothing moves the layout:
 * a ring animates its stroke offset, a bar its horizontal scale.
 */
import type { Theme } from '../../runtime/types';
import { escHtml } from '../_shared/details';

/** Animation length in ms, inside the 500 to 700 ms band. */
const DURATION = 600;

/** A colour token off :root (base.css), or `fallback` outside a browser. */
function token(name: string, fallback: string): string {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; } catch { return fallback; }
}

/** The fill of the share marks (rings, the linkage bar): the sidebar's navy,
 *  so the cards sit in the same colour family as the app's side bar. */
const SIDEBAR_NAVY = ['#0f1b3d', '#2b3a63', '#5a6889'];
export function shareColor(_t: Theme): string {
  return SIDEBAR_NAVY[0];
}

/** Blue shades, deepest first, for a short ranked set of bars: the deep blue,
 *  the blue and the blue-grey of the theme tokens. */
export function blueShades(_t: Theme): string[] {
  return SIDEBAR_NAVY.slice();
}

/** A light tint of `color` (mixed with the paper colour); falls back to navy-50. */
export function tint(color: string, t: Theme, share = 0.16): string {
  const rgb = (c: string): number[] | null => {
    const h = c.trim().replace('#', '');
    const full = h.length === 3 ? h.split('').map(x => x + x).join('') : h;
    if (!/^[0-9a-f]{6}$/i.test(full)) return null;
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
  };
  const a = rgb(color), b = rgb(t.paper) ?? [255, 255, 255];
  if (!a) return t.navy['50'];
  const m = a.map((v, i) => Math.round(v * share + b[i] * (1 - share)));
  return `rgb(${m[0]},${m[1]},${m[2]})`;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** A thick ring filled to `pct` (0 to 100). `center` is HTML laid over the
 *  middle of the ring; `tip` is the value tooltip on the whole ring. */
export function ringHtml(o: { pct: number; color: string; t: Theme; center: string; tip: string; size?: number; stroke?: number }): string {
  const size = o.size ?? 112, stroke = o.stroke ?? 16;
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, mid = size / 2;
  const off = c * (1 - clamp01(o.pct / 100));
  return `<div data-tip-text="${escHtml(o.tip)}" style="position:relative;width:${size}px;height:${size}px;flex-shrink:0;border-radius:50%">
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="display:block;transform:rotate(-90deg)" aria-hidden="true">
      <circle cx="${mid}" cy="${mid}" r="${r}" fill="none" stroke-width="${stroke}" style="stroke:${tint(o.color, o.t)}"/>
      <circle cx="${mid}" cy="${mid}" r="${r}" fill="none" stroke-width="${stroke}" stroke-linecap="butt"
        data-mark="ring" data-to="${off.toFixed(2)}"
        style="stroke:${o.color};stroke-dasharray:${c.toFixed(2)};stroke-dashoffset:${off.toFixed(2)}"/>
    </svg>
    <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center">${o.center}</div>
  </div>`;
}

/** The filled part of a thick bar, `pct` (0 to 100) of the track width.
 *  Place it inside barTrack(). */
export function barFill(pct: number, color: string, tip: string): string {
  return `<div data-mark="bar"${tip ? ` data-tip-text="${escHtml(tip)}"` : ''} style="height:100%;width:${(clamp01(pct / 100) * 100).toFixed(2)}%;background:${color};transform-origin:left center"></div>`;
}

/** A thick bar track (the light tint) holding `inner` (barFill plus any rest segment). */
export function barTrack(inner: string, color: string, t: Theme, height: number): string {
  return `<div style="display:flex;width:100%;height:${height}px;border-radius:${Math.round(height / 4)}px;overflow:hidden;background:${tint(color, t)}">${inner}</div>`;
}

/** Cards whose entry animation has played in this page session. */
const played = new Set<string>();

function reducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** Play the entry animation of the marks under `root` once, the first time
 *  `root` is on screen. Returns a disposer for the observer. */
export function animateOnFirstView(root: HTMLElement, key: string): () => void {
  if (played.has(key) || reducedMotion() || typeof IntersectionObserver === 'undefined') return () => {};
  const rings = Array.from(root.querySelectorAll<SVGCircleElement>('[data-mark="ring"]'));
  const bars = Array.from(root.querySelectorAll<HTMLElement>('[data-mark="bar"]'));
  if (!rings.length && !bars.length) return () => {};
  // Start state: rings empty, bars at zero width (scale only, no layout change).
  rings.forEach(el => { el.style.strokeDashoffset = el.style.strokeDasharray; });
  bars.forEach(el => { el.style.transform = 'scaleX(0)'; });
  const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const play = () => {
    played.add(key);
    rings.forEach(el => {
      el.style.transition = `stroke-dashoffset ${DURATION}ms ${ease}`;
      el.style.strokeDashoffset = el.dataset.to ?? '0';
    });
    bars.forEach(el => {
      el.style.transition = `transform ${DURATION}ms ${ease}`;
      el.style.transform = 'scaleX(1)';
    });
  };
  const io = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return;
    io.disconnect();
    // Two frames so the start state is painted before the transition begins.
    requestAnimationFrame(() => requestAnimationFrame(play));
  }, { threshold: 0.3 });
  io.observe(root);
  return () => io.disconnect();
}
