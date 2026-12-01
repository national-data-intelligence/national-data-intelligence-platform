/**
 * Shared chart primitives for internal-BI widgets — thin, theme-driven echarts
 * wrappers. Widgets in THIS dashboard reuse these (funnel, lollipop bar,
 * paginated table); each wrapper takes real, already-shaped data + the resolved
 * theme and returns a cleanup fn (dispose chart + resize listener). No colours
 * or fonts are hardcoded — everything comes from `theme`.
 */
import * as echarts from 'echarts';
import type { Theme } from '../../runtime/types';
import { normRegion, geoNameFor, REGION_MAP, REGION_CTX_MAP } from './geo';
import { naHtml } from './format';
import { detailsCellHtml, bindDetails, escHtml } from './details';

/** EWARS alarm-probability risk ramp (semantic, like status colours — NOT the
 *  accent). low→high: pale green · green · amber · orange · red. Aligned to the
 *  2026-07-05 cool-slate status palette (tokens.json). Shared by heatmap + donut. */
export const ALARM_RAMP = ['#EAF7F0', '#A7E0C4', '#F5D98A', '#F19A3E', '#EF4444'];
export const alarmBandColor = (p: number): string =>
  p < 0.2 ? '#A7E0C4' : p < 0.5 ? '#F5D98A' : p < 0.8 ? '#F19A3E' : '#EF4444';
/** Stock ramp — low = red (stockout risk), high = green (healthy). Cool palette. */
export const STOCK_RAMP = ['#E39A9F', '#EDBF8F', '#F2E2B0', '#C2DECB', '#86BFA0'];

/** Wire an echarts instance to container resize + return its disposer. */
function bindResize(chart: echarts.ECharts): () => void {
  const onResize = () => chart.resize();
  window.addEventListener('resize', onResize);
  // Also follow the card's own size (grid reflow) via ResizeObserver.
  let ro: ResizeObserver | undefined;
  try {
    ro = new ResizeObserver(() => chart.resize());
    ro.observe(chart.getDom());
  } catch { /* ResizeObserver unavailable — window resize still covers it */ }
  return () => {
    window.removeEventListener('resize', onResize);
    ro?.disconnect();
    chart.dispose();
  };
}

/**
 * Aspect-preserving sizer for fixed-shape charts (funnels, maps). When a
 * permission reflow grows the card to fill horizontal space, a fixed-height
 * chart would just stretch wide-and-short and look wrong. Instead we drive the
 * chart's HEIGHT from its measured WIDTH (height = clamp(width*ratio, min, max))
 * so it grows vertically too and keeps a sensible aspect. We observe the PARENT
 * (`el`), never the host we resize — so setting the height can't feed back into
 * the observer.
 */
function bindAspect(
  el: HTMLElement, host: HTMLElement, chart: echarts.ECharts,
  ratio: number, min: number, max: number,
): () => void {
  const apply = () => {
    const w = el.clientWidth || host.clientWidth || 600;
    const h = Math.max(min, Math.min(max, Math.round(w * ratio)));
    if (host.style.height !== `${h}px`) host.style.height = `${h}px`;
    chart.resize();
  };
  apply();
  const onResize = () => apply();
  window.addEventListener('resize', onResize);
  let ro: ResizeObserver | undefined;
  try { ro = new ResizeObserver(() => apply()); ro.observe(el); } catch { /* window resize covers it */ }
  return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
}

/** Descending funnel (programme cascades). data = [{name, value}] top→bottom. */
export function funnel(el: HTMLElement, data: { name: string; value: number }[], theme: Theme): () => void {
  const host = document.createElement('div');
  host.style.width = '100%';
  host.style.height = '290px';   // initial; bindAspect drives it from width below
  el.appendChild(host);
  const chart = echarts.init(host);
  const base = data[0]?.value || 1;
  const styled = data.map((d, i) => ({
    ...d,
    itemStyle: {
      color: theme.amber(data.length > 1 ? i / (data.length - 1) : 0),
      borderColor: theme.paper, borderWidth: 1, opacity: 0.95,
    },
  }));
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    tooltip: {
      trigger: 'item',
      formatter: (p: any) => `${p.name}<br/><b>${(+p.value).toLocaleString()}</b> (${((p.value / base) * 100).toFixed(0)}%)`,
    },
    series: [{
      type: 'funnel', sort: 'descending', min: 0, max: base, gap: 2,
      label: {
        position: 'inside', formatter: '{b}: {c}', fontSize: 10.5, color: '#fff',
        fontWeight: 600, textShadowColor: 'rgba(0,0,0,0.35)', textShadowBlur: 2,
      },
      data: styled,
    }],
  });
  // Grow taller as the card widens (permission reflow) so a full-width funnel
  // keeps a sensible aspect instead of stretching wide-and-short.
  return bindAspect(el, host, chart, 0.4, 280, 460);
}

/** Horizontal lollipop bar (ranked coverage/attainment). data = [{name, value}]. */
export function lollipop(
  el: HTMLElement,
  data: { name: string; value: number }[],
  theme: Theme,
  // highIsBad: the deepest amber goes to the HIGHEST value (wastage), instead of
  // the lowest (cover, attainment). Default unchanged.
  opts: { pct?: boolean; xMax?: number; highIsBad?: boolean } = {},
): () => void {
  const host = document.createElement('div');
  host.style.height = `${Math.max(200, data.length * 34 + 40)}px`;
  host.style.width = '100%';
  el.appendChild(host);
  const chart = echarts.init(host);
  const fmt = opts.pct ? (v: number) => `${v}%` : (v: number) => `${v}`;
  const vals = data.map(d => d.value);
  const sorted = [...vals].sort((a, b) => a - b);
  const colorFor = (v: number) => {
    const rank = sorted.indexOf(v) / Math.max(1, vals.length - 1);
    return theme.amber(opts.highIsBad ? rank : 1 - rank);   // default: low value = deep amber
  };
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    grid: { left: 180, right: 60, top: 8, bottom: 28 },
    tooltip: { formatter: (p: any) => `${p.name}<br/><b>${fmt(p.value)}</b>` },
    xAxis: {
      type: 'value', max: opts.xMax,
      axisLabel: { fontSize: 9, color: theme.ink[3], formatter: opts.pct ? '{value}%' : '{value}' },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'category', data: data.map(d => d.name),
      axisLabel: { fontSize: 10.5, color: theme.ink[1] },
      axisLine: { show: false }, axisTick: { show: false },
    },
    series: [
      { type: 'bar', barWidth: 2, silent: true, data: vals.map(v => ({ value: v, itemStyle: { color: theme.line } })) },
      {
        type: 'scatter', symbolSize: 14, z: 5,
        data: vals.map(v => ({ value: v, itemStyle: { color: colorFor(v), borderColor: theme.paper, borderWidth: 1.5 } })),
        label: { show: true, position: 'right', fontSize: 10, color: theme.ink[2], formatter: (p: any) => fmt(p.value) },
      },
    ],
  });
  return bindResize(chart);
}

/** Compact BI cascade: one rounded horizontal bar per step, charcoal→blue-gray, label left,
 *  % right (always readable — never white-on-pale, no text-shadow). Pathway order preserved. */
export function barCascade(el: HTMLElement, data: { name: string; pct: number }[], theme: Theme): () => void {
  // Step 1 (100%) darkest charcoal → later steps lighter blue-gray.
  const STOPS = ['#334155', '#475569', '#64748B', '#7E8CA3', '#94A3B8'];
  const stepColor = (i: number) => STOPS[Math.min(STOPS.length - 1, data.length > 1 ? Math.round((i / (data.length - 1)) * (STOPS.length - 1)) : 0)];
  el.innerHTML = `<div style="display:flex;flex-direction:column;gap:.5rem">` + data.map((d, i) => {
    const w = Math.max(3, Math.min(100, d.pct));
    return `<div style="display:flex;align-items:center;gap:.6rem;font-size:.8rem">
      <span style="width:120px;flex-shrink:0;color:${theme.ink[1]};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${d.name}</span>
      <span style="flex:1;height:20px;border-radius:10px;background:${theme.navy['50']};overflow:hidden">
        <span style="display:block;height:100%;width:${w}%;background:${stepColor(i)};border-radius:10px"></span></span>
      <span style="width:40px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;color:${theme.ink[0]}">${Math.round(d.pct)}%</span>
    </div>`;
  }).join('') + `</div>`;
  return () => {};
}

/** Care-cascade FUNNEL: centered, vertically-stacked tapered trapezoid segments (CSS clip-path,
 *  no bars). Slate ramp light (top / widest) → dark slate (bottom / narrowest); pathway order
 *  preserved. Concise label sits inside each segment with dynamic black/white ink by segment
 *  luminance. A readability floor keeps the narrowest step wide enough to hold its label. */
