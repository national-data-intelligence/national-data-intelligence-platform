/**
 * Reported incidence in covered woredas, by region (Disease, Risks and context).
 * Burden next to response capacity: toggle Incidence / Response stock / IDSR
 * reporting. The measures stay separate (no blended index).
 * Rendered at admin-1 REGION level; a SINGLE-region scope drills to that region's woredas.
 *
 * Incidence = cases in a window of complete weeks ending at the last complete
 * week (page period, default 4 weeks) per 100,000 people of the woredas that
 * report into IDSR, not the whole region (the feed covers 1 to 6 woredas per
 * region). The subtitle names that denominator. Colours are fixed numeric
 * classes (written below, scaled to the window length), on the quiet map
 * style: neutral basemap, one muted hue, hatched No data (a region without a
 * value is never drawn as low), selected region outlined.
 *
 * LAYOUT:
 *   header  - measure, denominator and window + metric toggle
 *   LEFT    - choropleth with the numeric class legend in its own column
 *   RIGHT   - selected region (incidence, cases and CFR in the last complete
 *             week, weekly sparkline) and the ranked list (Top 5 regions, or the
 *             region's woredas in a single-region scope)
 *   BOTTOM  - highest, median of the regional rates shown (unweighted) beside
 *             the rate over all covered woredas, and the last complete week
 *
 * REGION ADAPTATION: the map always loads the national dataset (geography 'all';
 * OPA still row-filters to the caller's scope); a single region in scope zooms
 * the map and pivots the list and summary to that region's woredas.
 *
 * DATA CONTRACT (dz-region-map fetcher), one row per region:
 *   region . burden_incidence_100k . readiness_pct . reliability_pct (IDSR reports
 *   received of expected, same window) . reports_received . reports_expected .
 *   cases_7d / cfr_pct (last complete week) . covered_woredas . covered_population .
 *   covered_woredas_total . covered_population_total . covered_incidence_100k .
 *   data_through . window_start . window_end . stock_month
 * ?spark=1  the scoped region's weekly {week, cases} series, complete weeks.
 * ?woreda=1 one row per WOREDA in the scoped region.
 * reactsTo: geography, programme, period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { choropleth, sparklineSvg, classColorFor, classIndex, classRangeLabels, classLegendHtml } from '../_shared/charts';
import { loadRegionContextGeo } from '../_shared/geo';
import { regionName } from '../_shared/reference';
import { NA, numOrNull, fmtCount, fmtNum } from '../_shared/format';
import { PROGRAMMES } from '../_shared/reference';

type Metric = 'burden' | 'readiness' | 'reliability';
const META: Record<Metric, { col: string; label: string; icon: string; higherWorse: boolean; fmt: (v: number) => string; unit: string }> = {
  burden:      { col: 'burden_incidence_100k', label: 'Incidence',      icon: 'i-chart-bar',    higherWorse: true,  fmt: v => `${Math.round(v)}`,  unit: 'per 100,000' },
  readiness:   { col: 'readiness_pct',         label: 'Response stock', icon: 'i-shield-check', higherWorse: false, fmt: v => `${Math.round(v)}%`, unit: '%' },
  reliability: { col: 'reliability_pct',       label: 'IDSR reporting', icon: 'i-check-circle', higherWorse: false, fmt: v => `${Math.round(v)}%`, unit: '%' },
};

// Fixed class breaks (decided once, written here; DZ-10). Incidence: cases per
// 100,000 in 4 weeks, 0-25 / 25-50 / 50-100 / 100-200 / 200 and above, scaled
// by the window length so a 12-week window keeps the same weekly rates per
// class. Percent measures (response stock, IDSR reporting): under 50, 50-70,
// 70-80, 80-90, 90 and above.
const BURDEN_BREAKS_4W = [25, 50, 100, 200];
const PCT_BREAKS = [50, 70, 80, 90];


const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
/** hex OR rgb()/rgba() → rgba tint (badge / bar backgrounds that must follow the
 *  palette). theme.amber returns rgb() strings, so both forms must be handled:
 *  a hex-only parse left amber tints opaque (invisible badge text). */
