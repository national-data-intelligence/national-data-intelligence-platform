/**
 * Estimated services missed during stockouts (Resource, Stockout impact on services).
 * bi_supply.mart_stockout_service_impact, one row per region x commodity, over
 * the mart's 12 months to window_end. The estimate is the Service page's own
 * (mart_service_demand_estimate, one source of truth):
 *   missed = delivered in the stockout month / days with stock x days without stock
 * made only where the days were derived from requested and issued quantities.
 * A row without an estimate shows its reason instead of a dash: days known
 * only from month-end stock (no estimate), or no service indicator for the
 * commodity. Days are "up to" when only month-end stock is known.
 * The basis cell gives the inputs; the formula and assumptions sit behind its
 * Details control. A row with an estimate links to the Service page with its
 * region, programme and, when the estimated month is the latest, that month.
 *
 * DATA CONTRACT: commodity · region · programme · days_out_12m · hubs_out ·
 *   estimated_missed_services|null · estimated_demand · baseline_delivered ·
 *   baseline_days_with_stock · days_out_estimated · baseline_label · estimate_basis ·
 *   service_link_status · service_link_note · enables_indicator · window_start ·
 *   window_end · estimate_month. reactsTo: geography · programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { regionName, PROGRAMMES } from '../_shared/reference';
import { numOrNull, fmtNum, fmtCount, fmtMonth } from '../_shared/format';
import { detailsCellHtml, bindDetails, escHtml } from '../_shared/details';

const def: WidgetDef = {
  id: 'rm-stockout-impact',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No stockouts in the last 12 months for this scope. No estimated service impact.'); return; }
    const t = ctx.theme;
    const to = rows[0]?.window_end ? fmtMonth(rows[0].window_end) : '';
    const known = new Set(PROGRAMMES.map(p => p.code));
    const muted = `color:${t.ink[3]}`;
    const body = rows.map((r, i) => {
      const measured = r.estimate_basis === 'derived_from_demand';
      const days = numOrNull(r.days_out_12m);
      const daysCell = days == null ? '' : measured ? fmtNum(days) : `Up to ${Math.round(days)}`;
      const missed = numOrNull(r.estimated_missed_services);
      const ind = r.enables_indicator ? String(r.enables_indicator) : '';
      const missedCell = missed != null
        ? `<span style="font-weight:700;color:${t.ink[0]}">${fmtCount(missed)}</span> <span style="${muted}">${escHtml(ind)}</span>`
        : detailsCellHtml({ summary: `<span style="${muted}">Not estimated</span>`, text: String(r.service_link_note ?? '') });
      let basisCell = '';
      if (missed != null) {
        const del = numOrNull(r.baseline_delivered), dws = numOrNull(r.baseline_days_with_stock), dout = numOrNull(r.days_out_estimated);
        const summary = `${fmtCount(del)} ${ind} on ${fmtNum(dws)} days with stock`;
        const detail = `${String(r.baseline_label ?? 'Baseline')}.\n`
          + `${fmtCount(del)} / ${fmtNum(dws)} x ${fmtNum(dout)} days without stock = ${fmtCount(missed)} missed; `
          + `estimated demand ${fmtCount(r.estimated_demand)}.\n`
          + `Assumes demand spread evenly over the month and no facility buffer stock (testing stops while the hub is out). An estimate, not a count.`;
        basisCell = detailsCellHtml({ summary: escHtml(summary), text: detail });
      }
      // Linked only where an estimate exists: that row has a measured stockout month to keep.
      const linkable = missed != null && r.programme && known.has(String(r.programme));
      const link = linkable
        ? `<a href="#" class="rm-imp-svc" data-i="${i}" style="color:${t.navy['700']};text-decoration:underline dotted;text-underline-offset:2px">${r.programme === 'MALARIA' ? 'Malaria testing' : 'Service page'}</a>` : '';
      return `<tr>
        <td style="font-weight:600;color:${t.ink[0]}">${escHtml(r.commodity ?? '')}</td>
        <td style="color:${t.ink[2]}">${escHtml(regionName(String(r.region ?? '')))}</td>
        <td class="num" style="font-variant-numeric:tabular-nums">${daysCell}</td>
        <td>${missedCell}</td>
        <td>${basisCell}</td>
        <td>${link}</td>
      </tr>`;
    }).join('');
    ctx.el.innerHTML = `
      <div class="scrollable"><table class="dash"><thead><tr>
        <th>Commodity</th><th>Region</th>
        <th class="num" title="Days a hub serving the region had the commodity out of stock, inside the window">${to ? `Days without stock, 12 months to ${to}` : 'Days without stock, last 12 months'}</th>
        <th>Estimated services missed</th><th>Basis</th><th>Service</th>
      </tr></thead><tbody>${body}</tbody></table></div>`;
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
    return bindDetails(ctx.el);
  },
};
export default def;