export function funnelCascade(el: HTMLElement, data: { name: string; pct: number }[], theme: Theme): () => void {
  const n = data.length;
  const STOPS = ['#94A3B8', '#7E8CA3', '#64748B', '#475569', '#334155'];   // light(top) → dark slate(bottom)
  const segColor = (i: number) => STOPS[Math.min(STOPS.length - 1, n > 1 ? Math.round((i / (n - 1)) * (STOPS.length - 1)) : STOPS.length - 1)];
  const ink = (hex: string) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex); const v = m ? parseInt(m[1], 16) : 0;
    const rgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.21 ? theme.ink[0] : '#ffffff';
  };
  // Proportional to pct, but floored so even the last step can hold its label (48%..100% of column).
  const width = (pct: number) => 48 + 0.52 * Math.max(0, Math.min(100, pct));
  const H = 176, gap = 4;
  const segH = (H - gap * (n - 1)) / n;

  const segs = data.map((d, i) => {
    const topW = width(d.pct);
    const botW = i < n - 1 ? width(data[i + 1].pct) : topW;
    const col = segColor(i);
    const clip = `polygon(${(50 - topW / 2).toFixed(2)}% 0, ${(50 + topW / 2).toFixed(2)}% 0, ${(50 + botW / 2).toFixed(2)}% 100%, ${(50 - botW / 2).toFixed(2)}% 100%)`;
    return `<div style="position:relative;height:${segH.toFixed(1)}px">
        <div style="position:absolute;inset:0;background:${col};clip-path:${clip}"></div>
        <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none">
          <span style="font-size:11px;font-weight:600;color:${ink(col)};white-space:nowrap;font-family:${theme.fontSans}">${d.name} ${Math.round(d.pct)}</span>
        </div>
      </div>`;
  }).join('');

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;height:100%;min-height:${H + 56}px">
      <div style="width:94%;display:flex;flex-direction:column;gap:${gap}px">${segs}</div>
    </div>`;
  return () => { /* pure DOM */ };
}

export interface TableColumn {
  id: string;
  label: string;
  format?: 'pct' | 'pill' | 'text' | 'link';
  /** For 'pill' cells: map a raw cell VALUE → a status token (good/watch/alert/
   *  info/neutral), restoring domain-label colours (e.g. active→alert,
   *  contained→good, High→alert). Falls back to the literal-token match when a
   *  value has no tone entry — so existing pill callers are unaffected. */
  tone?: Record<string, string>;
  /** Conditional per-cell styling — returns an inline-style fragment (e.g.
   *  `color:#EF4444;font-weight:700`) merged into the <td>'s style attribute.
   *  Receives the cell value, its full row, and the row's absolute index in the
   *  current (sorted, pre-pagination) view — for red-on-negative, top-N
   *  highlight, band colour. Return '' for no extra styling. */
  cellClass?: (value: any, row: Record<string, any>, index: number) => string;
  /** For 'link' cells: id of a companion row field holding the href. When
   *  omitted the cell value itself is the href. Only http(s) URLs render as an
   *  <a> — anything else falls back to a muted dash (scheme validation). */
  href?: string;
  /** Compact per-row details: id of a companion row field holding longer
   *  detail text (counts, formulas). The cell keeps its short value and gets a
   *  small "Details" button that expands the text in place. Rows without that
   *  field show the value alone. */
  details?: string;
}

/** Client-paginated / searchable / sortable table. Owns its own view state in a
 *  closure (search, sort, page). Returns a no-op cleanup. */
export function paginatedTable(
  el: HTMLElement,
  rows: Record<string, any>[],
  columns: TableColumn[],
  theme: Theme,
  opts: {
    pageSize?: number; search?: boolean; sort?: boolean;
    /** OPT-IN: the sort control's first option, naming the order the rows
     *  arrive in (for example "Sort: priority"). Selected until the user picks
     *  a column; picking it again restores that order. Unset keeps the old
     *  control (column options only). */
    defaultSortLabel?: string;
  } = {},
): () => void {
  const state = { search: '', sort: null as string | null, sortDir: -1 as 1 | -1, page: 0, pageSize: opts.pageSize ?? 15 };
  const pillClass = (v: any) => {
    const known = ['good', 'watch', 'alert', 'info', 'neutral'];
    const s = String(v ?? '').toLowerCase();
    return known.includes(s) ? s : 'neutral';
  };
  const escAttr = (s: any) =>
    String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
  const cell = (r: Record<string, any>, col: TableColumn, index: number) => {
    const v = r[col.id];
    // Optional conditional styling → merged into the <td>'s style attribute.
    const extra = col.cellClass ? col.cellClass(v, r, index) : '';
    const sa = extra ? ` style="${extra}"` : '';
    if (col.format === 'pct') return `<td class="num"${sa}>${v != null ? v + '%' : naHtml()}</td>`;
    if (col.format === 'pill') {
      const tok = col.tone?.[String(v)] ?? pillClass(v);
      return v != null ? `<td${sa}><span class="pill ${tok}">${v}</span></td>` : `<td${sa}>${naHtml()}</td>`;
    }
    if (col.format === 'link') {
      const raw = col.href ? r[col.href] : v;
      const ok = typeof raw === 'string' && /^https?:\/\//i.test(raw);
      const label = v != null && v !== '' ? String(v) : 'Open';
      return ok
        ? `<td${sa}><a href="${escAttr(raw)}" target="_blank" rel="noopener" style="color:${theme.navy['700'] || '#1d3557'};font-weight:600;text-decoration:none">${label}</a></td>`
        : `<td${sa}><span style="color:${theme.ink[3]}">—</span></td>`;
    }
    if (col.details) {
      const d = r[col.details];
      const summary = v != null && v !== '' ? String(v) : naHtml();
      return `<td${sa}>${d != null && d !== '' ? detailsCellHtml({ summary, text: String(d) }) : summary}</td>`;
    }
    return `<td${sa}>${v != null && v !== '' ? v : naHtml()}</td>`;
  };
  const draw = () => {
    let view = rows.slice();
    if (state.search) {
      const q = state.search.toLowerCase();
      view = view.filter(r => Object.values(r).some(v => String(v).toLowerCase().includes(q)));
    }
    if (state.sort) view.sort((a, b) => {
      const va = a[state.sort!], vb = b[state.sort!];
      const cmp = typeof va === 'number' ? (va as number) - (vb as number) : String(va).localeCompare(String(vb));
      return cmp * state.sortDir;
    });
    const totalPages = Math.max(1, Math.ceil(view.length / state.pageSize));
    if (state.page >= totalPages) state.page = totalPages - 1;
    const startIdx = state.page * state.pageSize;
    const pageRows = view.slice(startIdx, startIdx + state.pageSize);

    el.innerHTML = '';
    if (opts.search || opts.sort) {
      const ctrls = document.createElement('div');
      ctrls.className = 'local-controls';
      ctrls.innerHTML = [
        opts.search ? `<span class="search-row" style="max-width:220px"><span class="search-ico"><svg class="ico ico-sm"><use href="#i-search"/></svg></span><input type="text" class="search-input" placeholder="Search..." value="${state.search}"></span>` : '',
        opts.sort ? `<span class="lc-spacer"></span><select class="tbl-sort">${opts.defaultSortLabel ? `<option value=""${state.sort ? '' : ' selected'}>${escAttr(opts.defaultSortLabel)}</option>` : ''}${columns.map(c => `<option value="${c.id}"${state.sort === c.id ? ' selected' : ''}>Sort: ${c.label}</option>`).join('')}</select>` : '',
      ].join('');
      el.appendChild(ctrls);
      const si = ctrls.querySelector<HTMLInputElement>('.search-input');
      if (si) si.oninput = () => { state.search = si.value; state.page = 0; draw(); };
      const so = ctrls.querySelector<HTMLSelectElement>('.tbl-sort');
      if (so) so.onchange = () => { state.sort = so.value || null; draw(); };
    }
    const wrap = document.createElement('div');
    wrap.className = 'scrollable';
    wrap.style.maxHeight = '380px';   // X5: fixed height — rows scroll under a sticky header
    wrap.style.overflow = 'auto';
    const stickyTh = `position:sticky;top:0;z-index:1;background:var(--surface,#fff)${opts.sort ? ';cursor:pointer;user-select:none' : ''}`;
    const arrow = (c: TableColumn) => state.sort === c.id ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '';
    wrap.innerHTML = `<table class="dash">
      <thead><tr>${columns.map(c => `<th data-col="${c.id}" style="${stickyTh}">${c.label}${opts.sort ? arrow(c) : ''}</th>`).join('')}</tr></thead>
      <tbody>${pageRows.map((r, i) => `<tr>${columns.map(c => cell(r, c, startIdx + i)).join('')}</tr>`).join('')}</tbody>
    </table>`;
    el.appendChild(wrap);
    if (opts.sort) wrap.querySelectorAll<HTMLElement>('th[data-col]').forEach(th => {
      th.onclick = () => {
        const col = th.dataset.col!;
        if (state.sort === col) state.sortDir = (state.sortDir === -1 ? 1 : -1);
        else { state.sort = col; state.sortDir = -1; }
        draw();
      };
    });

    if (view.length > state.pageSize) {
      const pager = document.createElement('div');
      pager.className = 'pager';
      pager.innerHTML = `<span class="pg-info">${view.length} rows</span><span class="pg-spacer"></span>
        <button class="pg-btn prev"${state.page === 0 ? ' disabled' : ''}><svg class="ico ico-sm" style="transform:rotate(180deg)"><use href="#i-chevron-right"/></svg></button>
        <span style="padding:0 .4rem">${state.page + 1} / ${totalPages}</span>
        <button class="pg-btn next"${state.page >= totalPages - 1 ? ' disabled' : ''}><svg class="ico ico-sm"><use href="#i-chevron-right"/></svg></button>`;
      el.appendChild(pager);
      pager.querySelector<HTMLButtonElement>('.prev')!.onclick = () => { if (state.page > 0) { state.page--; draw(); } };
      pager.querySelector<HTMLButtonElement>('.next')!.onclick = () => { if (state.page < totalPages - 1) { state.page++; draw(); } };
    }
  };
  draw();
  // Per-row details: one delegated listener on the table root survives redraws.
  if (columns.some(c => c.details)) return bindDetails(el);
  return () => { /* pure DOM, nothing to dispose */ };
}

// ── Icon card (owner 2026-10-22): title top, value beneath, icon chip right, centred ──
/** One stand-alone stat card in the house rule, for widgets that lay out their own grid.
 *  `extra` is optional markup under the value (e.g. a status pill). */
export function iconCard(theme: Theme, o: { label: string; value: string; icon?: string; color?: string; extra?: string; big?: boolean }): string {
  const col = o.color || theme.navy['600'];
  const m = /^#?([0-9a-f]{6})$/i.exec(col); const n = m ? parseInt(m[1], 16) : 0;
  const tint = m ? `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.13)` : col;
  const isText = !/^[0-9.,\s%+\-/—]+[KMB%a-z ]*$/.test(String(o.value).trim());
  const val = isText
    ? `font-size:1.05rem;font-weight:700;line-height:1.2;color:${theme.ink[0]}`
    : `font-size:${o.big ? '2.2rem' : '1.85rem'};font-weight:800;letter-spacing:-.03em;line-height:1.05;color:${theme.ink[0]};font-variant-numeric:tabular-nums`;
  return `<div style="background:${theme.paper};border-radius:16px;padding:1rem 1.15rem;box-shadow:var(--shadow-1);display:flex;align-items:center;justify-content:space-between;gap:.75rem;min-width:0;height:100%;box-sizing:border-box">
    <div style="display:flex;flex-direction:column;gap:.35rem;min-width:0">
      <div style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;line-height:1.25;color:${theme.ink[3]}">${o.label}</div>
      <div style="${val}">${o.value}</div>
      ${o.extra ?? ''}
    </div>
    ${o.icon ? `<span style="display:inline-grid;place-items:center;width:42px;height:42px;border-radius:11px;background:${tint};color:${col};flex-shrink:0"><svg class="ico" aria-hidden="true" style="width:22px;height:22px"><use href="#${o.icon}"/></svg></span>` : ''}
  </div>`;
}

