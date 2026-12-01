/** Observed and expected cases: bi_idsr.mart_ml_disease_input (+ml). Observed vs
 *  the detector's expected count with its expected range (mean +/- 1.96 SD), alarm
 *  threshold (mean + k SD, k from the detector's own rows, threshold_k) and
 *  flags, per week for the focal disease. Range, threshold and flag are the
 *  scope's own (gateway aggregation), not sums of woreda bounds.
 *  The fetcher returns every disease x week for the region and programme in
 *  scope; the widget shows one disease: the locked disease, else the disease
 *  with the most cases in the last complete week (within the programme when one
 *  is set, and the caption says so). The week after the last complete week is
 *  labelled partial and carries no flag. A week without an observation is a
 *  gap, never 0. */
import type { WidgetDef, WidgetCtx } from '../../runtime/types';
import { timeSeriesBand, type SignalSeries } from '../_shared/charts';
import { DISEASE_NAME, PROGRAMMES, periodWeeks, signalModelId, isoWeekOrd } from '../_shared/reference';
import { escHtml, detailsHtml, bindDetails } from '../_shared/details';
import { fmtIsoWeek } from '../_shared/format';

const MODEL_OPTS = [
  { id: 'ears_c1', label: 'EARS endemic channel' },
  { id: 'farrington', label: 'Farrington-style' },
  { id: 'seasonal_naive', label: 'Seasonal profile' },
  // The climate-adjusted detector (ewars_lite) is left out until its baseline is
  // fixed: after the 2026-12-01 retrain its expected value still equals the
  // observed count on 98% of weeks.
];

/** Pick the focal disease's series from the flat rows. */
function pickSeries(rows: Record<string, any>[], programme: string): { label: string; series: SignalSeries; thresholdK: number | null; diseases: number; byProgramme: boolean } | null {
  const weekOf = (r: any) => r.iso_week ?? (r.year != null && r.week != null ? `${r.year}-W${String(r.week).padStart(2, '0')}` : '');
  const byLabel: Record<string, any[]> = {};
  rows.forEach(r => { const l = String(r.disease_label ?? DISEASE_NAME[r.disease_code] ?? r.disease_code ?? '-'); (byLabel[l] ||= []).push(r); });
  const isProgramme = PROGRAMMES.some((p: { code: string }) => p.code === programme);
  // A disease key (not a programme code) locks the chart to that disease.
  const locked = programme !== 'all' && !isProgramme;
  const stem = (locked ? (DISEASE_NAME[programme] || programme) : '').toLowerCase().split(' ')[0];
  let label = stem ? Object.keys(byLabel).find(l => l.toLowerCase().includes(stem)) : undefined;
  if (!label) {
    if (locked) return null;   // honour the lock: no live match gives an empty chart
    // the most cases in the last complete week (the partial week is not compared)
    let best = -1;
    for (const l of Object.keys(byLabel)) {
      const done = byLabel[l].filter(r => !r.is_partial_week && r.observed != null)
        .sort((a, b) => isoWeekOrd(weekOf(a)) - isoWeekOrd(weekOf(b)));
      const v = done.length ? Number(done[done.length - 1].observed) : -1;
      if (v > best) { best = v; label = l; }
    }
  }
  if (!label) return null;
  const rs = byLabel[label].slice().sort((a, b) => isoWeekOrd(weekOf(a)) - isoWeekOrd(weekOf(b)));
  const num = (v: any) => (v == null ? null : +v);
  const series: SignalSeries = {
    weeks: rs.map(r => r.is_partial_week ? `${fmtIsoWeek(weekOf(r))} (partial)` : fmtIsoWeek(weekOf(r))),
    observed: rs.map(r => num(r.observed)),
    predicted: rs.map(r => num(r.pred_cases_mean)),
    lwr: rs.map(r => { const v = num(r.pred_cases_lwr95); return v == null ? null : Math.max(0, v); }),
    upr: rs.map(r => num(r.pred_cases_upr95)),
    threshold: rs.map(r => num(r.alarm_threshold)),
    // A week without an observation, or the partial week, has no flag.
    alarm: rs.map(r => r.alarm_flag != null && !!+r.alarm_flag),
  };
  // The detector's threshold multiplier (k in mean + k SD), from its own rows.
  const kRow = rs.find(r => r.threshold_k != null && Number.isFinite(+r.threshold_k));
  return { label, series, thresholdK: kRow ? +kRow.threshold_k : null,
    diseases: Object.keys(byLabel).length, byProgramme: isProgramme };
}

