/**
 * Share of commodities under 3 months, by region (Resource, Where to intervene).
 * Default measure: share_under_3m = n_under_3m / n_commodities, the region's
 * commodities with under 3 months of stock in the latest month
 * (bi_supply.mart_supply_region_stock, catchment-blended from EPSS hubs).
 * Facility gap and readiness gap have no source yet (the fetcher sends NULL);
 * a view button is drawn only for a measure that has values, and the View
 * control is hidden while only one measure has data.
 * Rendered at admin-1 region level (M1).
 *
 * DATA CONTRACT, one row per region:
 *   region:str · share_under_3m:num(%) · n_under_3m:int · n_commodities:int · data_month ·
 *   facility_gap:num|null · readiness_gap:num|null
 * reactsTo: geography.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { choropleth } from '../_shared/charts';
import { loadRegionGeo } from '../_shared/geo';
import { regionName } from '../_shared/reference';
import { numOrNull } from '../_shared/format';

type Metric = 'share_under_3m' | 'facility_gap' | 'readiness_gap';
const OPTS: { id: Metric; label: string }[] = [
  { id: 'share_under_3m', label: 'Under 3 months' },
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
    let metric: Metric = 'share_under_3m';
    let opts: { id: Metric; label: string }[] = [];
    let chartCleanup: (() => void) | undefined;
    let rowsByRegion: Record<string, any> = {};

    ctx.el.innerHTML = `
      <div class="local-controls" style="display:none"><span class="lc-label">View</span><div class="seg"></div></div>
      <div class="rm-map-mount" style="min-height:340px"></div>
      <div class="region-info"><span class="ri-name"></span><span class="ri-stats">Click a region to inspect.</span></div>`;
    const mount = ctx.el.querySelector('.rm-map-mount') as HTMLElement;
    const controls = ctx.el.querySelector('.local-controls') as HTMLElement;
    const infoName = ctx.el.querySelector('.ri-name') as HTMLElement;
    const infoStats = ctx.el.querySelector('.ri-stats') as HTMLElement;
    const describe = (r: any, sep: string) => {
      const parts: string[] = [];
      const share = numOrNull(r.share_under_3m);
      if (share != null) {
        const n = numOrNull(r.n_under_3m), d = numOrNull(r.n_commodities);
        parts.push(`Under 3 months <b>${share.toFixed(1)}%</b>${n != null && d != null ? ` (${n} of ${d} commodities)` : ''}`);
      }
      for (const o of opts) {
        if (o.id === 'share_under_3m') continue;
        const v = numOrNull(r[o.id]);
        if (v != null) parts.push(`${o.label} <b>${v.toFixed(1)}%</b>`);
      }
      return parts.length ? parts.join(sep) : 'No supply data for this region.';
    };
    const updateInfo = (region: string) => {
      infoName.textContent = region;
      const r = rowsByRegion[region];
      infoStats.innerHTML = r ? describe(r, '<span class="sep"></span>') : 'No supply data for this region.';
    };
    const paintButtons = () => {
      controls.style.display = opts.length > 1 ? '' : 'none';
      const seg = controls.querySelector('.seg') as HTMLElement;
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
        if (!rows || !rows.length) { mount.innerHTML = '<div class="widget-empty">No supply stock data by region for the selected filters.</div>'; return; }
        const live = OPTS.filter(o => rows.some((r: any) => numOrNull(r[o.id]) != null));
        if (live.map(o => o.id).join() !== opts.map(o => o.id).join()) {
          opts = live;
          if (opts.length && !opts.some(o => o.id === metric)) metric = opts[0].id;
          paintButtons();
        }
        rowsByRegion = {}; const valuesByRegion: Record<string, number> = {};
        // Mart rows key regions by 2-letter region_id (AA/AF/…) — translate to the
        // SPA display name so the geojson feature join (normRegion) actually matches.
        // A region without a value is left out (drawn as no data), never as 0.
        for (const r of rows) {
          const name = regionName(String(r.region)); rowsByRegion[name] = r;
          const v = numOrNull(r[metric]); if (v != null) valuesByRegion[name] = v;
        }
        const geo = await loadRegionGeo();
        // supplyStress is ordered high→low; choropleth maps 0→first, so reverse → high stress = dark slate.
        const ramp = [...ctx.theme.ramps.supplyStress].reverse();
        const tooltip = (name: string) => {
          const r = rowsByRegion[name];
          return r ? `<b>${name}</b><br/>${describe(r, '<br/>')}` : `<b>${name}</b><br/>No data`;
        };
        chartCleanup = choropleth(mount, { valuesByRegion, fmt: (v: number) => `${v.toFixed(1)}%`, onSelect: updateInfo, ramp, tooltip, showScale: false, focusRegion: focusName || undefined, selected: focusName || undefined }, ctx.theme, geo);
      } catch {
        // Never leave the "Loading…" placeholder stuck if the map/geo render throws.
        mount.innerHTML = '<div class="widget-empty">Could not load the map. Please try again.</div>';
      }
    };

    draw();
    return () => { if (chartCleanup) chartCleanup(); };
  },
};
export default def;