// ── KPI strip (DOM tiles) ──────────────────────────────────────────────
export interface KpiCell {
  label: string; value: string;
  sub?: string;                    // subtitle line under the value
  delta?: string; deltaDir?: 'up' | 'down';
  foot?: string;                   // bottom footnote, e.g. "Reporting completeness 94%"
  note?: string;                   // legacy alias for foot (existing callers)
  status?: 'good' | 'watch' | 'alert' | 'info';
  icon?: string;                   // optional sprite id (e.g. 'i-shield-check') → colored chip + label row
  iconColor?: string;              // accent for the chip (defaults to a slate navy)
}

export function kpiStrip(el: HTMLElement, cells: KpiCell[], theme: Theme, cols = 3): () => void {
  const tint = (hex: string, a: number) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
    const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  const clamp = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  const escAttr = (v: string) => String(v).replace(/"/g, '&quot;');
  // Track count follows the ACTUAL card count (capped at `cols`) so a strip that
  // renders fewer tiles than its target still fills the row symmetrically instead
  // of left-aligning with empty columns on the right.
  const trackCols = Math.min(cols, Math.max(1, cells.length));
  // Row symmetry across the WHOLE strip (owner 2026-07-07): if ANY tile carries a
  // sub / delta / foot row, EVERY tile renders that row (empty where absent) so
  // labels, values and captions all fall on the same horizontal line.
  const hasSub = cells.some(c => c.sub);
  const hasDelta = cells.some(c => c.delta);
  const hasFoot = cells.some(c => c.foot || c.note);
  el.innerHTML =
    `<div style="display:grid;grid-template-columns:repeat(${trackCols},minmax(0,1fr));gap:.7rem;height:100%">` +
    cells.map(c => {
      const ic = c.iconColor || theme.navy['600'];
      // Card layout (owner 2026-10-22): title at the top, value beneath it, icon chip on
      // the right, centred vertically. Every title reserves two lines so the values of a
      // strip sit on one line whether or not a title wraps.
      const narrow = trackCols >= 5;
      const lbl = `<div style="font-size:${narrow ? '.66rem' : '.7rem'};font-weight:600;text-transform:uppercase;letter-spacing:${narrow ? '.02em' : '.06em'};line-height:1.25;min-height:2.5em;color:${theme.ink[3]};display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden" title="${escAttr(c.label)}">${c.label}</div>`;
      const chipBox = c.icon
        ? `<span style="display:inline-grid;place-items:center;width:${narrow ? 32 : 40}px;height:${narrow ? 32 : 40}px;border-radius:${narrow ? 9 : 10}px;background:${tint(ic, 0.13)};color:${ic};flex-shrink:0"><svg class="ico" aria-hidden="true" style="width:${narrow ? 17 : 21}px;height:${narrow ? 17 : 21}px"><use href="#${c.icon}"/></svg></span>`
        : '';
      // Normalised value row: numbers keep the large kpi-val size; long TEXT values
      // (e.g. a woreda name) step down and clamp to one line — no giant wrapping text.
      const isText = !/^[0-9.,\s%+\-/]+[KMB%]?$/.test(String(c.value).trim());
      const valStyle = isText
        ? 'font-size:.98rem;font-weight:700;line-height:1.15;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;align-content:center'
        : narrow ? 'line-height:34px' : 'font-size:2.15rem;font-weight:800;letter-spacing:-.02em;line-height:40px';
      return `
      <div class="kpi kpi-${c.status || 'info'}" style="flex-direction:row;align-items:center;justify-content:space-between;gap:${narrow ? '.5rem' : '.75rem'}">
      <div style="display:flex;flex-direction:column;gap:.3rem;min-width:0;flex:1;align-self:flex-start">
        ${lbl}
        <div class="kpi-val" style="height:${narrow ? 34 : 40}px;${valStyle}" title="${escAttr(String(c.value))}">${c.value}</div>
        ${hasSub ? `<div style="height:16px;font-size:.73rem;color:${theme.ink[2]};${clamp}" title="${escAttr(c.sub || '')}">${c.sub || ''}</div>` : ''}
        ${hasDelta ? `<div class="kpi-delta ${c.deltaDir || ''}" style="height:16px;${clamp}">${c.delta || ''}</div>` : ''}
        ${hasFoot ? `<div class="kpi-tgt" style="margin-top:auto;height:24px;${clamp}" title="${escAttr(c.foot || c.note || '')}">${c.foot || c.note || ''}</div>` : ''}
      </div>
      ${chipBox}
      </div>`;
    }).join('') + `</div>`;
  return () => {};
}

/** The Service Performance headline keeps the live layout: icon chip and label on one
 *  row, value beneath (owner decision 2026-11-29). */
export function kpiStripIconHead(el: HTMLElement, cells: KpiCell[], theme: Theme, cols = 3): () => void {
  const tint = (hex: string, a: number) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
    const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  const clamp = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  const escAttr = (v: string) => String(v).replace(/"/g, '&quot;');
  // Track count follows the ACTUAL card count (capped at `cols`) so a strip that
  // renders fewer tiles than its target still fills the row symmetrically instead
  // of left-aligning with empty columns on the right.
  const trackCols = Math.min(cols, Math.max(1, cells.length));
  // Row symmetry across the WHOLE strip (owner 2026-07-07): if ANY tile carries a
  // sub / delta / foot row, EVERY tile renders that row (empty where absent) so
  // labels, values and captions all fall on the same horizontal line.
  const hasSub = cells.some(c => c.sub);
  const hasDelta = cells.some(c => c.delta);
  const hasFoot = cells.some(c => c.foot || c.note);
  el.innerHTML =
    `<div style="display:grid;grid-template-columns:repeat(${trackCols},1fr);gap:.7rem;height:100%">` +
    cells.map(c => {
      const ic = c.iconColor || theme.navy['600'];
      const head = c.icon
        ? `<div style="height:30px;display:flex;align-items:center;gap:.5rem">
             <span style="display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;background:${tint(ic, 0.13)};color:${ic};flex-shrink:0"><svg class="ico" aria-hidden="true"><use href="#${c.icon}"/></svg></span>
             <span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:${theme.ink[3]};${clamp}" title="${escAttr(c.label)}">${c.label}</span>
           </div>`
        : `<div class="kpi-lbl" style="height:16px;${clamp}" title="${escAttr(c.label)}">${c.label}</div>`;
      // Normalised value row: numbers keep the large kpi-val size; long TEXT values
      // (e.g. a woreda name) step down and clamp to one line — no giant wrapping text.
      const isText = !/^[0-9.,\s%+\-/]+[KMB%]?$/.test(String(c.value).trim());
      const valStyle = isText
        ? `font-size:1.12rem;font-weight:700;line-height:34px;${clamp}`
        : 'line-height:34px';
      return `
      <div class="kpi kpi-${c.status || 'info'}" style="gap:.25rem">
        ${head}
        <div class="kpi-val" style="height:34px;${valStyle}" title="${escAttr(String(c.value))}">${c.value}</div>
        ${hasSub ? `<div style="height:16px;font-size:.73rem;color:${theme.ink[2]};${clamp}" title="${escAttr(c.sub || '')}">${c.sub || ''}</div>` : ''}
        ${hasDelta ? `<div class="kpi-delta ${c.deltaDir || ''}" style="height:16px;${clamp}">${c.delta || ''}</div>` : ''}
        ${hasFoot ? `<div class="kpi-tgt" style="margin-top:auto;height:24px;${clamp}" title="${escAttr(c.foot || c.note || '')}">${c.foot || c.note || ''}</div>` : ''}
      </div>`;
    }).join('') + `</div>`;
  return () => {};
}

// ── Banded donut (ring of category counts) ─────────────────────────────
export function donut(el: HTMLElement, segments: { name: string; value: number; color: string }[], theme: Theme): () => void {
  const host = document.createElement('div'); host.style.width = '100%'; host.style.height = '240px'; el.appendChild(host);
  const chart = echarts.init(host);
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    tooltip: { trigger: 'item', formatter: '{b}<br/><b>{c}</b> ({d}%)' },
    legend: {
      orient: 'vertical', right: 4, top: 'center', icon: 'circle', itemWidth: 8, itemHeight: 8, itemGap: 8,
      textStyle: { fontSize: 11, color: theme.ink[1] },
      formatter: (name: string) => {
        const d = (chart.getOption() as any).series[0].data.find((x: any) => x.name === name);
        return name.split(' ')[0] + '  ' + (d ? d.value : 0);
      },
    },
    series: [{
      type: 'pie', radius: ['52%', '78%'], center: ['32%', '50%'], avoidLabelOverlap: true,
      label: { show: false }, labelLine: { show: false },
      data: segments.map(s => ({ value: s.value, name: s.name, itemStyle: { color: s.color } })),
    }],
  });
  return bindResize(chart);
}

