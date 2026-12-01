/**
 * EMR and DHIS2 rates by region (Service, source comparison). Two observed rates per
 * reporting facility-month, averaged over the period window: DHIS2 reported and EMR recorded.
 * Rows are region x indicator pairs (the comparison grain: the EMR fixture facilities are not
 * in the DHIS2 org tree), so this compares sources, not expected against actual.
 * Agreement = smaller / larger rate; Difference = EMR minus DHIS2, signed, with Direction
 * saying which source is higher. Severity bands match the agreement card: OK 80% or more,
 * Watch 60 to 79%, Alert under 60%. All rows in scope arrive, worst agreement first.
 * DATA CONTRACT: region · indicator · agreement_ratio_pct · dhis2_rate:int · emr_rate:int ·
 *   difference:int · direction · severity. reactsTo: geography · programme · period.
 */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import type { TableColumn } from '../_shared/charts';
import { paginatedTable } from '../_shared/charts';
import { fmtCount, numOrNull } from '../_shared/format';

const SEV_TONE: Record<string, string> = { Alert: 'alert', Watch: 'watch', OK: 'good' };

const def: WidgetDef = {
  id: 'sv-data-trust-table',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx: WidgetCtx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No reported-vs-recorded rows for the selected filters.'); return; }

    const shaped = rows.map(r => {
      const diff = numOrNull(r.difference);
      return {
        region: r.region ?? null,
        indicator: r.indicator ?? null,
        agreement: numOrNull(r.agreement_ratio_pct),
        dhis2: numOrNull(r.dhis2_rate ?? r.expected_dhis2) === null ? null : fmtCount(r.dhis2_rate ?? r.expected_dhis2),
        emr: numOrNull(r.emr_rate ?? r.actual_emr) === null ? null : fmtCount(r.emr_rate ?? r.actual_emr),
        difference: diff === null ? null : `${diff > 0 ? '+' : ''}${diff}`,
        direction: r.direction ?? null,
        severity: r.severity ?? null,
      };
    });
    const columns: TableColumn[] = [
      { id: 'region', label: 'Region' },
      { id: 'indicator', label: 'Indicator' },
      { id: 'agreement', label: 'Agreement ratio', format: 'pct' },
      { id: 'dhis2', label: 'DHIS2 rate per facility-month' },
      { id: 'emr', label: 'EMR rate per facility-month' },
      { id: 'difference', label: 'Difference, EMR minus DHIS2' },
      { id: 'direction', label: 'Direction' },
      { id: 'severity', label: 'Severity', format: 'pill', tone: SEV_TONE },
    ];

    ctx.el.innerHTML = `
      <div class="sv-dt-tbl"></div>`;
    const mount = ctx.el.querySelector<HTMLElement>('.sv-dt-tbl')!;
    return paginatedTable(mount, shaped, columns, ctx.theme, { search: true, sort: true });
  },
};
export default def;
