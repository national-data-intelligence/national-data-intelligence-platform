/** Source pulse — per-source trust tiles from bi_quality.mart_data_quality.
 *  DW-unique by construction: only the warehouse sees every feed side by
 *  side. Completeness graded against the HLR §3.2.4 reporting norms
 *  (≥90 ok / 80–90 watch / <80 poor); sources without a computed metric show
 *  an honest "no metric" state, never a fabricated score.
 *
 *  Each tile is the source's latest period (pooled in the gateway), so the %
 *  and the count under it describe the same slice. A source with no
 *  expected-report count shows its count alone (never "/ 0"), named in the
 *  source's own unit. The hover title says what the source is and what the
 *  % measures. */
import type { WidgetDef } from '../../runtime/types';

const CHIP: Record<string, string> = {
  ok: 'var(--good)', watch: 'var(--watch)', poor: 'var(--alert)',
  no_metric: 'var(--ink-4, #9ca3af)',
};

/** Display name per mart source label. The mart's 'EWARS/Climate' row is the
 *  IDSR weekly case feed held in DHIS2 (no EWARS system is connected). */
const NAME: Record<string, string> = { 'EWARS/Climate': 'IDSR weekly' };

/** What one counted record is, per source. */
const UNIT: Record<string, string> = {
  DHIS2: 'reports', HCMIS: 'stock events', EthioEMR: 'encounters', MFR: 'registry records',
  'EWARS/Climate': 'cases', 'eLMIS-hist': 'requisitions', mBrana: 'stock reports',
};

/** One-line source description + what the % measures (hover title). */
const ABOUT: Record<string, string> = {
  DHIS2: 'DHIS2 national HMIS. %: facility reports received against expected, latest month.',
  HCMIS: 'HCMIS warehouse stock system. %: catalogue items with a stock event, latest month.',
  EthioEMR: 'EthioEMR electronic medical records (FHIR encounters). %: encounters carrying a facility reference, latest month.',
  MFR: 'Master Facility Registry. %: registry records carrying a national facility id.',
  'EWARS/Climate': 'IDSR weekly case reports held in DHIS2. No expected-report schedule yet, so no completeness %.',
  'eLMIS-hist': 'Historical eLMIS requisitions (Zambia extract, 2017 to 2018). No expected-report schedule, so no completeness %.',
  mBrana: 'mBrana USSD stock reports. %: facilities logging against the registered USSD facilities.',
};

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const def: WidgetDef = {
  id: 'ov-source-pulse',
  reactsTo: ['geography'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No source-quality rows in the current scope.'); return; }
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;padding:2px;';
    for (const r of rows) {
      const src = String(r.source);
      const status = String(r.status ?? 'no_metric');
      const color = CHIP[status] ?? CHIP.no_metric;
      const compl = r.completeness_pct == null ? '-' : `${Number(r.completeness_pct).toFixed(1)}%`;
      const unit = UNIT[src] ?? 'records';
      const reports = r.reports_received == null ? ''
        : r.reports_expected == null
          ? `${Number(r.reports_received).toLocaleString()} ${unit}`
          : `${Number(r.reports_received).toLocaleString()} / ${Number(r.reports_expected).toLocaleString()} ${unit}`;
      const tile = document.createElement('div');
      if (ABOUT[src]) tile.title = ABOUT[src];
      // Borderless soft card (owner: cards never have borders; the status colour
      // moves from a left-accent border to a small dot).
      tile.style.cssText =
        'border-radius:12px;box-shadow:0 1px 2px rgba(15,23,42,.05),0 5px 16px rgba(15,23,42,.045);' +
        'padding:12px 14px;display:flex;flex-direction:column;gap:3px;background:var(--paper);';
      tile.innerHTML =
        `<span style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3,#667085);display:flex;align-items:center;gap:6px"><span style="width:7px;height:7px;border-radius:50%;background:${color};flex:none"></span>${esc(NAME[src] ?? src)}</span>` +
        `<span style="font-size:22px;font-weight:650;color:${status === 'no_metric' ? 'var(--ink-3,#667085)' : 'var(--ink)'};">${compl}</span>` +
        `<span style="font-size:11px;color:var(--ink-3,#667085);">${esc(reports)}</span>` +
        `<span style="font-size:11px;color:var(--ink-4,#9ca3af);">latest ${esc(r.latest_period ?? '-')}, ` +
        `<span style="color:${color};font-weight:600;">${status.replace('_', ' ')}</span></span>`;
      wrap.appendChild(tile);
    }
    ctx.el.appendChild(wrap);
  },
};
export default def;