// ── Heatmap (category × category) — X6 standard ────────────────────────
//   A DOM/CSS-grid matrix (NOT echarts): the reference redesign wants crisp
//   HORIZONTAL row/column TITLES, sticky headers, BOTH-axis scroll + row
//   pagination (space is no longer a constraint — every cell reachable), a
//   gradient legend PINNED RIGHT, and a "locate a pair" layer:
//     • hovering any cell cross-highlights its whole row + column and turns
//       their header labels into navy guide-labels, and
//     • the search box filters rows by name and DIMS non-matching columns, so a
//       single commodity×region pair is trivial to find ("insulin, tigray").
//   Colours come ONLY from `ramp` (reused STOCK_RAMP/ALARM_RAMP) interpolated
//   per value, and all chrome from the resolved `theme` (light/dark aware).
//   Signature preserved (old callers keep working); `cellH`→row height,
//   `gridLeft`→row-header width; new opts (rowTitle/colTitle/rowNoun/cellW/
//   pageSize) are optional. Default scale = 0..1 alarm ramp; opts override it.
export function heatmap(
  el: HTMLElement, rows: { name: string; probs: (number | null)[] }[], cols: string[], theme: Theme,
  opts: {
    min?: number; max?: number; ramp?: string[]; fmt?: (v: number) => string; label?: string;
    cellH?: number; gridLeft?: number;
    rowTitle?: string; colTitle?: string; rowNoun?: string; cellW?: number; pageSize?: number;
  } = {},
): () => void {
  const min = opts.min ?? 0;
  const max = opts.max ?? 1;
  const ramp = opts.ramp ?? ALARM_RAMP;
  const fmt = opts.fmt ?? ((v: number) => `${Math.round(v * 100)}%`);
  const label = opts.label ?? 'P(alarm)';
  const ROW_H = opts.cellH ?? 38;          // per-row (and header-row) height — airy soft-card rows
  const HEAD_W = opts.gridLeft ?? 200;     // sticky row-header column width
  const CELL_W = opts.cellW ?? 78;         // min cell width → columns scroll when many, stretch (1fr) when few
  const rowTitle = opts.rowTitle ?? 'Resource';
  const colTitle = opts.colTitle ?? 'Region';
  const rowNoun = opts.rowNoun ?? 'rows';
  const VIS_ROWS = 12;                      // rows shown before the body scrolls vertically

  // Cell fill = ramp interpolated at the value's position in [min,max] (reuses the
  // shared rampInterp — no hardcoded colours). Per-cell ink flips black/white by
  // the fill's relative luminance (WCAG crossover ≈0.21) so every value stays legible.
  const interp = rampInterp(ramp);
  const tOf = (v: number) => (max > min ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0);
  const colorFor = (v: number) => interp(tOf(v));
  const rampRgb = ramp.map(h => { const m = /^#?([0-9a-f]{6})$/i.exec(h); const n = m ? parseInt(m[1], 16) : 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; });
  const relLum = (rgb: number[]) => { const s = rgb.map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }); return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2]; };
  const inkFor = (v: number) => {
    const x = tOf(v) * (rampRgb.length - 1), i = Math.floor(x), f = x - i;
    const a = rampRgb[i], b = rampRgb[Math.min(rampRgb.length - 1, i + 1)];
    return relLum([0, 1, 2].map(k => a[k] + (b[k] - a[k]) * f)) > 0.21 ? theme.ink[0] : '#ffffff';
  };
  const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

  // ── static shell (built once so the search input keeps focus across repaints) ──
  el.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'rmhm';
  root.innerHTML = `<style>
    .rmhm{display:flex;flex-direction:column;gap:.55rem;font-family:${theme.fontSans};color:${theme.ink[1]}}
    .rmhm-top{display:flex;align-items:center;gap:1rem}
    .rmhm-search{max-width:260px}
    .rmhm-axisttl{margin-left:1.25rem;font-size:.78rem;font-weight:700;letter-spacing:.02em;color:${theme.navy['700']};display:inline-flex;align-items:center;gap:.35rem;white-space:nowrap}
    .rmhm-body{display:flex;gap:.7rem;align-items:stretch;min-height:0}
    .rmhm-scroll{flex:1 1 auto;overflow:auto;border:1px solid ${theme.line};border-radius:10px;background:${theme.paper}}
    .rmhm-grid{display:grid;grid-auto-rows:${ROW_H}px}
    .rmhm-corner,.rmhm-col,.rmhm-row,.rmhm-cell{background:${theme.paper}}
    .rmhm-corner{position:sticky;top:0;left:0;z-index:4;display:flex;align-items:center;gap:.35rem;padding:0 .75rem;font-size:.76rem;font-weight:700;color:${theme.navy['700']};border-bottom:1px solid ${theme.line};border-right:1px solid ${theme.line}}
    .rmhm-col{position:sticky;top:0;z-index:3;display:flex;align-items:center;justify-content:center;padding:0 .4rem;border-bottom:1px solid ${theme.line};transition:opacity .12s ease,background .12s ease}
    .rmhm-col .t{font-size:.73rem;font-weight:600;color:${theme.ink[1]};text-align:center;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .rmhm-row{position:sticky;left:0;z-index:2;display:flex;align-items:center;padding:0 .75rem;border-right:1px solid ${theme.line};transition:background .12s ease}
    .rmhm-row .t{font-size:.79rem;color:${theme.ink[0]};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .rmhm-cell{padding:3px;transition:opacity .12s ease}
    .rmhm-fill{width:100%;height:100%;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:.75rem;font-weight:700;font-variant-numeric:tabular-nums}
    .rmhm-na .rmhm-fill{color:${theme.ink[3]};background:transparent}
    .rmhm-cell.cr .rmhm-fill{box-shadow:inset 0 0 0 2px ${theme.navy['700']}}
    .rmhm-col.cr,.rmhm-row.cr{background:${theme.navy['700']}}
    .rmhm-col.cr .t,.rmhm-row.cr .t{color:#fff}
    .rmhm-dim{opacity:.2}
    .rmhm-legend{flex:0 0 auto;display:flex;flex-direction:column;align-items:center;gap:.4rem;padding:.1rem 0}
    .rmhm-legcap{font-size:.64rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:${theme.ink[2]}}
    .rmhm-legscale{flex:1;display:flex;gap:.35rem;min-height:130px}
    .rmhm-leglabels{display:flex;flex-direction:column;justify-content:space-between;text-align:right;font-size:.65rem;color:${theme.ink[2]};font-variant-numeric:tabular-nums}
    .rmhm-legbar{width:12px;height:100%;border-radius:6px;border:1px solid ${theme.line}}
    .rmhm-foot{display:flex;align-items:center;gap:.4rem;font-size:.78rem;color:${theme.ink[3]};flex-wrap:wrap}
    .rmhm-foot .sp{flex:1}
    .rmhm-foot .rpp{display:inline-flex;align-items:center;gap:.4rem;margin-right:.3rem}
    .rmhm-foot select{padding:.22rem .4rem;border:1px solid ${theme.line};border-radius:6px;font-size:.76rem;background:${theme.paper};color:${theme.ink[1]};font-family:${theme.fontSans}}
    .rmhm-pg{min-width:28px;height:28px;padding:0 .3rem;display:inline-grid;place-items:center;border:1px solid ${theme.line};border-radius:50%;background:${theme.paper};color:${theme.ink[2]};cursor:pointer;font-size:.76rem;font-family:${theme.fontSans}}
    .rmhm-pg:hover:not(:disabled){border-color:${theme.navy['500']};color:${theme.navy['700']}}
    .rmhm-pg:disabled{opacity:.4;cursor:not-allowed}
    /* numbered pages read as bare figures (reference); only the active one is a filled navy chip */
    .rmhm-pg[data-p]{border-color:transparent;background:transparent;color:${theme.ink[2]};font-weight:600}
    .rmhm-pg[data-p]:hover{color:${theme.navy['700']};background:transparent}
    .rmhm-pg.on{background:${theme.navy['700']};color:#fff;border-color:${theme.navy['700']};font-weight:700}
    .rmhm-none{padding:2rem;text-align:center;color:${theme.ink[3]};font-size:.85rem}
  </style>
  <div class="rmhm-top">
    <span class="search-row rmhm-search"><span class="search-ico"><svg class="ico ico-sm"><use href="#i-search"/></svg></span><input type="text" class="search-input" placeholder="Find ${esc(rowTitle.toLowerCase())} or ${esc(colTitle.toLowerCase())}…"></span>
    <span class="rmhm-axisttl">${esc(colTitle)}<svg class="ico ico-sm"><use href="#i-arrow-right"/></svg></span>
  </div>
  <div class="rmhm-body">
    <div class="rmhm-scroll scrollable"></div>
    <div class="rmhm-legend">
      <div class="rmhm-legcap">${esc(label)}</div>
      <div class="rmhm-legscale">
        <div class="rmhm-leglabels"><span>${esc(fmt(max))}</span><span>${esc(fmt((min + max) / 2))}</span><span>${esc(fmt(min))}</span></div>
        <div class="rmhm-legbar" style="background:linear-gradient(to top, ${ramp.join(',')})"></div>
      </div>
    </div>
  </div>
  <div class="rmhm-foot"></div>`;
  el.appendChild(root);

  const scroll = root.querySelector('.rmhm-scroll') as HTMLDivElement;
  const foot = root.querySelector('.rmhm-foot') as HTMLDivElement;
  const input = root.querySelector('.search-input') as HTMLInputElement;

  const state = { q: '', page: 0, pageSize: opts.pageSize ?? 10 };

  // locate-a-pair search: comma-separated tokens. A token naming a ROW filters
  // the row list (brings the match into view); a token naming ONLY a COLUMN dims
  // the non-matching columns (columns aren't paginated — just scrolled). A token
  // matching neither is kept as a (failing) row filter → clean "no matches".
  const parse = () => {
    const toks = state.q.toLowerCase().split(',').map(t => t.trim()).filter(Boolean);
    const rowHit = (t: string) => rows.some(r => r.name.toLowerCase().includes(t));
    const colHit = (t: string) => cols.some(c => c.toLowerCase().includes(t));
    return {
      rowToks: toks.filter(t => rowHit(t) || !colHit(t)),
      colToks: toks.filter(t => colHit(t) && !rowHit(t)),
    };
  };

  // numbered pager with ellipsis (first · last · current±1).
  function pageNums(page: number, total: number): string {
    if (total <= 1) return '';
    const want = [...new Set([0, total - 1, page - 1, page, page + 1])].filter(p => p >= 0 && p < total).sort((a, b) => a - b);
    let html = '', prev = -1;
    for (const p of want) {
      if (prev >= 0 && p - prev > 1) html += `<span style="padding:0 .1rem">…</span>`;
      html += `<button class="rmhm-pg${p === page ? ' on' : ''}" data-p="${p}">${p + 1}</button>`;
      prev = p;
    }
    return html;
  }

  const paint = () => {
    const { rowToks, colToks } = parse();
    const viewRows = rowToks.length ? rows.filter(r => rowToks.some(t => r.name.toLowerCase().includes(t))) : rows;
    const colDim = (i: number) => (colToks.length ? !colToks.some(t => cols[i].toLowerCase().includes(t)) : false);

    const total = viewRows.length;
    const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
    if (state.page >= totalPages) state.page = totalPages - 1;
    const startIdx = state.page * state.pageSize;
    const pageRows = viewRows.slice(startIdx, startIdx + state.pageSize);

    // fixed body footprint: header + up to VIS_ROWS rows, then it scrolls.
    scroll.style.height = `${ROW_H + Math.min(pageRows.length || 1, VIS_ROWS) * ROW_H + 2}px`;

    if (!pageRows.length) { scroll.innerHTML = `<div class="rmhm-none">No ${esc(rowNoun)} match “${esc(state.q)}”.</div>`; foot.innerHTML = ''; return; }

    const tmpl = `${HEAD_W}px repeat(${cols.length}, minmax(${CELL_W}px, 1fr))`;
    const head = `<div class="rmhm-corner">${esc(rowTitle)}<svg class="ico ico-sm"><use href="#i-arrow-down"/></svg></div>` +
      cols.map((c, ci) => `<div class="rmhm-col${colDim(ci) ? ' rmhm-dim' : ''}" data-c="${ci}"><span class="t" title="${esc(c)}">${esc(c)}</span></div>`).join('');
    const body = pageRows.map((r, ri) => {
      const rh = `<div class="rmhm-row" data-r="${ri}"><span class="t" title="${esc(r.name)}">${esc(r.name)}</span></div>`;
      const cells = cols.map((c, ci) => {
        const dim = colDim(ci) ? ' rmhm-dim' : '';
        const v = r.probs[ci];
        if (v == null) return `<div class="rmhm-cell rmhm-na${dim}" data-r="${ri}" data-c="${ci}"><span class="rmhm-fill">—</span></div>`;
        const val = +v;
        return `<div class="rmhm-cell${dim}" data-r="${ri}" data-c="${ci}"><span class="rmhm-fill" style="background:${colorFor(val)};color:${inkFor(val)}" title="${esc(r.name)}, ${esc(c)}: ${esc(fmt(val))}">${esc(fmt(val))}</span></div>`;
      }).join('');
      return rh + cells;
    }).join('');
    scroll.innerHTML = `<div class="rmhm-grid" style="grid-template-columns:${tmpl}">${head}${body}</div>`;

    // footer: showing a–b of N · rows-per-page · numbered pager
    const a = startIdx + 1, b = startIdx + pageRows.length;
    const sizes = [10, 20, 50];
    const sizeOpts = sizes.map(s => `<option value="${s}"${state.pageSize === s ? ' selected' : ''}>${s}</option>`).join('') + `<option value="9999"${state.pageSize >= 9999 ? ' selected' : ''}>All</option>`;
    foot.innerHTML =
      `<span>Showing ${a} to ${b} of ${total} ${esc(rowNoun)}</span><span class="sp"></span>` +
      `<span class="rpp">Rows per page <select class="rmhm-rpp">${sizeOpts}</select></span>` +
      `<button class="rmhm-pg prev"${state.page === 0 ? ' disabled' : ''}><svg class="ico ico-sm" style="transform:rotate(180deg)"><use href="#i-chevron-right"/></svg></button>` +
      pageNums(state.page, totalPages) +
      `<button class="rmhm-pg next"${state.page >= totalPages - 1 ? ' disabled' : ''}><svg class="ico ico-sm"><use href="#i-chevron-right"/></svg></button>`;
    (foot.querySelector('.rmhm-rpp') as HTMLSelectElement).onchange = e => { state.pageSize = +(e.target as HTMLSelectElement).value; state.page = 0; paint(); };
    (foot.querySelector('.prev') as HTMLButtonElement).onclick = () => { if (state.page > 0) { state.page--; paint(); } };
    (foot.querySelector('.next') as HTMLButtonElement).onclick = () => { if (state.page < totalPages - 1) { state.page++; paint(); } };
    foot.querySelectorAll<HTMLButtonElement>('.rmhm-pg[data-p]').forEach(btn => { btn.onclick = () => { state.page = +btn.dataset.p!; paint(); }; });
  };

  // locate-a-pair (hover): cross-highlight the hovered cell's full row + column
  // and their header labels. Delegated on the (persistent) scroll box so it
  // survives grid repaints; data-r / data-c tie every cell + header together.
  let hi: Element[] = [];
  const clearHi = () => { hi.forEach(n => n.classList.remove('cr')); hi = []; };
  scroll.addEventListener('mouseover', e => {
    const t = (e.target as HTMLElement).closest('[data-r],[data-c]') as HTMLElement | null;
    clearHi();
    if (!t) return;
    const grid = scroll.querySelector('.rmhm-grid'); if (!grid) return;
    const ri = t.getAttribute('data-r'), ci = t.getAttribute('data-c');
    const add = (sel: string) => grid.querySelectorAll(sel).forEach(n => { if (!n.classList.contains('cr')) { n.classList.add('cr'); hi.push(n); } });
    if (ri != null) add(`[data-r="${ri}"]`);
    if (ci != null) add(`[data-c="${ci}"]`);
  });
  scroll.addEventListener('mouseleave', clearHi);

  input.oninput = () => { state.q = input.value; state.page = 0; paint(); };
  paint();
  return () => { el.innerHTML = ''; };
}

