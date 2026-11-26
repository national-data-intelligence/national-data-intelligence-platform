/**
 * Supply Stress Map (Resource §2).
 * answers.md Q3-rm-map · insight-notes: KEEP — a composite stress map already beats a single
 * logistics feed; keep it transparent (components on toggle, not a black box). Supply stress index
 * = 0.45*drug_stress + 0.30*facility_gap + 0.25*readiness_gap. Guardrail: define components on-card.
 * Rendered at admin-1 region level (M1). Source: bi_supply + bi_facility (MFR).
 *
 * DATA CONTRACT (mock: rm-map.json) — one row per region:
 *   region:str · composite_score:num(0–3) · drug_stress:num · facility_gap:num · readiness_gap:num
 * reactsTo: geography.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { choropleth } from '../_shared/charts';
import { loadRegionGeo } from '../_shared/geo';
import { regionName } from '../_shared/reference';

type Metric = 'composite_score' | 'drug_stress' | 'facility_gap' | 'readiness_gap';
const OPTS: { id: Metric; label: string }[] = [
  { id: 'composite_score', label: 'Composite' },
  { id: 'drug_stress', label: 'Drug stress' },
  { id: 'facility_gap', label: 'Facility gap' },
  { id: 'readiness_gap', label: 'Readiness gap' },
];

const def: WidgetDef = {
  id: 'rm-map',
  reactsTo: ['geography'],
  // Map-like: when a scope reflow grows this card, preserve its aspect —
  // the renderer scales the card height with the width growth (owner rule 2).
  reflow: 'ratio',
  render(ctx: WidgetCtx) {
    // Region adaptation (Task 1, symmetric with dz-region-map): the map ALWAYS
    // loads the national dataset (geography:'all'; OPA still row-filters to the
    // caller's scope). The global region filter drives the map ZOOM + selection
    // instead of hiding the card.
    const focusId = ctx.filters.geography;
    const focusName = focusId && focusId !== 'all' ? regionName(String(focusId)) : null;
    let metric: Metric = 'composite_score';
    let chartCleanup: (() => void) | undefined;
    let rowsByRegion: Record<string, any> = {};

    // Views whose metric has no value in any region (facility gap, readiness gap:
    // no source yet) are not offered; the buttons return once data arrives.
    let opts: { id: Metric; label: string }[] = OPTS;
    ctx.el.innerHTML = `
      <p class="widget-lead" style="margin:0 0 .6rem;font-size:.8rem;line-height:1.35;color:var(--ink-3)">Regions shaded by the share of their commodities with under 3 months of stock, darkest where supply is tightest. Click a region to inspect it.</p>
      <div class="local-controls"><span class="lc-label">View</span><div class="seg"></div></div>
      <div class="rm-map-mount" style="min-height:340px"></div>
      <div class="region-info"><span class="ri-name"></span><span class="ri-stats">Click a region to inspect.</span></div>`;
    const mount = ctx.el.querySelector('.rm-map-mount') as HTMLElement;
    const infoName = ctx.el.querySelector('.ri-name') as HTMLElement;
    const infoStats = ctx.el.querySelector('.ri-stats') as HTMLElement;
    const SHORT: Record<Metric, string> = { composite_score: 'Composite', drug_stress: 'Drug', facility_gap: 'Facility', readiness_gap: 'Readiness' };
    const parts = (r: any, sep: string) => opts
      .filter(o => r[o.id] != null)
      .map(o => `${SHORT[o.id]} <b>${Number(r[o.id]).toFixed(1)}%</b>`).join(sep);
    const updateInfo = (region: string) => {
      infoName.textContent = region;
      const r = rowsByRegion[region];
      infoStats.innerHTML = r ? parts(r, '<span class="sep"></span>') : 'No supply data for this region.';
    };
    const paintButtons = () => {
      const seg = ctx.el.querySelector('.seg') as HTMLElement;
      seg.innerHTML = opts.map(o => `<button data-metric="${o.id}"${o.id === metric ? ' class="active"' : ''}>${o.label}</button>`).join('');
      seg.querySelectorAll<HTMLElement>('[data-metric]').forEach(b => {
        b.onclick = () => { metric = b.dataset.metric as Metric; paintButtons(); draw(); };
      });
    };

    const draw = async () => {
      if (chartCleanup) { chartCleanup(); chartCleanup = undefined; }
      mount.innerHTML = '<p class="muted" style="padding:1rem">Loading…</p>';
      try {
        const rows = await ctx.fetchData({ geography: 'all' });
        mount.innerHTML = '';
        if (!rows || !rows.length) { mount.innerHTML = '<div class="widget-empty">No supply stress geography for the selected filters.</div>'; return; }
        rowsByRegion = {}; const valuesByRegion: Record<string, number> = {};
        // Mart rows key regions by 2-letter region_id (AA/AF/…) — translate to the
        // SPA display name so the geojson feature join (normRegion) actually matches.
        // Without this every region reads "no data" and the map renders flat.
        const live = OPTS.filter(o => rows.some((r: any) => r[o.id] != null));
        if (live.length && live.map(o => o.id).join() !== opts.map(o => o.id).join()) {
          opts = live;
          if (!opts.some(o => o.id === metric)) metric = opts[0].id;
          paintButtons();
        }
        for (const r of rows) { const name = regionName(String(r.region)); rowsByRegion[name] = r; valuesByRegion[name] = Number(r[metric] ?? 0); }
        const geo = await loadRegionGeo();
        // supplyStress is ordered high→low; choropleth maps 0→first, so reverse → high stress = dark slate.
        const ramp = [...ctx.theme.ramps.supplyStress].reverse();
        const tooltip = (name: string) => {
          const r = rowsByRegion[name];
          if (!r) return `<b>${name}</b><br/>No data`;
          return `<b>${name}</b><br/>${parts(r, ', ')}`;
        };
        chartCleanup = choropleth(mount, { valuesByRegion, fmt: (v: number) => `${v.toFixed(1)}%`, onSelect: updateInfo, ramp, tooltip, focusRegion: focusName || undefined, selected: focusName || undefined }, ctx.theme, geo);
      } catch {
        // Never leave the "Loading…" placeholder stuck if the map/geo render throws.
        mount.innerHTML = '<div class="widget-empty">Could not load the supply stress map. Please try again.</div>';
      }
    };

    paintButtons();
    draw();
    return () => { if (chartCleanup) chartCleanup(); };
  },
};
export default def;