const def: WidgetDef = {
  id: 'dz-signal-chart',
  reactsTo: ['geography', 'programme', 'period'],
  render(ctx: WidgetCtx) {
    let model = 'ears_c1', showCI = true, showAlarms = true;
    let chartCleanup: (() => void) | undefined;

    ctx.el.innerHTML = `
      <div class="local-controls">
        <span class="lc-label">Detection model</span>
        <select class="dz-sig-model">${MODEL_OPTS.map(m => `<option value="${m.id}">${m.label}</option>`).join('')}</select>
        <span class="lc-spacer"></span>
        <span class="lc-toggle active" data-tog="alarms">Mark alarms</span>
        <span class="lc-toggle active" data-tog="ci">Expected range, mean ± 1.96 SD</span>
      </div>
      <div class="dz-sig-mount"></div>
      <div class="dz-sig-cap text-xs muted mt-sm"></div>
      <div class="dz-sig-how" style="margin-top:.35rem">${detailsHtml({ label: 'How alarms are marked', html: `
        <p>The detector's expected count, range and threshold are summed over the woredas in the selected area; the threshold is the detector's mean plus k standard deviations, with k from its own run (shown in the legend).</p>
        <p>A week is marked when this area's total is above that threshold. It is not "any woreda in alarm".</p>
        <p>The last week shown runs past the end of the reporting period; it is labelled partial and is not marked.</p>` })}</div>`;
    const unbindHow = bindDetails(ctx.el.querySelector<HTMLElement>('.dz-sig-how')!);
    const mount = ctx.el.querySelector('.dz-sig-mount') as HTMLElement;
    const cap = ctx.el.querySelector('.dz-sig-cap') as HTMLElement;

    const draw = async () => {
      if (chartCleanup) { chartCleanup(); chartCleanup = undefined; }
      mount.innerHTML = '<p class="muted" style="padding:1rem">Loading</p>';
      try {
        const rows = await ctx.fetchData({ model: signalModelId(model) });
        mount.innerHTML = '';
        const picked = rows && rows.length ? pickSeries(rows, ctx.filters.programme) : null;
        if (!picked) { mount.innerHTML = '<div class="widget-empty">No signal series for the current scope.</div>'; cap.textContent = ''; return; }
        const N = periodWeeks(ctx.filters.period);
        const s = picked.series;
        const sliced: SignalSeries = {
          weeks: s.weeks.slice(-N), observed: s.observed.slice(-N), predicted: s.predicted.slice(-N),
          lwr: s.lwr.slice(-N), upr: s.upr.slice(-N), threshold: s.threshold.slice(-N), alarm: s.alarm.slice(-N),
        };
        chartCleanup = timeSeriesBand(mount, sliced, ctx.theme, { showCI, showAlarms, thresholdK: picked.thresholdK });
        const why = picked.byProgramme && picked.diseases > 1
          ? `, the programme's disease with the most cases in the last complete week` : '';
        cap.innerHTML = `Focal disease: <strong>${escHtml(picked.label)}</strong>${why}.`;
      } catch {
        // Never leave the "Loading" placeholder stuck if pickSeries/chart render throws.
        mount.innerHTML = '<div class="widget-empty">Could not load the alarm signal. Please try again.</div>';
        cap.textContent = '';
      }
    };

    (ctx.el.querySelector('.dz-sig-model') as HTMLSelectElement).onchange = (e) => { model = (e.target as HTMLSelectElement).value; draw(); };
    ctx.el.querySelectorAll<HTMLElement>('[data-tog]').forEach(t => {
      t.onclick = () => {
        const on = t.classList.toggle('active');
        if (t.dataset.tog === 'alarms') showAlarms = on; else showCI = on;
        draw();
      };
    });
    draw();
    return () => { unbindHow(); if (chartCleanup) chartCleanup(); };
  },
};
export default def;