// ── Horizontal stacked bar (e.g. facility tiers per region) ────────────
export function stackedBar(
  el: HTMLElement,
  spec: { categories: string[]; series: { name: string; data: number[]; color: string }[] },
  theme: Theme,
  // Many categories: a smaller row and the legend on top, where a wrapping
  // legend cannot run into the value axis. Defaults keep the original layout.
  opts: { rowHeight?: number; barWidth?: number; legendTop?: boolean } = {},
): () => void {
  const rowH = opts.rowHeight ?? 40, top = opts.legendTop ? 44 : 12;
  const host = document.createElement('div'); host.style.width = '100%'; host.style.height = `${Math.max(340, spec.categories.length * rowH + 90)}px`; el.appendChild(host);
  const chart = echarts.init(host);
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    legend: { ...(opts.legendTop ? { top: 0 } : { bottom: 2 }), left: 'center', icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 10.5, color: theme.ink[1] } },
    grid: { left: 110, right: 28, top, bottom: opts.legendTop ? 24 : 40 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', axisLabel: { fontSize: 9, color: theme.ink[3] }, splitLine: { show: false } },
    yAxis: { type: 'category', data: spec.categories, axisLabel: { fontSize: 10.5, color: theme.ink[1] }, axisLine: { show: false }, axisTick: { show: false } },
    series: spec.series.map(s => ({ name: s.name, type: 'bar', stack: 'total', data: s.data, itemStyle: { color: s.color }, barWidth: opts.barWidth ?? 20 })),
  });
  return bindResize(chart);
}

// ── Dual-axis bars + lines (cases + climate drivers) ───────────────────
export function dualAxisBarLine(
  el: HTMLElement,
  spec: { weeks: string[]; cases: number[]; lines: { name: string; data: number[]; color: string; dashed?: boolean }[] },
  theme: Theme,
  opts: {
    fill?: boolean;
    /** OPT-IN axis names (left: the bars, right: the lines). Unset keeps
     *  'cases' and 'rain / temp / hum'. */
    leftAxisName?: string; rightAxisName?: string;
  } = {},
): () => void {
  // fill: grow with the mount (flex column cards) instead of a fixed 280px —
  // avoids a dead zone under the chart when a taller neighbour stretches the row.
  const host = document.createElement('div'); host.style.width = '100%';
  if (opts.fill) { host.style.height = '100%'; host.style.minHeight = '280px'; } else { host.style.height = '280px'; }
  el.appendChild(host);
  const chart = echarts.init(host);
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    legend: { top: 0, textStyle: { fontSize: 11, color: theme.ink[1] } },
    grid: { left: 48, right: 52, top: 32, bottom: 34 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: spec.weeks, axisLabel: { fontSize: 9, color: theme.ink[3], interval: Math.max(0, Math.floor(spec.weeks.length / 12) - 1), rotate: 0, hideOverlap: true } },
    yAxis: [
      { type: 'value', name: opts.leftAxisName ?? 'cases', axisLabel: { fontSize: 9, color: theme.ink[3] }, splitLine: { show: false } },
      { type: 'value', name: opts.rightAxisName ?? 'rain / temp / hum', position: 'right', axisLabel: { fontSize: 9, color: theme.ink[3] }, splitLine: { show: false } },
    ],
    series: [
      { name: 'Cases', type: 'bar', data: spec.cases, itemStyle: { color: theme.navy['700'] }, barWidth: '50%' },
      // `color` (series-level) drives the LEGEND swatch; without it echarts falls
      // back to its default palette and the legend disagrees with the drawn line.
      ...spec.lines.map(l => ({ name: l.name, type: 'line', yAxisIndex: 1, smooth: true, symbol: 'none', data: l.data, color: l.color, itemStyle: { color: l.color }, lineStyle: { color: l.color, width: 1.6, type: l.dashed ? 'dashed' : 'solid' } })),
    ],
  });
  return bindResize(chart);
}

// ── Diverging horizontal bar (signed values, e.g. correlation r) ───────
export function divergingBar(el: HTMLElement, data: { name: string; value: number; note?: string }[], theme: Theme, opts: { height?: number; barWidth?: number } = {}): () => void {
  const host = document.createElement('div'); host.style.width = '100%'; host.style.height = `${opts.height ?? Math.max(200, data.length * 32 + 40)}px`; el.appendChild(host);
  const chart = echarts.init(host);
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    grid: { left: 180, right: 60, top: 10, bottom: 34 },
    tooltip: { trigger: 'item', formatter: (p: any) => `${p.name}<br/><b>r = ${(+p.value).toFixed(2)}</b>${data[p.dataIndex].note ? `, ${data[p.dataIndex].note}` : ''}` },
    xAxis: { type: 'value', min: -1, max: 1, axisLabel: { fontSize: 9, color: theme.ink[3] }, splitLine: { show: false } },
    yAxis: { type: 'category', data: data.map(d => d.name), axisLabel: { fontSize: 10.5, color: theme.ink[1] }, axisLine: { show: false }, axisTick: { show: false } },
    series: [{
      type: 'bar', barWidth: opts.barWidth ?? 12,
      data: data.map(d => ({ value: d.value, itemStyle: { color: d.value >= 0 ? theme.navy['700'] : theme.navy['500'], borderRadius: d.value >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] } })),
      label: { show: true, position: 'right', fontSize: 10, color: theme.ink[2], formatter: (p: any) => (+p.value).toFixed(2) },
    }],
  });
  return bindResize(chart);
}

