/** Cases and synthetic climate by week: bi_idsr.mart_idsr_climate_drivers
 *  (region x week, zero-filled calendar weeks). Cases are summed over the scope;
 *  the climate value is the mean of the regions in scope. One climate variable
 *  at a time (local selector), on its own labelled axis. The week that runs past
 *  the reporting period end is labelled partial. */
import type { WidgetDef } from '../../runtime/types';
import { dualAxisBarLine } from '../_shared/charts';
import { isClimateSensitive, periodWeeks, regionName, PROGRAMMES } from '../_shared/reference';
import { fmtIsoWeek } from '../_shared/format';

const VARS = [
  { id: 'rain', col: 'rainfall_mm', label: 'Rainfall', unit: 'mm' },
  { id: 'temp', col: 'temp_celsius', label: 'Temperature', unit: '°C' },
  { id: 'hum', col: 'humidity_pct', label: 'Humidity', unit: '%' },
] as const;

const def: WidgetDef = {
  id: 'dz-climate-ts',
  reactsTo: ['geography', 'programme', 'period'],
  async render(ctx) {
    if (!isClimateSensitive(ctx.filters.programme)) {
      ctx.empty('Climate drivers apply to climate-sensitive programmes and diseases.'); return;
    }
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No climate-driver data for the current scope.'); return; }
    // No weather value on any row means the climate feed is not flowing.
    if (!rows.some(r => r.rainfall_mm != null || r.temp_celsius != null || r.humidity_pct != null)) {
      ctx.empty('Climate feed not connected'); return;
    }
    type Wk = { start: string; partial: boolean; cases: number; v: Record<string, number[]> };
    const byWeek: Record<string, Wk> = {};
    const regions = new Set<string>();
    for (const r of rows) {
      const wk = String(r.iso_week ?? r.week_start ?? '');
      const b = (byWeek[wk] ||= { start: String(r.week_start ?? wk), partial: false, cases: 0, v: { rainfall_mm: [], temp_celsius: [], humidity_pct: [] } });
      b.cases += Number(r.cases ?? 0);
      if (r.is_partial_week === true) b.partial = true;
      if (r.region_id) regions.add(String(r.region_id));
      for (const c of Object.keys(b.v)) if (r[c] != null) b.v[c].push(+r[c]);
    }
    const N = periodWeeks(ctx.filters.period);
    const weeks = Object.keys(byWeek).sort((a, b) => byWeek[a].start.localeCompare(byWeek[b].start)).slice(-N);
    if (!weeks.length) { ctx.empty('No climate-driver data for the current scope.'); return; }
    const avg = (a: number[]) => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : null);
    const t = ctx.theme;
    const f = ctx.filters;
    const prog = f.programme && f.programme !== 'all'
      ? (PROGRAMMES.find((p: { code: string; name: string }) => p.code === f.programme)?.name ?? f.programme) : 'all diseases';
    const geo = regions.size === 1 ? regionName([...regions][0]) : `mean of ${regions.size} regions`;
    const label = (w: string) => `${fmtIsoWeek(w)}${byWeek[w].partial ? ' (partial)' : ''}`;
    let pick: typeof VARS[number] = VARS[0];
    let dispose: (() => void) | undefined;

    ctx.el.style.display = 'flex';
    ctx.el.style.flexDirection = 'column';
    ctx.el.innerHTML = `
      <p class="cl-sub" style="margin:0 0 .35rem;font-size:.76rem;line-height:1.4;color:${t.ink[2]}"></p>
      <div class="local-controls">
        <span class="lc-label">Climate variable</span>
        <select class="cl-var">${VARS.map(v => `<option value="${v.id}">${v.label}</option>`).join('')}</select>
      </div>
      <div class="cl-mount" style="flex:1;min-height:280px"></div>`;
    const mount = ctx.el.querySelector('.cl-mount') as HTMLElement;
    const sub = ctx.el.querySelector('.cl-sub') as HTMLElement;
    const draw = () => {
      if (dispose) dispose();
      mount.innerHTML = '';
      sub.textContent = `Weekly cases (${prog}) and ${pick.label.toLowerCase()}, ${geo}, ${fmtIsoWeek(weeks[0])} to ${label(weeks[weeks.length - 1])}`;
      dispose = dualAxisBarLine(mount, {
        weeks: weeks.map(label),
        cases: weeks.map(w => byWeek[w].cases),
        lines: [{ name: `${pick.label} (${pick.unit})`, data: weeks.map(w => avg(byWeek[w].v[pick.col]) as number), color: t.navy['500'] }],
      }, t, { fill: true, leftAxisName: 'Cases', rightAxisName: `${pick.label} (${pick.unit})` });
    };
    (ctx.el.querySelector('.cl-var') as HTMLSelectElement).onchange = (e) => {
      pick = VARS.find(v => v.id === (e.target as HTMLSelectElement).value) ?? VARS[0];
      draw();
    };
    draw();
    return () => { if (dispose) dispose(); };
  },
};
export default def;
