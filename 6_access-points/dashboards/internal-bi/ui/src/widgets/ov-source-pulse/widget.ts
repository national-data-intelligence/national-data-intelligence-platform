/** Source pulse — per-source trust tiles from bi_quality.mart_data_quality.
 *  DW-unique by construction: only the warehouse sees every feed side by
 *  side. Completeness graded against the HLR §3.2.4 reporting norms
 *  (≥90 ok / 80–90 watch / <80 poor); sources without a computed metric show
 *  an honest "no metric" state, never a fabricated score.
 *  Each tile is the source's latest period, reports received over reports
 *  expected, pooled in the gateway. A source with no expected count reads
 *  "Not measured"; the hover title gives the counts and the period. */
import type { WidgetDef } from '../../runtime/types';
import { fmtCount } from '../_shared/format';


// Source system → its own recognisable logo where it has one (DHIS2, and IDSR
// which is reported through DHIS2; EthioEMR runs on OpenMRS and carries its
// mark); ministry systems without a public logo (MFR, HCMIS, eLMIS) show the
// Ministry of Health emblem.
const SOURCE_LOGO: [RegExp, string][] = [
  [/dhis|idsr/i, 'dhis2.png'], [/emr/i, 'ethioemr.png'],
];
const logoFor = (src: string) => `/static/assets/sources/${SOURCE_LOGO.find(([re]) => re.test(src))?.[1] ?? 'moh.png'}`;

const def: WidgetDef = {
  id: 'ov-source-pulse',
  reactsTo: ['geography'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No source-quality rows in the current scope.'); return; }
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;padding:2px;';
    for (const r of rows) {
      const status = String(r.status ?? 'no_metric');
      const t = ctx.theme;
      const color = status === 'ok' ? t.status.good : status === 'watch' ? t.status.watch
        : status === 'poor' ? t.status.alert : t.navy['500'];
      const measured = r.completeness_pct != null;
      const compl = measured ? `${Number(r.completeness_pct).toFixed(1)}%` : 'Not measured';
      const src = String(r.source);
      const tile = document.createElement('div');
      tile.title = [
        measured ? `${fmtCount(r.reports_received)} of ${fmtCount(r.reports_expected)} expected reports`
                 : 'No expected-report count for this source',
        r.latest_period ? `Latest period ${r.latest_period}` : '',
      ].filter(Boolean).join('\n');
      tile.style.cssText = `background:${t.paper};border-radius:14px;padding:.9rem 1rem;box-shadow:var(--shadow-1);display:flex;align-items:center;gap:.8rem;min-height:92px;min-width:0;box-sizing:border-box`;
      tile.innerHTML = `
        <img src="${logoFor(src)}" alt="" aria-hidden="true" style="width:26px;height:26px;object-fit:contain;flex-shrink:0">
        <div style="display:flex;flex-direction:column;gap:.3rem;min-width:0">
          <div style="display:flex;align-items:flex-start;gap:.4rem;font-size:.68rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;line-height:1.2;color:${t.ink[3]}">
            <span style="width:7px;height:7px;margin-top:.2em;border-radius:50%;background:${color};flex-shrink:0" title="${status.replace('_', ' ')}"></span>
            <span>${src.replace(/([/-])/g, '$1<wbr>')}</span>
          </div>
          <div style="${measured ? 'font-size:1.1rem;font-weight:700;letter-spacing:-.01em' : 'font-size:.82rem;font-weight:600'};line-height:1.2;color:${measured ? t.ink[0] : t.ink[3]};font-variant-numeric:tabular-nums">${compl}</div>
        </div>`;
      wrap.appendChild(tile);
    }
    ctx.el.appendChild(wrap);
  },
};
export default def;
