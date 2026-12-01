/** Source pulse: one tile per feed, from bi_quality.mart_source_health. The
 *  tile is the live layout: logo, status dot, source name and one value. The
 *  value is reports received over reports expected in the feed's latest
 *  complete period where the feed has an expected-report count (DHIS2 HMIS,
 *  IDSR); otherwise the status word when the feed is not current (Not
 *  connected, Not loaded, Archive), else the latest month its data cover. A
 *  weekly feed whose last week runs past the reporting period end is dated by
 *  its complete weeks. The dot colour carries the status; the hover title
 *  gives the status, counts, period and dates. The reporting measure follows
 *  the region; freshness is per feed. */
import type { WidgetDef } from '../../runtime/types';
import { fmtCount, fmtDate, fmtMonth, fmtNum, numOrNull } from '../_shared/format';

// Source system logo where it has one (DHIS2, and IDSR which is reported
// through DHIS2; EthioEMR runs on OpenMRS); other ministry systems show the
// Ministry of Health emblem.
const SOURCE_LOGO: [RegExp, string][] = [
  [/dhis|idsr/i, 'dhis2.png'], [/emr/i, 'ethioemr.png'],
];
const logoFor = (src: string) => `/static/assets/sources/${SOURCE_LOGO.find(([re]) => re.test(src))?.[1] ?? 'moh.png'}`;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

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
 *  period and ends after it: the date its complete weeks run to, else null. */
const lastCompleteDay = (r: Record<string, unknown>): string | null => {
  const end = Date.parse(String(r.data_period_end ?? ''));
  const ref = Date.parse(String(r.reference_period_end ?? ''));
  if (isNaN(end) || isNaN(ref) || end <= ref || new Date(end).getUTCDay() !== 0) return null;
  const start = end - 6 * DAY;
  return start <= ref ? isoDay(start - DAY) : null;
};

// Status words shown as the value when the feed is not current.
const STATUS_VALUE = new Set(['Not connected', 'Not loaded', 'Archive']);

const def: WidgetDef = {
  id: 'ov-source-pulse',
  reactsTo: ['geography'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No source-quality rows in the current scope.'); return; }
    const t = ctx.theme;
    const dot: Record<string, string> = {
      'Current': t.status.good, 'Behind source': t.status.watch, 'Not connected': t.status.alert,
      'Archive': t.navy['500'], 'Not loaded': t.navy['500'],
    };
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;padding:2px;';
    for (const r of rows) {
      const src = String(r.source ?? '');
      const status = String(r.status ?? '');
      const pct = numOrNull(r.completeness_pct);
      const measured = pct !== null;
      const through = lastCompleteDay(r) ?? r.data_period_end;
      const value = measured ? `${fmtNum(pct, 1)}%`
        : STATUS_VALUE.has(status) ? status
        : through ? fmtMonth(String(through)) : 'No data';
      const tile = document.createElement('div');
      tile.title = [
        status,
        measured ? `${fmtCount(r.reports_received)} of ${fmtCount(r.reports_expected)} expected reports, ${periodLabel(r.latest_period)}` : '',
        r.snapshot_date ? `Registry snapshot ${fmtDate(r.snapshot_date)}`
          : r.data_period_start ? `Data ${fmtDate(r.data_period_start)} to ${fmtDate(through)}` : '',
        r.last_loaded_at ? `Loaded ${fmtDate(r.last_loaded_at)}` : '',
        r.status_reason ? String(r.status_reason) : '',
      ].filter(Boolean).join('\n');
      tile.style.cssText = `background:${t.paper};border-radius:14px;padding:.9rem 1rem;box-shadow:var(--shadow-1);display:flex;align-items:center;gap:.8rem;min-height:92px;min-width:0;box-sizing:border-box`;
      tile.innerHTML = `
        <img src="${logoFor(src)}" alt="" aria-hidden="true" style="width:26px;height:26px;object-fit:contain;flex-shrink:0">
        <div style="display:flex;flex-direction:column;gap:.3rem;min-width:0">
          <div style="display:flex;align-items:flex-start;gap:.4rem;font-size:.68rem;font-weight:600;text-transform:uppercase;letter-spacing:.06em;line-height:1.2;color:${t.ink[3]}">
            <span style="width:7px;height:7px;margin-top:.2em;border-radius:50%;background:${dot[status] ?? t.navy['500']};flex-shrink:0"></span>
            <span>${esc(src).replace(/([/-])/g, '$1<wbr>')}</span>
          </div>
          <div style="${measured ? 'font-size:1.1rem;font-weight:700;letter-spacing:-.01em' : 'font-size:.82rem;font-weight:600'};line-height:1.2;color:${measured ? t.ink[0] : t.ink[3]};font-variant-numeric:tabular-nums">${esc(value)}</div>
        </div>`;
      wrap.appendChild(tile);
    }
    ctx.el.appendChild(wrap);
  },
};
export default def;