// ── Time-series with prediction band + alarm threshold (EWARS signal) ──
export interface SignalSeries {
  /** observed: null for a week without an observation (drawn as a gap, never 0). */
  weeks: string[]; observed: (number | null)[];
  predicted: (number | null)[]; lwr: (number | null)[]; upr: (number | null)[];
  threshold: (number | null)[]; alarm: boolean[];
}
/** Legend text for a detector's alarm threshold, from the detector's own
 *  multiplier (k in mean + k SD). Without a usable multiplier the label names
 *  the threshold only, so it never states a rule the detector does not use. */
export function thresholdLabelFor(k?: number | string | null): string {
  const n = k == null || k === '' ? NaN : Number(k);
  if (!Number.isFinite(n) || n <= 0) return 'Alarm threshold';
  const txt = Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  return `Alarm threshold, mean + ${txt} SD`;
}

export function timeSeriesBand(
  el: HTMLElement, s: SignalSeries, theme: Theme,
  opts: {
    showCI?: boolean; showAlarms?: boolean;
    /** The detector's threshold multiplier (k in mean + k SD), from the data.
     *  Drives the threshold legend; missing gives the plain "Alarm threshold". */
    thresholdK?: number | string | null;
    /** Full legend text override for the threshold line (takes precedence). */
    thresholdLabel?: string;
  } = {},
): () => void {
  const host = document.createElement('div'); host.style.width = '100%'; host.style.height = '430px'; el.appendChild(host);
  const chart = echarts.init(host);
  const w = s.weeks;
  const bandLo = s.lwr.map(v => (v == null ? null : v));
  const bandSpread = s.upr.map((v, i) => (v == null || s.lwr[i] == null ? null : v - (s.lwr[i] as number)));
  const alarmPoints = s.alarm.map((a, i) => (a && s.observed[i] != null ? [i, s.observed[i]] : null)).filter(Boolean) as [number, number][];
  const intervals: [number, number][] = []; let s0 = -1;
  for (let i = 0; i < s.alarm.length; i++) { if (s.alarm[i] && s0 < 0) s0 = i; else if (!s.alarm[i] && s0 >= 0) { intervals.push([s0, i - 1]); s0 = -1; } }
  if (s0 >= 0) intervals.push([s0, s.alarm.length - 1]);
  const markAreaData = intervals.map(([a, b]) => [{ xAxis: w[a] }, { xAxis: w[b] }]);
  const thrName = opts.thresholdLabel || thresholdLabelFor(opts.thresholdK);
  const legendNames = ['Observed', 'Expected', thrName];
  if (opts.showCI) legendNames.push('Expected range, mean ± 1.96 SD');
  if (opts.showAlarms) legendNames.push('Alarm-flagged week');
  const ci = opts.showCI ? [
    { name: 'CI lo', type: 'line', symbol: 'none', data: bandLo, lineStyle: { opacity: 0 }, stack: 'ci', tooltip: { show: false } },
    { name: 'Expected range, mean ± 1.96 SD', type: 'line', symbol: 'none', data: bandSpread, lineStyle: { opacity: 0 }, stack: 'ci', areaStyle: { color: 'rgba(71,85,105,0.16)' }, itemStyle: { color: 'rgba(71,85,105,0.45)' }, tooltip: { show: false } },
  ] : [];
  const al = opts.showAlarms ? [{ name: 'Alarm-flagged week', type: 'scatter', data: alarmPoints, symbolSize: 8, itemStyle: { color: '#9F1239', borderColor: theme.paper, borderWidth: 1 }, z: 12 }] : [];
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    grid: { left: 50, right: 18, top: 30, bottom: 40 },
    tooltip: { trigger: 'axis' },
    legend: { top: 0, left: 'center', itemWidth: 18, textStyle: { fontSize: 11, color: theme.ink[1] }, data: legendNames },
    xAxis: { type: 'category', data: w, axisLabel: { fontSize: 9, color: theme.ink[3], interval: Math.max(0, Math.floor(w.length / 12) - 1), rotate: -20 } },
    yAxis: { type: 'value', axisLabel: { fontSize: 9, color: theme.ink[3] }, splitLine: { show: false } },
    series: [
      ...ci,
      { name: thrName, type: 'line', symbol: 'none', data: s.threshold, lineStyle: { color: '#B45309', width: 1.3, type: 'dashed' }, itemStyle: { color: '#B45309' }, z: 4 },
      { name: 'Expected', type: 'line', symbol: 'none', smooth: true, data: s.predicted, lineStyle: { color: theme.navy['600'], width: 1.5, type: 'dashed' }, itemStyle: { color: theme.navy['600'] } },
      { name: 'Observed', type: 'line', symbol: 'none', smooth: true, data: s.observed, lineStyle: { color: '#1E293B', width: 2.2 }, itemStyle: { color: '#1E293B' }, z: 6, markArea: markAreaData.length ? { silent: true, itemStyle: { color: 'rgba(159,18,57,0.06)' }, data: markAreaData } : undefined },
      ...al,
    ],
  });
  return bindResize(chart);
}

