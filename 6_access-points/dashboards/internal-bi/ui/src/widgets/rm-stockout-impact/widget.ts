/**
 * Estimated services missed during stockouts (Resource, Stockout impact on services).
 * bi_supply.mart_stockout_service_impact, one row per region x commodity, over
 * the mart's 12 months to window_end. The estimate is the Service page's own
 * (mart_service_demand_estimate, one source of truth):
 *   missed = delivered in the stockout month / days with stock x days without stock
 * made only where the days were derived from requested and issued quantities.
 * The live table layout: commodity, region, days out, estimated missed
 * services. Collapsed by default to the header and the first row (the most
 * services missed); the button at the end of the header row shows the rest.
 * The inputs behind an estimate, or the reason a row has none, are in the
 * cell's hover text. The commodity cell of a row with an estimate opens
 * the Service page with its region, programme and, when the estimated month is
 * the latest, that month.
 *
 * DATA CONTRACT: commodity · region · programme · days_out_12m · hubs_out ·
 *   estimated_missed_services|null · estimated_demand · baseline_delivered ·
 *   baseline_days_with_stock · days_out_estimated · baseline_label · estimate_basis ·
 *   service_link_status · service_link_note · enables_indicator · window_start ·
 *   window_end · estimate_month. reactsTo: geography · programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { regionName, PROGRAMMES } from '../_shared/reference';
import { naHtml, numOrNull, fmtNum, fmtCount, fmtMonth } from '../_shared/format';
import { escHtml } from '../_shared/details';

const def: WidgetDef = {
  id: 'rm-stockout-impact',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No stockouts in the last 12 months for this scope. No estimated service impact.'); return; }
    const t = ctx.theme;
    const to = rows[0]?.window_end ? fmtMonth(rows[0].window_end) : '';
    const known = new Set(PROGRAMMES.map(p => p.code));
    // Collapsed by default: the header and the first row show; a button in the
    // header row opens the rest (keyboard and touch, no added text).
    const more = rows.length > 1;
    const FORMULA = 'Tests or services delivered in the stockout month / days with stock x days without stock';
    const body = rows.map((r, i) => {
      const measured = r.estimate_basis === 'derived_from_demand';
      const days = numOrNull(r.days_out_12m);
      const missed = numOrNull(r.estimated_missed_services);
      const ind = r.enables_indicator ? String(r.enables_indicator) : '';
      const daysTip = days == null ? '' : measured ? 'Measured from requested and issued quantities'
        : 'Upper bound: month-end stock only, days not measured';
      const missedTip = missed != null
        ? `${fmtCount(r.baseline_delivered)} ${ind} on ${fmtNum(r.baseline_days_with_stock)} days with stock x ${fmtNum(r.days_out_estimated)} days without stock = ${fmtCount(missed)} missed (estimate); estimated demand ${fmtCount(r.estimated_demand)}`
        : String(r.service_link_note ?? 'No service linked to this commodity');
      // Linked only where an estimate exists: that row has a measured stockout month to keep.
      const linkable = missed != null && r.programme && known.has(String(r.programme));
      const commodityCell = linkable
        ? `<td class="rm-imp-svc" data-i="${i}" data-tip-text="Open ${r.programme === 'MALARIA' ? 'malaria testing' : 'this programme'} on the Service page" style="font-weight:600;color:${t.navy['700']};cursor:pointer">${escHtml(r.commodity ?? '')}</td>`
        : `<td style="font-weight:600;color:${t.ink[0]}">${escHtml(r.commodity ?? '')}</td>`;
      return `<tr class="rm-imp-row"${i > 0 ? ' hidden' : ''}>
        ${commodityCell}
        <td style="color:${t.ink[2]}">${escHtml(regionName(String(r.region ?? '')))}</td>
        <td class="num" style="font-variant-numeric:tabular-nums"${daysTip ? ` data-tip-text="${escHtml(daysTip)}"` : ''}>${days == null ? naHtml() : fmtNum(days)}</td>
        <td class="num" style="font-variant-numeric:tabular-nums" data-tip-text="${escHtml(missedTip)}">${missed == null ? naHtml() : fmtCount(missed)}</td>${more ? '<td></td>' : ''}
      </tr>`;
    }).join('');
    const head: [string, string][] = [
      ['Commodity', ''], ['Region', ''],
      [to ? `Days out, last 12 months to ${to}` : 'Days out, last 12 months', 'Days a hub serving the region had the commodity out of stock, inside the window'],
      ['Est. missed services', FORMULA],
    ];
    const toggle = more
      ? `<th style="width:2.75rem;text-align:right;padding-top:0;padding-bottom:0"><button type="button" class="rm-imp-toggle" aria-expanded="false" aria-label="Show all ${rows.length} rows" data-tip-text="Show all ${rows.length} rows" style="display:inline-grid;place-items:center;width:2rem;height:2rem;border:1px solid ${t.line};border-radius:8px;background:transparent;color:${t.ink[2]};cursor:pointer;padding:0;touch-action:manipulation"><svg class="ico ico-sm" aria-hidden="true" style="transform:rotate(90deg);transition:transform .2s ease"><use href="#i-chevron-right"/></svg></button></th>`
      : '';
    ctx.el.innerHTML = `
      <div class="scrollable"><table class="dash"><thead><tr>${head.map(([h, tip]) => `<th${tip ? ` data-tip-text="${escHtml(tip)}"` : ''}>${h}</th>`).join('')}${toggle}</tr></thead><tbody>${body}</tbody></table></div>`;
    const btn = ctx.el.querySelector<HTMLButtonElement>('.rm-imp-toggle');
    if (btn) btn.onclick = () => {
      const open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      const label = open ? 'Show the first row only' : `Show all ${rows.length} rows`;
      btn.setAttribute('aria-label', label);
      btn.title = label;
      const ico = btn.querySelector<SVGElement>('svg');
      if (ico) ico.style.transform = open ? 'rotate(-90deg)' : 'rotate(90deg)';
      ctx.el.querySelectorAll<HTMLElement>('.rm-imp-row').forEach((tr, i) => { if (i > 0) tr.hidden = !open; });
    };
    ctx.el.addEventListener('click', e => {
      const a = (e.target as HTMLElement).closest<HTMLElement>('.rm-imp-svc');
      if (!a) return;
      e.preventDefault();
      const r = rows[Number(a.dataset.i)];
      // The stockout month when it is the latest month; else the 12-month window.
      const latest = !!r.estimate_month && r.estimate_month === r.window_end;
      ctx.host.openPage('service', {
        geography: String(r.region), programme: String(r.programme), period: latest ? 'last_4wk' : 'last_12mo',
        ...(latest ? { period_month: String(r.estimate_month).slice(0, 7) } : {}),
      });
    });
    return () => { /* pure DOM */ };
  },
};
export default def;