const tint = (c: string, a: number): string => {
  const h = /^#?([0-9a-f]{6})$/i.exec(c);
  if (h) { const n = parseInt(h[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; }
  const r = /rgba?\(([^)]+)\)/i.exec(c);
  if (r) { const [rr, gg, bb] = r[1].split(',').map(x => parseInt(x.trim(), 10) || 0); return `rgba(${rr},${gg},${bb},${a})`; }
  return c;
};
/** "2026-06-02" (or a Date) to "2 Jun 2026" / "2 Jun" (short), the page's date style. */
const fmtDate = (v: any, short = false): string => {
  const d = new Date(String(v).length <= 10 ? String(v) + 'T00:00:00' : String(v));
  if (isNaN(d.getTime())) return String(v ?? NA);
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return short ? `${d.getDate()} ${mo}` : `${d.getDate()} ${mo} ${d.getFullYear()}`;
};
/** "2026-06" → "Jun 2026". */
const fmtMonth = (v: any): string => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  return m ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1]} ${m[1]}` : String(v ?? '');
};
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b); const n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
};

const def: WidgetDef = {
  id: 'dz-region-map',
  reactsTo: ['geography', 'programme', 'period'],
  // NOTE: intentionally NOT reflow:'ratio'. The map host is a FIXED (short) height
  // (worldContext) so a scope reflow must not scale the card taller; the card
  // stays compact regardless of span. Region adaptation is via boundingCoords,
  // independent of reflow.
  render(ctx: WidgetCtx) {
    const t = ctx.theme;
    let metric: Metric = 'burden';
    let chartCleanup: (() => void) | undefined;
    let rows: any[] = [];
    let rowsByName: Record<string, any> = {};
    let idByName: Record<string, string> = {};
    let woredaRows: any[] = [];       // single-region drill-down (burden per woreda)
    let dataThrough: any = null;
    let geo: any = null;
    let selectedName: string | null = null;
    let lastSparkRegion: string | null = null;

    // The global region filter drives the map focus + initial selection.
    const focusId = ctx.filters.geography;
    const focusName = focusId && focusId !== 'all' ? regionName(String(focusId)) : null;
    // The single region actually in scope (a picked region OR an OPA role-cap to
    // one region). Resolved after the national fetch (rows may collapse to 1).
    let soleName: string | null = focusName;
    let soleId: string | null = focusName ? String(focusId) : null;

    // Window length in weeks (from the data), for the incidence classes.
    let windowWeeks = 4;
    const breaksFor = (m: Metric): number[] =>
      m === 'burden' ? BURDEN_BREAKS_4W.map(b => Math.round(b * windowWeeks / 4)) : PCT_BREAKS;
    const classOf = (m: Metric, v: number | null): string => {
      const i = classIndex(v, breaksFor(m));
      if (i === null) return NA;
      const lbl = classRangeLabels(breaksFor(m))[i];
      return m === 'burden' ? lbl : `${lbl}%`;
    };

    ctx.el.innerHTML = `
      <style>
        .dzm{display:flex;flex-direction:column;height:100%;gap:.5rem;font-family:${t.fontSans}}
        .dzm-head{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
        .dzm-sub{font-size:.78rem;color:${t.ink[2]};line-height:1.28;max-width:56ch}
        .dzm-seg .ico{margin-right:.32rem}
        /* the map takes most of the width and is taller; the panel stays readable */
        .dzm-main{display:grid;grid-template-columns:minmax(0,1.2fr) 360px;gap:.7rem;flex:1;min-height:452px}
        .dzm-mapcol{display:flex;align-items:center;gap:.5rem;min-width:0}
        .dzm-mapwrap{position:relative;flex:1;min-width:0;align-self:stretch;min-height:440px;border-radius:16px;overflow:hidden;background:${t.paper};box-shadow:0 2px 10px rgba(15,23,42,.07),0 0 0 1px rgba(15,23,42,.04)}
        .dz-map-mount{width:100%;height:100%;min-height:440px}
        /* vertical metric legend in its own column beside the map, so it never covers a region */
        .dzm-maplegend{flex-shrink:0;display:flex;flex-direction:column;align-items:flex-start;padding:.46rem .3rem .4rem}
        .dzm-side{display:flex;flex-direction:column;gap:.5rem;min-width:0}
        .dzm-card{border-radius:13px;background:${t.paper};padding:.56rem .68rem;box-shadow:0 1px 4px rgba(15,23,42,.06),0 0 0 1px rgba(15,23,42,.035)}
        .dzm-sel{display:flex;flex-direction:column}
        .dzm-eyebrow{font-size:.59rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:${t.ink[3]};margin-bottom:.3rem}
        .dzm-sel-top{display:flex;align-items:center;justify-content:space-between;gap:.5rem}
        .dzm-sel-name{display:flex;align-items:center;gap:.36rem;font-size:.95rem;font-weight:700;color:${t.ink[0]};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dzm-sel-name .ico{color:${t.status.alert}}
        .dzm-badge{flex-shrink:0;font-size:.64rem;font-weight:600;padding:.14rem .48rem;border-radius:999px;white-space:nowrap}
        .dzm-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:.4rem;margin-top:.5rem;text-align:center}
        .dzm-stat .k{font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:${t.ink[3]}}
        .dzm-stat .v{font-size:.98rem;font-weight:700;color:${t.ink[0]};font-variant-numeric:tabular-nums;line-height:1.2;margin-top:.05rem}
        /* calmer sparkline: spacing instead of a divider line (declutter, ask #1) */
        .dzm-spark{margin-top:.5rem}
        .dzm-spark-svg{line-height:0}
        .dzm-spark-cap{display:flex;align-items:center;justify-content:space-between;font-size:.6rem;color:${t.ink[3]};margin-top:.1rem}
        .dzm-top5{flex:1;display:flex;flex-direction:column;min-height:0}
        .dzm-top5-hd{font-size:.73rem;font-weight:600;color:${t.ink[1]};margin-bottom:.36rem;display:flex;align-items:center;justify-content:space-between;gap:.4rem}
        .dzm-top5-hd .u{font-size:.6rem;font-weight:500;color:${t.ink[3]};white-space:nowrap}
        .dzm-top5-list{display:flex;flex-direction:column;gap:.16rem;flex:1;justify-content:center}
        .dzm-row{display:grid;grid-template-columns:120px 1fr 40px;align-items:center;gap:.5rem;padding:.05rem .28rem;border-radius:6px;font-size:.73rem;line-height:1.15}
        .dzm-row.sel{background:${tint(t.status.alert, 0.08)}}
        .dzm-row .n{color:${t.ink[1]};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dzm-row.sel .n{color:${t.status.alert};font-weight:600}
        .dzm-row .track{height:7px;border-radius:5px;background:${t.navy['50']};overflow:hidden}
        .dzm-row .track > span{display:block;height:100%;border-radius:5px}
        .dzm-row .val{text-align:right;font-weight:700;color:${t.ink[0]};font-variant-numeric:tabular-nums}
        /* summary strip: softer dividers, more breathing room (declutter, ask #1) */
        .dzm-summary{display:grid;grid-template-columns:repeat(3,1fr);gap:0;border-radius:13px;background:${t.paper};box-shadow:0 1px 4px rgba(15,23,42,.06),0 0 0 1px rgba(15,23,42,.035)}
        .dzm-sumcell{display:flex;align-items:center;gap:.55rem;padding:.42rem .74rem}
        .dzm-sumcell + .dzm-sumcell{box-shadow:inset 1px 0 0 ${tint(t.ink[4], 0.12)}}
        .dzm-sumchip{width:28px;height:28px;border-radius:8px;display:inline-grid;place-items:center;flex-shrink:0}
        .dzm-sumchip .ico{width:.95rem;height:.95rem}
        .dzm-sumcell .l{font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:${t.ink[3]}}
        .dzm-sumcell .m{font-size:.88rem;font-weight:700;color:${t.ink[0]};display:flex;align-items:center;gap:.36rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dzm-sumcell .s{font-size:.6rem;color:${t.ink[3]}}
        .dzm-sumbadge{font-size:.6rem;font-weight:600;padding:.06rem .4rem;border-radius:999px;flex-shrink:0}
        @media (max-width:960px){.dzm-main{grid-template-columns:1fr}.dzm-summary{grid-template-columns:1fr}.dzm-sumcell + .dzm-sumcell{box-shadow:inset 0 1px 0 ${tint(t.ink[4], 0.12)}}}
      </style>
      <div class="dzm">
        <div class="dzm-head">
          <div class="dzm-sub"></div>
          <div class="seg dzm-seg">
            <button data-metric="burden" class="active"><svg class="ico ico-sm"><use href="#i-chart-bar"/></svg>Incidence</button>
            <button data-metric="readiness"><svg class="ico ico-sm"><use href="#i-shield-check"/></svg>Response stock</button>
            <button data-metric="reliability"><svg class="ico ico-sm"><use href="#i-check-circle"/></svg>IDSR reporting</button>
          </div>
        </div>
        <div class="dzm-main">
          <div class="dzm-mapcol">
            <div class="dzm-maplegend"></div>
            <div class="dzm-mapwrap">
              <div class="dz-map-mount"></div>
            </div>
          </div>
          <div class="dzm-side">
            <div class="dzm-card dzm-sel">
              <div class="dzm-eyebrow">Selected region</div>
              <div class="dzm-sel-top">
                <span class="dzm-sel-name"><span class="dzm-sel-nm">${NA}</span></span>
                <span class="dzm-badge dzm-sel-badge"></span>
              </div>
              <div class="dzm-stats">
                <div class="dzm-stat"><div class="k">Incidence per 100,000</div><div class="v dzm-s-inc">${NA}</div></div>
                <div class="dzm-stat"><div class="k">Cases, last complete week</div><div class="v dzm-s-cases">${NA}</div></div>
                <div class="dzm-stat"><div class="k">CFR, last complete week</div><div class="v dzm-s-cfr">${NA}</div></div>
              </div>
              <div class="dzm-cov" style="font-size:.62rem;color:${t.ink[3]};margin-top:.35rem;text-align:center"></div>
              <div class="dzm-spark"><div class="dzm-spark-svg"></div><div class="dzm-spark-cap"></div></div>
            </div>
            <div class="dzm-card dzm-top5">
              <div class="dzm-top5-hd"><span class="dzm-top5-lbl">Top 5</span><span class="u dzm-top5-unit"></span></div>
              <div class="dzm-top5-list"></div>
            </div>
          </div>
        </div>
        <div class="dzm-summary">
          <div class="dzm-sumcell dzm-sum-high"></div>
          <div class="dzm-sumcell dzm-sum-median"></div>
          <div class="dzm-sumcell dzm-sum-fresh"></div>
        </div>
      </div>`;

    const q = <T extends HTMLElement>(sel: string) => ctx.el.querySelector(sel) as T;
    const mapMount = q<HTMLElement>('.dz-map-mount');

    // ── Selected-region card ────────────────────────────────────────────
    const updateSelected = () => {
      const nm = q<HTMLElement>('.dzm-sel-nm');
      const badge = q<HTMLElement>('.dzm-sel-badge');
      if (!selectedName) { nm.textContent = NA; badge.style.display = 'none'; return; }
      nm.textContent = selectedName;
      const r = rowsByName[selectedName];
      const m = META[metric];
      const v = numOrNull(r?.[m.col]);
      // The badge names the value's fixed class; a region without the value gets none.
      if (v === null) { badge.style.display = 'none'; }
      else {
        badge.style.display = '';
        badge.style.background = tint(classColorFor(v, breaksFor(metric)), 0.35);
        badge.style.color = t.ink[0];
        badge.textContent = `${m.label} ${classOf(metric, v)}`;
      }
      q<HTMLElement>('.dzm-s-inc').textContent = fmtNum(r?.burden_incidence_100k, 1);
      q<HTMLElement>('.dzm-s-cases').textContent = fmtCount(r?.cases_7d);
      q<HTMLElement>('.dzm-s-cfr').textContent = numOrNull(r?.cfr_pct) === null ? NA : `${fmtNum(r?.cfr_pct, 1)}%`;
      q<HTMLElement>('.dzm-cov').textContent = r && numOrNull(r.covered_woredas) !== null
        ? `${fmtCount(r.covered_woredas)} IDSR woredas, ${fmtCount(r.covered_population)} people` : '';
    };

    // ── Weekly-case sparkline (REAL series via ?spark=1) ────────────────
    const loadSpark = async (name: string | null) => {
      if (!name || name === lastSparkRegion) return;
      lastSparkRegion = name;
      const svgHost = q<HTMLElement>('.dzm-spark-svg');
      const cap = q<HTMLElement>('.dzm-spark-cap');
      const id = idByName[name];
      if (!id) { svgHost.innerHTML = ''; cap.textContent = ''; return; }
      const series = await ctx.fetchData({ geography: id, spark: '1' });
      if (name !== lastSparkRegion) return;                 // a newer selection won the race
      const pts = (series || []).slice(-10);
      const nums = pts.map((p: any) => numOrNull(p.cases)).filter((x: number | null): x is number => x !== null);
      if (nums.length < 2) { svgHost.innerHTML = ''; cap.innerHTML = `<span style="color:${t.ink[4]}">Weekly series unavailable</span>`; return; }
      svgHost.innerHTML = sparklineSvg(nums, t, { color: t.status.alert, w: 300, h: 26 });
      const peak = Math.max(...nums);
      cap.innerHTML = `<span>Weeks of ${esc(fmtDate((pts[0] as any).week, true))} to ${esc(fmtDate((pts[pts.length - 1] as any).week, true))}</span><span>peak ${peak.toLocaleString()} cases a week</span>`;
    };

    const selectRegion = (name: string) => {
      selectedName = name;
      updateSelected();
      // highlight the matching ranked row (regions view only; woreda rows carry no region id)
      ctx.el.querySelectorAll<HTMLElement>('.dzm-row').forEach(el => el.classList.toggle('sel', el.dataset.region === name));
      loadSpark(name);
    };

    // ── Metric-dependent parts: map, ranked list, legend, summary ───────
    const renderMetricParts = () => {
      const m = META[metric];
      const breaks = breaksFor(metric);
      // Regions without the value are left out of the classes, ranking and median.
      const present = rows.filter(r => numOrNull(r[m.col]) !== null);
      const valuesByRegion: Record<string, number> = {};
      for (const r of present) valuesByRegion[regionName(String(r.region))] = Number(r[m.col]);
      const vals = present.map(r => Number(r[m.col]));
      const single = !!soleName;
      const useWoreda = single && woredaRows.length > 0;
      const mapFocus = focusName || (single ? soleName : undefined) || undefined;
      const first = rows[0] ?? {};
      const win = `${windowWeeks} week${windowWeeks === 1 ? '' : 's'} to ${esc(fmtDate(first.window_end))}`;

      // MAP: national geometry; zoom and focus when a single region is in scope.
      if (chartCleanup) { chartCleanup(); chartCleanup = undefined; }
      mapMount.innerHTML = '';
      const tooltip = (name: string) => {
        const r = rowsByName[name];
        if (!r) return `<b>${esc(name)}</b><br/>No data`;
        const stock = numOrNull(r.readiness_pct);
        return `<b>${esc(name)}</b><br/>Incidence ${fmtNum(r.burden_incidence_100k, 1)} per 100,000, ${win}`
          + `<br/>${fmtCount(r.covered_woredas)} covered woredas, ${fmtCount(r.covered_population)} people`
          + `<br/>Response stock ${stock === null ? NA : `${Math.round(stock)}%`}; IDSR reports ${fmtCount(r.reports_received)} of ${fmtCount(r.reports_expected)}`;
      };
      chartCleanup = choropleth(mapMount, {
        valuesByRegion, fmt: m.fmt, onSelect: selectRegion, tooltip,
        showScale: false,                                     // the legend is drawn beside the map
        worldContext: true,
        height: 420,
        focusRegion: mapFocus,
        selected: selectedName || mapFocus,
        classBreaks: breaks, basemap: 'neutral', noData: 'hatch', selectStyle: 'outline',
      }, t, geo);

      // Measure, denominator and window, so the colours can be read without a caption.
      const stockMonth = first.stock_month ? fmtMonth(first.stock_month) : NA;
      const prog = ctx.filters.programme && ctx.filters.programme !== 'all'
        ? (PROGRAMMES.find((p: { code: string; name: string }) => p.code === ctx.filters.programme)?.name ?? ctx.filters.programme) : 'all diseases';
      const pop = numOrNull(first.covered_population_total);
      const measure = metric === 'burden'
        ? `${prog === 'all diseases' ? 'Cases' : `${esc(prog)} cases`} per 100,000, ${win}; `
          + `${fmtCount(first.covered_woredas_total)} IDSR woredas, ${pop === null ? NA : `${fmtNum(pop / 1e6, 1)} million people`}`
        : metric === 'readiness'
          ? `Share of commodities with at least 1 month of stock, ${esc(stockMonth)}`
          : `IDSR woreda reports received of those expected, ${win}`;
      q<HTMLElement>('.dzm-sub').innerHTML = measure;

      // Numeric class legend beside the map, with the No data item.
      q<HTMLElement>('.dzm-maplegend').innerHTML = classLegendHtml({
        breaks, fmt: (v: number) => (metric === 'burden' ? v.toLocaleString() : `${v}%`),
        title: metric === 'burden' ? `Per 100,000, ${windowWeeks} weeks` : m.label,
      });

      // RANKED LIST: national Top 5 regions, or (single scope) that region's woredas.
      const listHost = q<HTMLElement>('.dzm-top5-list');
      const wPresent = woredaRows.filter(w => numOrNull(w.burden_incidence_100k) !== null)
        .sort((a, b) => Number(b.burden_incidence_100k) - Number(a.burden_incidence_100k));
      const bar = (name: string, v: number, max: number, cls: string, attrs: string) =>
        `<div class="${cls}" ${attrs}>
            <span class="n" title="${esc(name)}">${esc(name)}</span>
            <span class="track"><span style="width:${Math.max(4, Math.round((v / Math.max(1, max)) * 100))}%;background:${classColorFor(v, breaks)}"></span></span>
            <span class="val">${esc(m.fmt(v))}</span></div>`;
      if (useWoreda && metric === 'burden') {
        const wRanked = wPresent.slice(0, 5);
        const wMax = Math.max(1, ...wRanked.map(w => Number(w.burden_incidence_100k)));
        q<HTMLElement>('.dzm-top5-lbl').textContent = `Top woredas, incidence`;
        q<HTMLElement>('.dzm-top5-unit').textContent = 'per 100,000';
        listHost.innerHTML = wRanked.map(w => bar(String(w.woreda_name ?? w.region ?? NA), Number(w.burden_incidence_100k), wMax, 'dzm-row', `data-woreda="${esc(w.woreda_name ?? '')}"`)).join('');
      } else {
        // Top 5 (higher-is-better measures list the lowest 5).
        const ranked = [...present].sort((a, b) => {
          const av = Number(a[m.col]), bv = Number(b[m.col]);
          return m.higherWorse ? bv - av : av - bv;
        }).slice(0, 5);
        const listMax = Math.max(1, ...ranked.map(r => Number(r[m.col])));
        q<HTMLElement>('.dzm-top5-lbl').textContent = m.higherWorse ? `Top 5 regions, ${m.label.toLowerCase()}` : `Lowest 5 regions, ${m.label.toLowerCase()}`;
        q<HTMLElement>('.dzm-top5-unit').textContent = m.unit;
        listHost.innerHTML = ranked.map(r => {
          const name = regionName(String(r.region));
          return bar(name, Number(r[m.col]), listMax, `dzm-row${name === selectedName ? ' sel' : ''}`, `data-region="${esc(name)}"`);
        }).join('');
        ctx.el.querySelectorAll<HTMLElement>('.dzm-row[data-region]').forEach(el => {
          el.style.cursor = 'pointer';
          el.onclick = () => { const n = el.dataset.region!; if (rowsByName[n]) selectRegion(n); };
        });
      }

      // SUMMARY strip.
      const chip = (icon: string, col: string) =>
        `<span class="dzm-sumchip" style="background:${tint(col, 0.12)};color:${col}"><svg class="ico"><use href="#${icon}"/></svg></span>`;
      const badge = (v: number) => `<span class="dzm-sumbadge" style="background:${tint(classColorFor(v, breaks), 0.35)};color:${t.ink[0]}">${esc(m.fmt(v))}</span>`;
      if (useWoreda && metric === 'burden') {
        const wVals = wPresent.map(w => Number(w.burden_incidence_100k));
        const topW = wPresent[0];
        const topWName = topW ? String(topW.woreda_name ?? NA) : NA;
        q<HTMLElement>('.dzm-sum-high').innerHTML =
          `${chip('i-star', t.navy['600'])}<span style="min-width:0"><span class="l">Highest incidence, woreda</span>
           <span class="m" title="${esc(topWName)}">${esc(topWName)}${topW ? badge(Number(topW.burden_incidence_100k)) : ''}</span></span>`;
        q<HTMLElement>('.dzm-sum-median').innerHTML =
          `${chip('i-chart-bar', t.navy['600'])}<span style="min-width:0"><span class="l">Median of woreda rates</span><span class="m">${wVals.length ? Math.round(median(wVals)) : NA}</span>
           <span class="s">${wVals.length} woreda${wVals.length === 1 ? '' : 's'} in ${esc(soleName!)}, unweighted</span></span>`;
      } else {
        const sorted = [...present].sort((a, b) => Number(b[m.col]) - Number(a[m.col]));
        const highest = sorted[0];
        const highName = highest ? regionName(String(highest.region)) : NA;
        q<HTMLElement>('.dzm-sum-high').innerHTML =
          `${chip('i-star', t.navy['600'])}<span style="min-width:0"><span class="l">Highest ${esc(m.label.toLowerCase())}, region</span>
           <span class="m" title="${esc(highName)}">${esc(highName)}${highest ? badge(Number(highest[m.col])) : ''}</span></span>`;
        q<HTMLElement>('.dzm-sum-median').innerHTML =
          `${chip('i-chart-bar', t.navy['600'])}<span style="min-width:0"><span class="l">Median of regional values</span><span class="m">${vals.length ? esc(m.fmt(median(vals))) : NA}</span>
           <span class="s">${present.length} region${present.length === 1 ? '' : 's'} shown, unweighted</span></span>`;
      }
      q<HTMLElement>('.dzm-sum-fresh').innerHTML =
        `${chip('i-clock', t.navy['500'])}<span style="min-width:0"><span class="l">Last complete week</span><span class="m">${dataThrough ? esc(fmtDate(dataThrough)) : NA}</span>
         <span class="s">window from ${first.window_start ? esc(fmtDate(first.window_start, true)) : NA}</span></span>`;

      updateSelected();
    };

    const boot = async () => {
      mapMount.innerHTML = '<p class="muted" style="padding:1rem">Loading</p>';
      try {
        // ALWAYS national: OPA still row-filters to the caller's scope. This keeps
        // the national context, Top-5 and summary intact while the global filter
        // only drives the map ZOOM + selection, never hides the map.
        rows = (await ctx.fetchData({ geography: 'all' })) || [];
        if (!rows.length) {
          mapMount.innerHTML = '<div class="widget-empty">No geographic surveillance data for the selected filters.</div>';
          return;
        }
        rowsByName = {}; idByName = {};
        for (const r of rows) {
          const name = regionName(String(r.region));
          rowsByName[name] = r; idByName[name] = String(r.region);
        }
        dataThrough = rows[0]?.data_through ?? null;
        {
          const a = Date.parse(`${String(rows[0]?.window_start).slice(0, 10)}T00:00:00Z`);
          const b = Date.parse(`${String(rows[0]?.window_end).slice(0, 10)}T00:00:00Z`);
          if (Number.isFinite(a) && Number.isFinite(b)) windowWeeks = Math.max(1, Math.round((b - a) / 86400000 / 7));
        }

        // Single region in scope? A picked region (focusName), or an OPA role-cap
        // that collapsed the national fetch to one region. Then drill to woredas.
        if (!soleName && rows.length === 1) {
          soleId = String(rows[0].region);
          soleName = regionName(soleId);
        }
        if (soleName && soleId) {
          woredaRows = (await ctx.fetchData({ geography: soleId, woreda: '1' })) || [];
        }

        geo = await loadRegionContextGeo();       // the profile's regions + faint surrounding land
        mapMount.innerHTML = '';

        // Initial selection: the single/globally-focused region, else top-burden.
        const topBurden = rows.filter(r => numOrNull(r.burden_incidence_100k) !== null)
          .sort((a, b) => Number(b.burden_incidence_100k) - Number(a.burden_incidence_100k))[0];
        selectedName = soleName || (topBurden ? regionName(String(topBurden.region)) : null);

        renderMetricParts();                // draws the map (fires onSelect → sidebar + spark)
        if (selectedName) selectRegion(selectedName);
      } catch {
        mapMount.innerHTML = '<div class="widget-empty">Could not load the incidence map. Please try again.</div>';
      }
    };

    ctx.el.querySelectorAll<HTMLElement>('[data-metric]').forEach(b => {
      b.onclick = () => {
        metric = b.dataset.metric as Metric;
        ctx.el.querySelectorAll<HTMLElement>('[data-metric]').forEach(x => x.classList.toggle('active', x.dataset.metric === metric));
        if (rows.length && geo) renderMetricParts();          // no refetch: all metrics are in `rows`
      };
    });

    boot();
    return () => { if (chartCleanup) chartCleanup(); };
  },
};
export default def;