// ── Choropleth (Ethiopia regions), click-to-select ─────────────────────
/** Piecewise interpolator over a ramp of hex stops (0..1 → rgb string). */
function rampInterp(stops: string[]): (t: number) => string {
  const hex = (c: string) => {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c.replace('#', ''));
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [148, 163, 184];
  };
  const rgb = stops.map(hex);
  return (t: number) => {
    const k = Math.max(0, Math.min(1, t)) * (rgb.length - 1);
    const i = Math.floor(k), f = k - i, a = rgb[i], b = rgb[Math.min(rgb.length - 1, i + 1)];
    return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)})`;
  };
}

/** Bounding box [minLng, minLat, maxLng, maxLat] of a GeoJSON feature, walking
 *  Polygon / MultiPolygon coordinate nests. null when the feature has no geometry. */
function featureBBox(f: any): [number, number, number, number] | null {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = (co: any) => {
    if (typeof co[0] === 'number') {
      if (co[0] < a) a = co[0]; if (co[0] > c) c = co[0];
      if (co[1] < b) b = co[1]; if (co[1] > d) d = co[1];
    } else for (const x of co) walk(x);
  };
  const g = f?.geometry; if (!g?.coordinates) return null;
  walk(g.coordinates);
  return isFinite(a) ? [a, b, c, d] : null;
}

// ── Quiet classed map style (opt-in) ────────────────────────────────────
/** Muted sequential teal for magnitudes such as incidence: one hue, light to
 *  dark, roughly even lightness steps (OKLab L 92, 82, 70, 58, 45) so low and
 *  high stay apart. Not a status scale: red and amber stay reserved for
 *  defined alert or shortage states. */
export const QUIET_SEQ = ['#D8E8E9', '#A9CBCE', '#77A8AE', '#4A8590', '#285E69'];
/** No-data state: a neutral grey with a fine diagonal hatch, never a ramp colour. */
export const NO_DATA_FILL = '#EEF0F2';
export const NO_DATA_HATCH = '#B8BFC8';

/** Class index of a value against ascending upper bounds: v < breaks[0] is
 *  class 0, v >= the last break is class breaks.length. null for no value. */
export function classIndex(v: number | null | undefined, breaks: number[]): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  let i = 0;
  while (i < breaks.length && v >= breaks[i]) i++;
  return i;
}

/** Colours for N classes: the given list when it has exactly N entries, else
 *  N evenly spaced samples of it (default QUIET_SEQ). */
export function classColors(n: number, colors: string[] = QUIET_SEQ): string[] {
  if (colors.length === n) return colors.slice();
  const f = rampInterp(colors);
  return Array.from({ length: n }, (_, i) => f(n === 1 ? 1 : i / (n - 1)));
}

/** Fill colour for a value, or the no-data fill when the value is missing. */
export function classColorFor(v: number | null | undefined, breaks: number[], colors?: string[]): string {
  const i = classIndex(v, breaks);
  return i == null ? NO_DATA_FILL : classColors(breaks.length + 1, colors)[i];
}

/** Range text per class in the data's own units, low to high, for example
 *  ["0 to 25", "25 to 50", "50 to 100", "100 to 200", "200 and above"]. */
export function classRangeLabels(breaks: number[], fmt: (v: number) => string = v => v.toLocaleString(), min = 0): string[] {
  const out: string[] = [];
  for (let i = 0; i <= breaks.length; i++) {
    if (i === 0) out.push(`${fmt(min)} to ${fmt(breaks[0])}`);
    else if (i === breaks.length) out.push(`${fmt(breaks[i - 1])} and above`);
    else out.push(`${fmt(breaks[i - 1])} to ${fmt(breaks[i])}`);
  }
  return out;
}

/** Numeric legend for a classed map: one swatch per class with its actual
 *  value range, plus a hatched "No data" item. HTML string; styles are the
 *  .cl-legend rules in styles/runtime.css. */
export function classLegendHtml(o: {
  breaks: number[]; colors?: string[]; fmt?: (v: number) => string; min?: number;
  /** Caption above the items, for example "Cases per 100,000". */
  title?: string;
  /** Show the No data item. Default true. */
  noData?: boolean;
  /** 'column' (default) lists high to low, top to bottom; 'row' lists low to high. */
  layout?: 'column' | 'row';
}): string {
  const n = o.breaks.length + 1;
  const cols = classColors(n, o.colors);
  const labels = classRangeLabels(o.breaks, o.fmt, o.min ?? 0);
  let idx = Array.from({ length: n }, (_, i) => i);
  if ((o.layout ?? 'column') === 'column') idx = idx.reverse();
  const items = idx.map(i =>
    `<span class="cl-legend-item"><span class="cl-swatch" style="background:${cols[i]}"></span>${escHtml(labels[i])}</span>`);
  if (o.noData !== false) items.push('<span class="cl-legend-item"><span class="cl-swatch cl-nodata"></span>No data</span>');
  return `<div class="cl-legend${o.layout === 'row' ? ' cl-row' : ''}">`
    + (o.title ? `<span class="cl-legend-cap">${escHtml(o.title)}</span>` : '')
    + items.join('') + '</div>';
}

/** rgba() of a hex or rgb() colour at alpha a. */
function withAlpha(c: string, a: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c);
  if (m) return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
  return c.replace('rgb(', 'rgba(').replace(')', `,${a})`);
}

export function choropleth(
  el: HTMLElement,
  opts: {
    valuesByRegion: Record<string, number>; fmt: (v: number) => string;
    selected?: string; onSelect: (region: string) => void; ramp?: string[];
    tooltip?: (region: string) => string;
    /** ADDITIVE — when set (an SPA region name), the map zooms to fill that
     *  region's bounding box and de-emphasizes the rest; the region is drawn at
     *  full colour. Unset (the default) → the full national map, byte-for-byte
     *  the prior behaviour, so every other consumer is unaffected. */
    focusRegion?: string;
    /** ADDITIVE — hide the built-in visualMap gradient legend (a consumer that
     *  draws its own legend, e.g. the redesigned dz-region-map sidebar). Default
     *  true keeps the legend for existing callers. */
    showScale?: boolean;
    /** ADDITIVE — render the merged context map (the profile's regions ON a faint
     *  band of real neighbouring land, over a soft-water backdrop). The view is
     *  framed deterministically via `boundingCoords` (Ethiopia's bbox, or the
     *  focus region's bbox, expanded by a margin) so surrounding land fills the
     *  wide/short host. Unset → the plain region map, unchanged for rm-map. */
    worldContext?: boolean;
    /** ADDITIVE — fixed pixel height for the map host. Default 440 preserves the
     *  prior (aspect-driven) behaviour for existing callers; a small value gives
     *  a genuinely short card (used with worldContext). */
    height?: number;
    /** OPT-IN (quiet map style). Ascending class upper bounds in the data's
     *  own units, for example [25, 50, 100, 200] per 100,000. Regions take the
     *  flat colour of their class at full strength (no softening), and the
     *  built-in scale becomes a numeric piecewise legend. Unset keeps the
     *  continuous max-relative ramp. */
    classBreaks?: number[];
    /** Class colours, low to high (default QUIET_SEQ, resampled to fit). */
    classColors?: string[];
    /** OPT-IN backdrop. 'neutral': light grey surrounding land on a near-white
     *  ground; 'none': no surrounding land and no backdrop. Unset keeps the
     *  current graticule or earth-and-water look. */
    basemap?: 'neutral' | 'none';
    /** OPT-IN no-data state. A region without a value gets a neutral grey
     *  ('grey') or grey with a diagonal hatch ('hatch') instead of the lowest
     *  ramp colour. Unset keeps the prior behaviour (missing drawn as 0). */
    noData?: 'hatch' | 'grey';
    /** OPT-IN selection style. 'outline': the selected region keeps its fill
     *  and gets a thin dark outline. Unset keeps the full-colour fill plus a
     *  heavy border. */
    selectStyle?: 'outline';
  },
  theme: Theme, geo: any,
): () => void {
  const H = opts.height ?? 440;
  // worldContext: fill the mount (the grid stretches the map cell to the sidebar's
  // height → the map is exactly as short as the compact sidebar, no letterbox gap).
  // Otherwise a fixed pixel height (bindAspect grows it from width, prior behaviour).
  const host = document.createElement('div');
  host.className = opts.basemap === 'neutral' ? 'map-neutral' : opts.basemap === 'none' ? 'map-plain' : opts.worldContext ? 'map-earth' : 'map-graticule'; host.style.width = '100%'; host.style.height = opts.worldContext ? '100%' : `${H}px`; host.style.position = 'relative'; el.appendChild(host);
  const chart = echarts.init(host);
  const vals = opts.valuesByRegion;
  // A custom ramp (e.g. diseaseBurden, supplyStress) overrides the default amber scale.
  const interp = opts.ramp && opts.ramp.length ? rampInterp(opts.ramp) : theme.amber;
  let max = 0; for (const k in vals) if (vals[k] > max) max = vals[k];
  const classed = Array.isArray(opts.classBreaks) && opts.classBreaks.length > 0;
  const classCols = classed ? classColors(opts.classBreaks!.length + 1, opts.classColors) : [];
  const valFor = (spaOrGeoName: string): number | null => {
    const key = Object.keys(vals).find(r => normRegion(r) === normRegion(spaOrGeoName));
    const v = key != null ? vals[key] : null;
    // Opt-in no-data state keeps a missing value missing; the default path
    // still draws it as 0 (unchanged for existing callers).
    if (opts.noData) return v != null && Number.isFinite(v) ? v : null;
    return v != null ? v : 0;
  };
  // The interactive/colourable features are the Ethiopia regions only; in the
  // worldContext merged map the `__ctx` land features are backdrop, never data.
  const isCtx = (n: any): boolean => !!opts.worldContext && typeof n === 'string' && n.indexOf('ctx-') === 0;
  const regionFeatures = geo.features.filter((f: any) => !f.properties.__ctx);

  // National bbox over the Ethiopia features (drives both the focus-zoom clamp
  // and the worldContext framing). Over the region features only, so the surrounding
  // world land never inflates the "national" extent.
  let na = Infinity, nb = Infinity, nc = -Infinity, nd = -Infinity;
  for (const f of regionFeatures) { const bb = featureBBox(f); if (bb) { na = Math.min(na, bb[0]); nb = Math.min(nb, bb[1]); nc = Math.max(nc, bb[2]); nd = Math.max(nd, bb[3]); } }

  // Region focus (Task 1): frame the selected region's bbox + de-emphasize the rest.
  const focusName = opts.focusRegion ? geoNameFor(geo, opts.focusRegion) : null;
  const focusFeat = focusName ? regionFeatures.find((f: any) => normRegion(f.properties.name) === normRegion(focusName)) : null;
  const rb = focusFeat ? featureBBox(focusFeat) : null;

  // Non-worldContext path: center + zoom (byte-for-byte the prior behaviour).
  let focusCenter: [number, number] | undefined;
  let focusZoom: number | undefined;
  if (focusName && rb && isFinite(na)) {
    focusCenter = [(rb[0] + rb[2]) / 2, (rb[1] + rb[3]) / 2];
    const rw = Math.max(1e-6, rb[2] - rb[0]), rh = Math.max(1e-6, rb[3] - rb[1]);
    // 0.82 leaves a little breathing room; clamp so a tiny region (Dire Dawa/
    // Harari) doesn't over-zoom past the map's detail.
    focusZoom = Math.max(1.4, Math.min(11, 0.82 * Math.min((nc - na) / rw, (nd - nb) / rh)));
  }
  const zMax = focusZoom ? 12 : 6;

  // worldContext path: deterministic framing via boundingCoords ([[left,top],
  // [right,bottom]] = [[minLng,maxLat],[maxLng,minLat]]). The surrounding land
  // beyond this box is still drawn — it fills whatever letterbox the wide/short
  // host leaves — so the box only needs a comfortable margin around Ethiopia.
  let boundingCoords: number[][] | undefined;
  if (opts.worldContext) {
    if (rb) {
      // Focus a region — a tight margin keeps the region-adaptive zoom, still on land.
      const mx = Math.max(0.5, (rb[2] - rb[0]) * 0.32), my = Math.max(0.5, (rb[3] - rb[1]) * 0.32);
      boundingCoords = [[rb[0] - mx, rb[3] + my], [rb[2] + mx, rb[1] - my]];
    } else if (isFinite(na)) {
      // National — a TIGHT box around Ethiopia so the country reads large (the
      // box is always fully fit, so a smaller margin never clips Ethiopia — it
      // just zooms in). The LON letterbox the wide host leaves is filled
      // automatically by neighbouring land; a slim LAT margin keeps a thin band
      // of sea/land above and below.
      const mx = (nc - na) * 0.02 + 0.12, my = (nd - nb) * 0.02 + 0.15;
      boundingCoords = [[na - mx, nd + my], [nc + mx, nb - my]];
    }
  }
  // Soften fills ~30% (alpha over the off-white host) so the map reads gentler; full colour on hover.
  const soft = (c: string) => c.replace('rgb(', 'rgba(').replace(')', ',0.72)');
  const faded = (c: string) => c.replace('rgb(', 'rgba(').replace(')', ',0.16)');
  // Faint surrounding land (parchment on water) — backdrop only: no data, no
  // label, no hover/select, and silent so it never intercepts a region's events.
  const CTX_FILL = opts.basemap === 'neutral' ? '#E9EBEE' : opts.basemap === 'none' ? 'rgba(0,0,0,0)' : 'rgba(223, 213, 190, 0.55)';
  const CTX_LINE = opts.basemap === 'neutral' ? '#D5D9DE' : opts.basemap === 'none' ? 'rgba(0,0,0,0)' : 'rgba(180, 167, 138, 0.5)';
  const outline = opts.selectStyle === 'outline';
  const noDataStyle = opts.noData === 'hatch'
    ? { areaColor: NO_DATA_FILL, decal: { symbol: 'rect', symbolSize: 1, dashArrayX: [1, 0], dashArrayY: [1, 4], rotation: -Math.PI / 4, color: NO_DATA_HATCH } }
    : { areaColor: NO_DATA_FILL };
  const seriesData = geo.features.map((f: any) => {
    const name = f.properties.name;
    if (f.properties.__ctx) {
      return {
        name, value: 0, silent: true,
        itemStyle: { areaColor: CTX_FILL, borderColor: CTX_LINE, borderWidth: 0.5 },
        emphasis: { disabled: true }, select: { disabled: true }, label: { show: false },
      };
    }
    const value = valFor(name);
    const isFocus = !focusName || normRegion(name) === normRegion(focusName);
    if (value == null || classed || outline) {
      // Opt-in quiet path: flat class (or ramp) colour at full strength, a
      // distinct no-data state, and an outline-only selection when asked.
      const fill = value == null ? NO_DATA_FILL
        : classed ? classCols[classIndex(value, opts.classBreaks!)!]
        : interp(max > 0 ? value / max : 0);
      const base = value == null ? noDataStyle : { areaColor: fill };
      const restFill = isFocus ? base : { ...base, areaColor: withAlpha(base.areaColor, 0.35) };
      return {
        name, value,
        itemStyle: { ...restFill, borderColor: '#fff', borderWidth: 0.8 },
        // Labels keep the text ink in every state (the echarts default turns a
        // selected label dark red).
        emphasis: { itemStyle: { ...base, borderColor: theme.ink[2], borderWidth: 1 }, label: { show: true, color: theme.ink[0] } },
        select: outline
          ? { itemStyle: { ...base, borderColor: theme.ink[0], borderWidth: 1.5 }, label: { show: true, color: theme.ink[0] } }
          : { itemStyle: { ...base, borderColor: '#111827', borderWidth: 2.5 }, label: { show: true, color: theme.ink[0] } },
      };
    }
    const col = interp(max > 0 ? value / max : 0);
    return {
      name, value,
      itemStyle: { areaColor: isFocus ? soft(col) : faded(col), borderColor: '#fff', borderWidth: 0.8, opacity: isFocus ? 1 : 0.85 },
      emphasis: { itemStyle: { areaColor: col, borderColor: '#334155', borderWidth: 1.6 }, label: { show: true } },
      select: { itemStyle: { areaColor: col, borderColor: '#111827', borderWidth: 2.5 }, label: { show: true } },
    };
  });
  chart.setOption({
    textStyle: { fontFamily: theme.fontSans },
    tooltip: opts.tooltip
      ? { trigger: 'item', backgroundColor: '#fff', borderColor: theme.line, textStyle: { color: theme.ink[1], fontSize: 11 }, formatter: (p: any) => (isCtx(p.name) ? '' : opts.tooltip!(p.name)) }
      : { show: false },
    visualMap: classed
      ? {
          show: opts.showScale !== false, type: 'piecewise', seriesIndex: -1, orient: 'vertical', right: 8, bottom: 18,
          itemWidth: 12, itemHeight: 9, itemGap: 4, textStyle: { fontSize: 10, color: theme.ink[2] },
          pieces: classRangeLabels(opts.classBreaks!, opts.fmt).map((label, i) => ({ value: i, label, color: classCols[i] })).reverse()
            .concat(opts.noData ? [{ value: -1, label: 'No data', color: NO_DATA_FILL }] : []),
        }
      : { show: opts.showScale !== false, type: 'continuous', min: 0, max: Math.max(1, max), calculable: false, orient: 'vertical', right: 8, bottom: 18, itemWidth: 9, itemHeight: 110, textStyle: { fontSize: 10, color: theme.ink[2] }, inRange: { color: [interp(0), interp(0.5), interp(1)] }, seriesIndex: -1, text: [opts.fmt(Math.max(1, max)), opts.fmt(0)] },
    series: [{
      // roam:'move' = drag-to-pan only. Scroll-wheel zoom is intentionally OFF so scrolling the
      // PAGE over the map never hijacks into a zoom; deliberate zoom is via the +/− buttons below.
      type: 'map', map: opts.worldContext ? REGION_CTX_MAP : REGION_MAP, roam: 'move', aspectScale: 0.85,
      // worldContext frames deterministically via boundingCoords; otherwise center+zoom.
      ...(opts.worldContext
        ? { zoom: 1, ...(boundingCoords ? { boundingCoords } : {}), scaleLimit: { min: 1, max: 8 } }
        : { zoom: focusZoom ?? 1, ...(focusCenter ? { center: focusCenter } : {}), scaleLimit: { min: 1, max: zMax } }),
      layoutCenter: ['50%', '50%'], layoutSize: '100%',
      label: { show: true, fontSize: 9, color: theme.ink[1], textBorderColor: '#fff', textBorderWidth: 2.5 },
      // worldContext packs Ethiopia into a compact host — drop colliding labels so
      // the map reads cleanly (labels still appear on hover/select). rm-map keeps
      // its always-on labels (no labelLayout) so its look is unchanged.
      ...(opts.worldContext ? { labelLayout: { hideOverlap: true } } : {}),
      selectedMode: 'single', data: seriesData,
    }],
  });

  // Deliberate zoom controls (no scroll-hijack). Seed from the focus zoom so the
  // +/− buttons step from where the region-focus put the view.
  let zoom = focusZoom ?? 1;
  const zc = document.createElement('div');
  zc.style.cssText = 'position:absolute;top:8px;left:8px;display:flex;flex-direction:column;gap:4px;z-index:5';
  const mkBtn = (label: string) => {
    const b = document.createElement('button');
    b.textContent = label; b.type = 'button';
    b.style.cssText = `width:26px;height:26px;border:1px solid ${theme.line};background:${theme.paper};color:${theme.ink[1]};border-radius:6px;font-size:15px;line-height:1;cursor:pointer;box-shadow:0 1px 2px rgba(15,23,42,.06)`;
    return b;
  };
  const zin = mkBtn('+'), zout = mkBtn('−');
  const applyZoom = (z: number) => { zoom = Math.max(1, Math.min(zMax, z)); chart.setOption({ series: [{ zoom }] }); };
  zin.onclick = () => applyZoom(zoom * 1.4);
  zout.onclick = () => applyZoom(zoom / 1.4);
  zc.appendChild(zin); zc.appendChild(zout); host.appendChild(zc);
  const allNames = regionFeatures.map((f: any) => f.properties.name);
  const selectByName = (region: string) => {
    chart.dispatchAction({ type: 'unselect', seriesIndex: 0, name: allNames });
    chart.dispatchAction({ type: 'select', seriesIndex: 0, name: geoNameFor(geo, region) });
  };
  let top: string | null = null, topV = -Infinity;
  for (const r in vals) { if (vals[r] > topV) { topV = vals[r]; top = r; } }
  const initSel = opts.selected || top;
  if (initSel) { selectByName(initSel); opts.onSelect(initSel); }
  chart.on('click', (p: any) => {
    if (!p || !p.name || isCtx(p.name)) return;              // context land is not selectable
    const reg = Object.keys(vals).find(r => normRegion(r) === normRegion(p.name)) || p.name;
    selectByName(reg); opts.onSelect(reg);
  });
  // worldContext: the host fills the map cell (100%), which the grid stretches to
  // the compact sidebar's height — just keep the chart sized to its host on resize.
  if (opts.worldContext) {
    const onResize = () => chart.resize();
    // The grid stretches the map cell to the sidebar height a frame after mount —
    // resize once that geometry has settled so the map fills without a gap.
    requestAnimationFrame(() => { chart.resize(); requestAnimationFrame(onResize); });
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | undefined;
    try { ro = new ResizeObserver(() => chart.resize()); ro.observe(el); } catch { /* window resize covers it */ }
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); chart.dispose(); };
  }
  // Otherwise grow the map to fill its (tall) card: height driven from measured
  // width. Max clamp is generous (was 560) so a reflow='ratio' card that absorbed
  // a scope-hidden neighbour's tracks gets a map that follows the card's growth
  // instead of stranding blank space (rm-map is the remaining reflow='ratio' map).
  return bindAspect(el, host, chart, 0.72, 380, 920);
}

// ── Sparkline (tiny inline-SVG trend line) ─────────────────────────────
/** A compact trend line for stat cards. Pure SVG string, theme-coloured. */
export function sparklineSvg(values: number[], theme: Theme, opts: { color?: string; w?: number; h?: number } = {}): string {
  const w = opts.w ?? 116, h = opts.h ?? 34, pad = 3;
  if (!values || values.length < 2) return '';
  const min = Math.min(...values), max = Math.max(...values), span = (max - min) || 1;
  const stepX = (w - pad * 2) / (values.length - 1);
  const pts = values.map((v, i) => [pad + i * stepX, pad + (h - pad * 2) * (1 - (v - min) / span)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const area = `M${pad},${h - pad} ` + pts.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') + ` L${(w - pad).toFixed(1)},${h - pad} Z`;
  const color = opts.color ?? theme.navy['500'];
  const last = pts[pts.length - 1];
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">
    <path d="${area}" fill="${color}" opacity="0.08"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.2" fill="${color}"/>
  </svg>`;
}

