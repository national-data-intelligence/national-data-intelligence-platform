/** Source feeds: one tile per feed with honest freshness from
 *  bi_quality.mart_source_health (status, data period, last loaded, source last
 *  changed) and, where the feed has an expected-report count (DHIS2 HMIS,
 *  IDSR), reports received over reports expected in its latest complete period.
 *  Status comes from the rule written in the model: a data period that ends with
 *  the reporting period is never a fault. MFR reads Not connected with its
 *  registry snapshot date. The eLMIS history archive is not on this strip.
 *  Freshness is per feed (national); the reporting measure follows the region.
 *  A weekly feed whose last week runs past the reporting period end shows its
 *  complete weeks, with that week labelled partial as on the disease summaries. */
import type { WidgetDef } from '../../runtime/types';
import { fmtCount, fmtDate, fmtMonth, fmtNum, numOrNull } from '../_shared/format';
import { detailsHtml, bindDetails, escHtml } from '../_shared/details';

// Source system logo where it has one (DHIS2, and IDSR which is reported
// through DHIS2; EthioEMR runs on OpenMRS); other ministry systems show the
// Ministry of Health emblem.
const SOURCE_LOGO: [RegExp, string][] = [
  [/dhis|idsr/i, 'dhis2.png'], [/emr/i, 'ethioemr.png'],
];
const logoFor = (src: string) => `/static/assets/sources/${SOURCE_LOGO.find(([re]) => re.test(src))?.[1] ?? 'moh.png'}`;

/** "2026-06" -> "Jun 2026"; "2026-W26" -> "week of 22 Jun 2026" (ISO week Monday). */
const periodLabel = (p: unknown): string => {
  const s = String(p ?? '');
  const w = /^(\d{4})-W(\d{2})$/.exec(s);
  if (w) {
    const y = Number(w[1]), wk = Number(w[2]);
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000 + (wk - 1) * 7 * 86400000);
    return `week of ${fmtDate(monday.toISOString().slice(0, 10))}`;
  }
  return /^\d{4}-\d{2}$/.test(s) ? fmtMonth(s) : s;
};

const DAY = 86400000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** A weekly feed whose last week (Monday to Sunday) starts inside the reporting
 *  period and ends after it holds a partial week, labelled as the disease
 *  summaries label it: complete weeks to the Sunday before, and the week of
 *  <Monday> apart. Returns null when the data end inside the reporting period. */
const partialWeek = (r: Record<string, unknown>): { lastFull: string; start: string } | null => {
  const end = Date.parse(String(r.data_period_end ?? ''));
  const ref = Date.parse(String(r.reference_period_end ?? ''));
  if (isNaN(end) || isNaN(ref) || end <= ref || new Date(end).getUTCDay() !== 0) return null;
  const start = end - 6 * DAY;
  return start <= ref ? { lastFull: isoDay(start - DAY), start: isoDay(start) } : null;
};

