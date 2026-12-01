/**
 * Stockout Watch: headline for the Resource page (Current stock position).
 * Scope follows the region filter: with none it is national, with a region it
 * is that region (stock summed over the hubs serving it, catchment share).
 *
 * Headline: commodities under 3 months of stock in the scope, of those with a
 * months-of-stock value, latest stock month (gateway rm-hero, region stock mart).
 * Out of stock now: hub x commodity pairs at zero stock at the hubs serving the
 * scope (M3), with the active episode behind it (days without stock, start,
 * as-of date). The pill opens the episode row in the table below.
 * Estimated services missed: shown only when the estimate covers one service
 * indicator; unlike services are never added into one number.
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
import { regionName } from '../_shared/reference';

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
    const tint = (hex: string, a: number) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
      const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    };
    const pillStyle = (col: string) => `display:inline-flex;align-items:center;gap:.3rem;align-self:flex-start;padding:.15rem .5rem;border-radius:999px;background:${tint(col, 0.10)};color:${col};font-size:.7rem;font-weight:700;border:0;font-family:inherit;text-align:left`;
    const dot = '<span style="width:.4rem;height:.4rem;border-radius:50%;background:currentColor;flex-shrink:0"></span>';

    const geo = ctx.filters.geography && ctx.filters.geography !== 'all' ? regionName(String(ctx.filters.geography)) : '';
    const scope = geo || 'national';
    const atRisk = numOrNull(r.commodities_at_risk);
    const total = numOrNull(r.commodities_total);
    const month = monthName(r.data_month);

    // Out of stock now, with the active episode behind it. A button: it opens
    // the episode in the table under this card.
    const outPairs = numOrNull(r.pairs_out);
    const days = numOrNull(r.active_days_out);
    const derived = r.active_basis === 'derived_from_demand';
    const asOf = r.active_as_of ? fmtDate(r.active_as_of) : '';
    let outPill = '';
    if (outPairs) {
      const what = r.active_commodity ? `${esc(r.active_commodity)} at ${esc(hubShort(r.active_hub))}` : `${outPairs.toLocaleString()} hub-commodity pairs`;
      const more = outPairs > 1 ? ` and ${(outPairs - 1).toLocaleString()} more` : '';
      const dur = days == null ? '' : derived
        ? `, ${fmtNum(days)} days without stock to ${asOf}`
        : `, at zero stock at month end (days not measured)`;
      const title = `Hub stock on hand at zero${r.out_as_of ? `, as of ${fmtDate(r.out_as_of)}` : ''}: ${r.out_where ?? ''}`
        + (derived && r.active_start_date ? `. Out from ${fmtDate(r.active_start_date)}.` : '');
      outPill = `<button type="button" class="rm-hero-out" title="${esc(title)}" style="${pillStyle(t.status.alert)};cursor:pointer">${dot}Out of stock now: ${what}${more}${dur}</button>`;
    } else {
      outPill = `<span style="${pillStyle(t.ink[3])}">${dot}Out of stock now: ${outPairs == null ? NA : 'none'}</span>`;
    }
    // Region-commodity pairs add information only above one region.
    const pairs = numOrNull(r.commodity_region_pairs);
    const pairsTotal = numOrNull(r.total_region_pairs);
    const regions = numOrNull(r.regions_in_scope) ?? 0;
    const pairsPill = pairs == null || !pairsTotal || regions <= 1 ? ''
      : `<span title="${esc(`Region and commodity pairs with under 3 months of stock${month ? `, ${month}` : ''}`)}" style="${pillStyle(t.status.watch)}">${dot}${pairs.toLocaleString()} of ${pairsTotal.toLocaleString()} region-commodity pairs under 3 months</span>`;
    const extra = `<div style="font-size:.72rem;color:${t.ink[3]}">${total ? `of ${total.toLocaleString()} commodities` : ''}${total && month ? ', ' : ''}${month}</div>
      <div style="display:flex;flex-wrap:wrap;gap:.35rem">${outPill}${pairsPill}</div>`;

    // Missed services: one service indicator only, never a sum of unlike services.
    const nServ = numOrNull(r.estimated_services) ?? 0;
    const missed = numOrNull(r.estimated_missed);
    const m1 = monthName(r.estimate_first_month), m2 = monthName(r.estimate_last_month);
    const estMonths = m1 && m2 ? (m1 === m2 ? m1 : `${m1} to ${m2}`) : '';
    let missedCard = '';
    if (nServ === 1 && missed != null) {
      const ind = String(r.estimated_indicator ?? '');
      missedCard = iconCard(t, {
        label: `Estimated ${esc(ind)} missed during the stockout${estMonths ? `, ${estMonths}` : ''}`,
        value: fmtCount(missed),
        icon: 'i-trend-down', color: t.navy['600'],
        extra: `<div style="font-size:.72rem;color:${t.ink[3]}">Estimate, from delivery on the days with stock; see the impact table</div>`,
      });
    } else if (nServ > 1) {
      missedCard = iconCard(t, {
        label: 'Estimated services missed during stockouts',
        value: `${nServ} services`,
        icon: 'i-trend-down', color: t.navy['600'],
        extra: `<div style="font-size:.72rem;color:${t.ink[3]}">Different services are not added; each is in the impact table</div>`,
      });
    } else {
      missedCard = iconCard(t, {
        label: 'Estimated services missed during stockouts',
        value: naHtml(),
        icon: 'i-trend-down', color: t.navy['600'],
        extra: `<div style="font-size:.72rem;color:${t.ink[3]}">No stockout with measured days in the last 12 months${r.missed_window_end ? ` to ${monthName(r.missed_window_end)}` : ''}</div>`,
      });
    }

    ctx.el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr;grid-template-rows:auto 1fr;gap:1rem;height:100%">
        <div>${iconCard(t, { label: `Commodities under 3 months of stock, ${esc(scope)}`, value: atRisk == null || !total ? naHtml() : String(atRisk), icon: 'i-package', color: t.navy['600'], extra, big: true })}</div>
        ${missedCard}
      </div>`;
    const btn = ctx.el.querySelector<HTMLButtonElement>('.rm-hero-out');
    if (btn) btn.onclick = () => ctx.host.focusWidget('rm-events');
    return () => { /* pure DOM */ };
  },
};
export default def;
