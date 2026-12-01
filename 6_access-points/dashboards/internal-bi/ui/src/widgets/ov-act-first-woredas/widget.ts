/**
 * Priority concerns (Overview). One row per region x disease from
 * mart_priority_concern: the band comes from the rules in that model. The card
 * keeps a compact reporting-period line; the rules sit behind the shared
 * "How priorities are assigned" control, and each row shows the two facts that
 * drive its priority (case change, commodity shortage) with the counts and
 * windows behind a row "Details" control.
 *
 * DATA CONTRACT: rank, priority_band, region_id, disease_code, disease_label,
 *   programme_id, hotspot_woreda_name, hotspot_cases_4w, cases_4w, cases_prior_4w,
 *   deaths_4w, worst_commodity_name, worst_mos, worst_supply_status, change_pct,
 *   priority_reason, as_of_week, anchor_week_end, stock_month, window_start,
 *   prior_start, prior_end, cases_partial_week, partial_week_start,
 *   partial_week_days_in_period
 * reactsTo: geography, programme.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { regionName } from '../_shared/reference';
import { detailsHtml, bindDetails, escHtml } from '../_shared/details';
import { fmtCount, fmtDate, fmtMonth, fmtNum, numOrNull } from '../_shared/format';

const PILL_TONE: Record<string, string> = { Immediate: 'alert', 'This week': 'watch', Monitor: 'neutral' };

/** "1 Jun" from '2026-06-01' (UTC). */
const dayMonth = (v: unknown): string => {
  const d = v ? new Date(String(v)) : null;
  return d && !isNaN(d.getTime())
    ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
};

/** The decision-relevant facts only: case change and the commodity position. */
function shortEvidence(r: Record<string, any>): string {
  const pct = numOrNull(r.change_pct);
  const cases = pct === null ? 'No earlier cases to compare'
    : pct > 0 ? `Cases up ${Math.round(pct)}%` : pct < 0 ? `Cases down ${Math.round(-pct)}%` : 'Cases unchanged';
  const mos = numOrNull(r.worst_mos);
  const name = r.worst_commodity_name ? String(r.worst_commodity_name) : '';
  const stock = !name ? 'no response commodity tracked'
    : mos === null ? `${name}, no stock data`
    : mos <= 0 ? `${name} out of stock`
    : `${name} ${fmtNum(mos, 1)} months of stock`;
  return `${cases}; ${stock}`;
}

/** Counts, windows and the partial week, for the row details. */
function detailText(r: Record<string, any>): string {
  const lines = [
    `Cases: ${fmtCount(r.cases_4w)} in the 4 weeks ${dayMonth(r.window_start)} to ${fmtDate(r.anchor_week_end)}, `
      + `${fmtCount(r.cases_prior_4w)} in the 4 weeks ${dayMonth(r.prior_start)} to ${dayMonth(r.prior_end)}.`,
  ];
  if (r.worst_commodity_name) {
    lines.push(`Stock: ${r.worst_commodity_name}, ${fmtNum(r.worst_mos, 1)} months of stock in the region, ${fmtMonth(r.stock_month)}.`);
  }
  if (r.hotspot_woreda_name) {
    lines.push(`Woreda with most cases: ${r.hotspot_woreda_name}, ${fmtCount(r.hotspot_cases_4w)} of the ${fmtCount(r.cases_4w)}.`);
  }
  if (numOrNull(r.cases_partial_week) !== null && r.partial_week_start) {
    lines.push(`Week of ${fmtDate(r.partial_week_start)} (partial: ${fmtCount(r.partial_week_days_in_period)} of 7 days `
      + `inside the reporting period, not compared): ${fmtCount(r.cases_partial_week)} cases.`);
  }
  return lines.join('\n');
}

const def: WidgetDef = {
  id: 'ov-act-first-woredas',
  reactsTo: ['geography', 'programme'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No priority concerns for the selected filters.'); return; }
    const t = ctx.theme;
    const linkColor = t.navy['700'] || t.ink[0];

    const shaped = rows.map((r: any) => ({
      rank: numOrNull(r.rank),
      priority: r.priority_band ?? null,
      region: r.region_id ? regionName(String(r.region_id)) : null,
      concern: r.disease_label ?? null,
      woreda: r.hotspot_woreda_name
        ? `${escHtml(r.hotspot_woreda_name)} (${fmtCount(r.hotspot_cases_4w)})` : null,
      evidence: escHtml(shortEvidence(r)),
      evidence_detail: detailText(r),
      _region: r.region_id ?? null,
      _programme: r.programme_id ?? null,
    }));

    const columns: TableColumn[] = [
      { id: 'rank', label: '#', cellClass: () => `font-weight:700;color:${t.ink[2]}` },
      { id: 'priority', label: 'Priority', format: 'pill', tone: PILL_TONE },
      { id: 'region', label: 'Region',
        cellClass: (v) => v != null ? `color:${linkColor};font-weight:600;cursor:pointer` : '' },
      { id: 'concern', label: 'Concern', cellClass: () => `font-weight:600;color:${t.ink[0]}` },
      { id: 'woreda', label: 'Woreda with most cases' },
      { id: 'evidence', label: 'Evidence', details: 'evidence_detail' },
    ];

    const first = rows[0] ?? {};
    const rules = `
      <p><strong>Immediate</strong>: cases rising and a response commodity under 1 month of stock in the region.</p>
      <p><strong>This week</strong>: cases rising and the lowest response commodity under 3 months of stock, or no response commodity tracked.</p>
      <p><strong>Monitor</strong>: every other region and disease.</p>
      <p><strong>Rising</strong>: at least 20% and at least 5 cases more than in the previous 4 weeks.</p>
      <p>Cases are IDSR weekly counts for whole weeks (Monday to Sunday). The week of ${escHtml(fmtDate(first.partial_week_start))}
      runs past the end of the reporting period, so it is shown in each row's details and not compared.
      Stock is months of stock at the month end. Rows are ordered by priority, then the fewest months of stock, then cases.</p>`;
    ctx.el.innerHTML = `
      <p style="font-size:.8rem;line-height:1.45;color:${t.ink[2]};margin:0 0 .35rem">
        Cases in the 4 weeks to ${escHtml(fmtDate(first.anchor_week_end))} against the 4 weeks before; stock ${escHtml(fmtMonth(first.stock_month))}.
      </p>
      ${detailsHtml({ label: 'How priorities are assigned', html: rules, className: 'ov-pc-rules' })}
      <div class="ov-pc-table" style="margin-top:.5rem"></div>`;
    const unbindRules = bindDetails(ctx.el.querySelector<HTMLElement>('.ov-pc-rules')!);

    // The region cell opens Disease scoped to that region and the concern's programme.
    const tableEl = ctx.el.querySelector<HTMLElement>('.ov-pc-table')!;
    tableEl.addEventListener('click', (e) => {
      const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('tbody td');
      if (!td || td.cellIndex !== 2) return;
      const name = (td.textContent || '').trim();
      const row = shaped.find(r => r.region === name && r.concern === (td.nextElementSibling?.textContent || '').trim());
      if (!row?._region) return;
      ctx.host.openPage('disease', { geography: String(row._region), ...(row._programme ? { programme: String(row._programme) } : {}) });
    });

    const unbindTable = paginatedTable(tableEl, shaped, columns, ctx.theme, { search: true, sort: true, pageSize: 12, defaultSortLabel: 'Sort: priority' });
    return () => { unbindRules(); unbindTable(); };
  },
};
export default def;