const def: WidgetDef = {
  id: 'ov-source-pulse',
  reactsTo: ['geography'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No source feeds in the current scope.'); return; }
    const t = ctx.theme;
    const dot: Record<string, string> = {
      'Current': t.status.good, 'Behind source': t.status.watch, 'Not connected': t.status.alert,
      'Archive': t.ink[3], 'Not loaded': t.ink[3],
    };
    // One anatomy per tile: name, status dot and word; the value slot (the
    // reporting % when measured, else the date the data run to); one muted line.
    // The full dates per feed sit in the details table under the strip.
    const tiles = rows.map(r => {
      const src = String(r.source ?? '');
      const status = String(r.status ?? '');
      const pct = numOrNull(r.completeness_pct);
      const pw = partialWeek(r);
      const value = pct !== null ? `${fmtNum(pct, 1)}%`
        : r.snapshot_date ? `Snapshot ${fmtDate(r.snapshot_date)}`
        : pw ? `To ${fmtDate(pw.lastFull)}`
        : r.data_period_end ? `To ${fmtDate(r.data_period_end)}` : 'No data';
      const partialLine = pct === null && pw ? `Week of ${fmtDate(pw.start)} (partial)` : '';
      const line = pct !== null
        ? `${fmtCount(r.reports_received)} of ${fmtCount(r.reports_expected)}, ${periodLabel(r.latest_period)}`
        : r.last_loaded_at ? `Loaded ${fmtDate(r.last_loaded_at)}` : 'Never loaded';
      const unit = pct === null ? '' : /idsr/i.test(src) ? 'Woreda weekly reports received of those expected' : 'Facility-indicator reports received of those expected';
      const title = [unit, r.status_reason, r.data_period_note, r.source_last_changed_note].filter(Boolean).join('\n');
      return `
        <div title="${escHtml(title)}" style="background:${t.paper};border-radius:14px;padding:.8rem .8rem;box-shadow:var(--shadow-1);display:flex;align-items:flex-start;gap:.6rem;min-width:0;min-height:92px;box-sizing:border-box">
          <img src="${logoFor(src)}" alt="" aria-hidden="true" style="width:22px;height:22px;object-fit:contain;flex-shrink:0;margin-top:.1rem">
          <div style="display:flex;flex-direction:column;gap:.25rem;min-width:0">
            <div style="display:flex;align-items:center;gap:.35rem;flex-wrap:wrap;font-size:.66rem;font-weight:600;line-height:1.2;color:${t.ink[3]}">
              <span style="width:7px;height:7px;border-radius:50%;background:${dot[status] ?? t.ink[3]};flex-shrink:0"></span>
              <span style="text-transform:uppercase;letter-spacing:.06em">${escHtml(src)}</span><span style="color:${t.ink[2]}">${escHtml(status)}</span>
            </div>
            <div style="${pct !== null ? 'font-size:1.1rem;font-weight:700' : 'font-size:.82rem;font-weight:600'};line-height:1.2;color:${t.ink[0]};font-variant-numeric:tabular-nums">${escHtml(value)}</div>
            ${partialLine ? `<div style="font-size:.7rem;line-height:1.3;color:${t.ink[3]}">${escHtml(partialLine)}</div>` : ''}
            <div style="font-size:.7rem;line-height:1.3;color:${t.ink[3]}">${escHtml(line)}</div>
          </div>
        </div>`;
    }).join('');
    const dates = `<table class="dash" style="margin:.2rem 0 .6rem;font-size:.74rem"><thead><tr><th>Source</th><th>Status</th><th>Data period</th><th>Last loaded</th><th>Source last changed</th></tr></thead><tbody>`
      + rows.map(r => `<tr><td>${escHtml(r.source)}</td><td>${escHtml(r.status)}</td>`
        + `<td>${escHtml(r.snapshot_date ? `Registry snapshot ${fmtDate(r.snapshot_date)}`
          : !r.data_period_start ? 'No data held'
          : partialWeek(r) ? `${fmtDate(r.data_period_start)} to ${fmtDate(partialWeek(r)!.lastFull)}; week of ${fmtDate(partialWeek(r)!.start)} (partial, ends after the reporting period)`
          : `${fmtDate(r.data_period_start)} to ${fmtDate(r.data_period_end)}`)}</td>`
        + `<td>${escHtml(r.last_loaded_at ? fmtDate(r.last_loaded_at) : 'Never')}</td>`
        + `<td>${escHtml(r.source_last_changed_at ? fmtDate(r.source_last_changed_at) : 'Not reported by the source')}</td></tr>`).join('')
      + `</tbody></table>`;
    const ref = rows[0] ?? {};
    const rules = `${dates}
      <p>Each feed's status follows the first rule that applies:</p>
      <p><strong>Not loaded</strong>: the warehouse holds no rows for the feed.</p>
      <p><strong>Archive</strong>: its data period ends before the reporting period (${escHtml(fmtDate(ref.reference_period_start))} to ${escHtml(fmtDate(ref.reference_period_end))}) starts.</p>
      <p><strong>Not connected</strong>: the latest copy into the warehouse did not include the feed, so the warehouse keeps its last copy.</p>
      <p><strong>Behind source</strong>: the source changed after the warehouse last loaded it.</p>
      <p><strong>Current</strong>: otherwise. A data period that ends with the reporting period is not a fault.</p>
      <p><strong>Loaded</strong> is the newest load time on the feed's records in the warehouse. <strong>Source changed</strong> is the newest change time the source stamps on its records, where it stamps one.
      The reporting figure is reports received over reports expected in the feed's latest complete period: DHIS2 HMIS facility reports per indicator, IDSR woreda weekly reports.</p>`;
    const regionNote = ctx.filters.geography && ctx.filters.geography !== 'all'
      ? `<p style="margin:0 0 .45rem;font-size:.74rem;color:${t.ink[3]}">Status, period and load dates are for the whole feed; the reporting figures follow the region.</p>` : '';
    ctx.el.innerHTML = `${regionNote}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;padding:2px">${tiles}</div>
      <div class="ov-sp-rules" style="margin-top:.55rem">${detailsHtml({ label: 'Feed dates and how status is assigned', html: rules })}</div>`;
    return bindDetails(ctx.el.querySelector<HTMLElement>('.ov-sp-rules')!);
  },
};
export default def;
