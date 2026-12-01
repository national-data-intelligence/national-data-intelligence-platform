/**
 * Stockout Watch: headline for the Resource page (Current stock position).
 * The card keeps the live layout: the headline tile across the top (value, the
 * commodity total and month, and two status pills), then two tiles side by
 * side (services exposed, estimated services missed).
 * Scope follows the region filter: with none it is national, with a region it
 * is that region (stock summed over the hubs serving it, catchment share).
 *
 * Headline: commodities under 3 months of stock in the scope, of those with a
 * months-of-stock value, latest stock month (gateway rm-hero, region stock mart).
 * Out of stock now: hub x commodity pairs at zero stock at the hubs serving the
 * scope (M3); the active episode behind it (days without stock, start, as-of
 * date) is in the pill's hover text, and the pill opens the episode table.
 * Services exposed: no exposure feed, so it shows the dash as on live.
 * Estimated services missed: the gateway returns a figure only when the
 * estimate covers one service indicator; unlike services are never added.
 *
 * DATA CONTRACT (single row): commodities_at_risk · commodities_total ·
 *   commodity_region_pairs · total_region_pairs · regions_in_scope · data_month ·
 *   pairs_out · out_as_of · out_where · active_episodes · active_commodity ·
 *   active_hub · active_days_out · active_start_date · active_as_of · active_basis ·
 *   estimated_services · estimated_missed · estimated_indicator · estimated_regions ·
 *   estimate_first_month · estimate_last_month · missed_window_end.
 * reactsTo: geography · programme · commodity.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { iconCard } from '../_shared/charts';
import { NA, naHtml, numOrNull, fmtCount, fmtDate, fmtNum } from '../_shared/format';
import { TOOLTIPS } from '../_shared/tooltips/resource';

/** 'YYYY-MM' or 'YYYY-MM-DD' -> 'Jun 2026' ('' when absent). */
const monthName = (v: unknown): string => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
};
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
const hubShort = (h: unknown) => String(h ?? '').replace(/^EPSS\s+/i, '').replace(/\s+Hub$/i, '');