// ── Stat card body (value + delta + target + sparkline) ────────────────
export interface StatCardSpec {
  value: string;            // pre-formatted, e.g. "86%" / "124"
  subtitle?: string;        // small descriptor under the card title
  note?: string;            // footer target line, e.g. "Target ≥ 85%"
  delta?: string;           // e.g. "▲ 4 pp vs last month"
  deltaGood?: boolean;      // colour delta good vs alert (SEMANTIC, not arrow-based)
  spark?: number[];
  sparkColor?: string;
  /** Optional flexible HTML block between note and delta (e.g. a compact list)
   *  — occupies the stretch zone so the fixed rows still align across cards. */
  body?: string;
}
/** Renders a stat-card BODY into `el` (the card title/chrome is drawn by the host).
 *  Reference-golden layout: subtitle wraps naturally (goldens show 2-line
 *  descriptors), value(+spark) row, target note, optional body block, ▲/▼ delta
 *  pinned to the card bottom — note/delta rows render only when present. */
export function statCard(el: HTMLElement, s: StatCardSpec, theme: Theme): () => void {
  const deltaColor = s.delta ? (s.deltaGood === false ? theme.status.alert : theme.status.good) : '';
  el.innerHTML = `
    <div style="display:flex;flex-direction:column;height:100%;gap:.3rem">
      ${s.subtitle ? `<div style="font-size:.76rem;color:${theme.ink[2]};line-height:1.35">${s.subtitle}</div>` : ''}
      <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:.6rem;margin-top:.25rem">
        <div style="font-size:1.95rem;font-weight:800;letter-spacing:-.025em;color:${theme.ink[0]};font-variant-numeric:tabular-nums;line-height:1">${s.value}</div>
        ${s.spark ? `<div style="flex-shrink:0">${sparklineSvg(s.spark, theme, { color: s.sparkColor })}</div>` : ''}
      </div>
      ${s.note ? `<div style="font-size:.72rem;color:${theme.ink[3]}">${s.note}</div>` : ''}
      ${s.body ? `<div style="flex:1;min-height:0;margin-top:.3rem">${s.body}</div>` : ''}
      ${s.delta ? `<div style="margin-top:auto;padding-top:.5rem;font-size:.76rem;font-weight:600;color:${deltaColor}">${s.delta}</div>` : ''}
    </div>`;
  return () => {};
}