const def: WidgetDef = {
  id: 'rm-hero',
  reactsTo: ['geography', 'programme', 'commodity'],
  async render(ctx: WidgetCtx) {
    const r = (await ctx.fetchData())?.[0];
    if (!r) { ctx.empty('No stockout headline data for the selected filters.'); return; }
    const t = ctx.theme;
    // Shared card DNA, as on the Overview Headline stat cards: paper surface,
    // soft shadow, radius 16, even padding, no border.
    const tint = (hex: string, a: number) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
      const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    };
    const pill = (col: string, text: string, tip: string, cls = '') => `<span${cls ? ` class="${cls}" role="button" tabindex="0"` : ''} data-tip-text="${esc(tip)}" style="display:inline-flex;align-items:center;gap:.3rem;align-self:flex-start;padding:.15rem .5rem;border-radius:999px;background:${tint(col, 0.10)};color:${col};font-size:.8rem;font-weight:700${cls ? ';cursor:pointer' : ''}">
      <span style="width:.4rem;height:.4rem;border-radius:50%;background:currentColor"></span>${text}</span>`;

    const atRisk = numOrNull(r.commodities_at_risk);
    const total = numOrNull(r.commodities_total);
    const month = monthName(r.data_month);
    const national = !ctx.filters.geography || ctx.filters.geography === 'all';

    // Out of stock now (M3), kept apart from the projections. The episode
    // behind it (days without stock, start and as-of date) is in the hover text.
    const outPairs = numOrNull(r.pairs_out);
    const outMonth = monthName(r.out_as_of);
    const outText = `Out of stock now: ${outPairs == null ? NA : outPairs.toLocaleString()} hub-commodity pairs`
      + (outMonth && outMonth !== month ? `, ${outMonth}` : '');
    const days = numOrNull(r.active_days_out);
    const derived = r.active_basis === 'derived_from_demand';
    const episode = !outPairs || !r.active_commodity ? ''
      : ` ${String(r.active_commodity)} at ${hubShort(r.active_hub)}`
        + (days == null ? '.' : derived
          ? `: ${fmtNum(days)} days without stock${r.active_start_date ? ` from ${fmtDate(r.active_start_date)}` : ''}${r.active_as_of ? ` to ${fmtDate(r.active_as_of)}` : ''}.`
          : ': days without stock not measured.');
    const outTip = `${TOOLTIPS['rm-hero:out-of-stock']} Hub stock on hand at zero${r.out_as_of ? `, as of ${fmtDate(r.out_as_of)}` : ''}: `
      + (outPairs ? String(r.out_where ?? '') : 'none') + '.' + episode;
    const pairs = numOrNull(r.commodity_region_pairs);
    const pairsTotal = numOrNull(r.total_region_pairs);
    const pills = [
      pill(outPairs ? t.status.alert : t.ink[3], outText, outTip, outPairs ? 'rm-hero-out' : ''),
      pairs == null || !pairsTotal ? ''
        : pill(t.status.watch, `${pairs.toLocaleString()} of ${pairsTotal.toLocaleString()} region-commodity pairs under 3 months`,
          `Region and commodity pairs with under 3 months of stock${month ? `, ${month}` : ''}. Source: EPSS hub stock records (HCMIS).`),
    ].join('');
    const extra = `<div style="font-size:.8rem;color:${t.ink[3]}">${total ? `of ${total.toLocaleString()} commodities` : ''}${total && month ? ', ' : ''}${month}</div>
      <div style="display:flex;flex-wrap:wrap;gap:.35rem">${pills}</div>`;

    // Estimated services missed: one service indicator only. With several
    // services the gateway returns no total, so the dash shows.
    const missed = numOrNull(r.estimated_missed);
    const missedTo = monthName(r.missed_window_end);
    const m1 = monthName(r.estimate_first_month), m2 = monthName(r.estimate_last_month);
    const estMonths = m1 && m2 ? (m1 === m2 ? m1 : `${m1} to ${m2}`) : '';
    const nServ = numOrNull(r.estimated_services) ?? 0;
    const missedTip = TOOLTIPS['rm-hero:missed']
      + (missed != null && r.estimated_indicator ? ` Service: ${String(r.estimated_indicator)}${estMonths ? `, ${estMonths}` : ''}.` : '')
      + (missed == null && nServ > 1 ? ` The estimate covers ${nServ} different services, which are not added into one number.` : '');
    const heroTip = TOOLTIPS['rm-hero:under-3m'];

    ctx.el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr;gap:1rem;height:100%">
        <div style="grid-column:1 / -1" data-tip-text="${esc(heroTip)}">${iconCard(t, { label: national ? 'Commodities under 3 months, national' : 'Commodities under 3 months', value: atRisk == null || !total ? naHtml() : String(atRisk), icon: 'i-package', color: t.navy['600'], extra, big: true })}</div>
        <div style="min-width:0" data-tip-text="${esc(TOOLTIPS['rm-hero:services-exposed'])}">${iconCard(t, { label: 'Services exposed', value: numOrNull(r.services_exposed) == null ? naHtml() : fmtCount(r.services_exposed), icon: 'i-users', color: t.navy['600'] })}</div>
        <div style="min-width:0" data-tip-text="${esc(missedTip)}">${iconCard(t, { label: missedTo ? `Estimated services missed, last 12 months to ${missedTo}` : 'Estimated services missed', value: missed == null ? naHtml() : fmtCount(missed), icon: 'i-trend-down', color: t.navy['600'] })}</div>
      </div>`;
    // The out-of-stock pill opens the episode table (keyboard and touch too).
    const out = ctx.el.querySelector<HTMLElement>('.rm-hero-out');
    if (out) {
      const go = (e: Event) => { e.stopPropagation(); ctx.host.focusWidget('rm-events'); };
      out.onclick = go;
      out.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } };
    }
    return () => { /* pure DOM */ };
  },
};
export default def;
