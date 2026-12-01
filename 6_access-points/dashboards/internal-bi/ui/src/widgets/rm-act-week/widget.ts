/** Outbreaks and response stock (Where to intervene). One group per CONCERN
 *  (region x disease) from bi_supply.mart_supply_outbreak_response: the
 *  concern's priority, cases and a short reason are shown once (the full
 *  reason behind a Details control), and each response commodity under it
 *  carries its OWN stock status. "Concern priority: Immediate" is the
 *  concern's band (mart_priority_concern, the Overview's rules); "Commodity
 *  status: Stockout / Critical / Tight / OK" is the commodity's months of
 *  stock in the region. Case totals are never added across commodities.
 *  Groups arrive ordered from the gateway (band, lowest stock, cases); the
 *  table pages by concern. supply_status 'no_countermeasure' is an honest
 *  absence (no tracked commodity answers that disease). */
import type { WidgetDef } from '../../runtime/types';
import { regionName } from '../_shared/reference';
import { numOrNull, fmtNum, fmtDate } from '../_shared/format';
import { detailsCellHtml, bindDetails, escHtml } from '../_shared/details';

const BAND_TONE: Record<string, string> = { Immediate: 'alert', 'This week': 'watch', Monitor: 'neutral' };
// Commodity status: semantic, and never the same token as the concern band
// would suggest by accident (a stockout is the alert token on the commodity).
const STATUS_TONE: Record<string, string> = { stockout: 'alert', critical: 'alert', tight: 'watch', ok: 'good' };
const STATUS_LABEL: Record<string, string> = { stockout: 'Stockout', critical: 'Critical', tight: 'Tight', ok: 'OK', no_countermeasure: 'None tracked' };
const PAGE = 8;

interface Group { key: string; head: Record<string, any>; items: Record<string, any>[] }

const def: WidgetDef = {
  id: 'rm-act-week',
  reactsTo: ['geography', 'programme'],
  async render(ctx) {
    const rows = await ctx.fetchData();
    if (!rows || !rows.length) { ctx.empty('No active outbreak signal in the current scope.'); return; }
    const t = ctx.theme;
    const groups: Group[] = [];
    const byKey = new Map<string, Group>();
    for (const r of rows) {
      const key = String(r.concern_key ?? `${r.region_id}-${r.disease_code}`);
      let g = byKey.get(key);
      if (!g) { g = { key, head: r, items: [] }; byKey.set(key, g); groups.push(g); }
      g.items.push(r);
    }
    const weekEnd = rows.find(r => r.anchor_week_end)?.anchor_week_end;
    const casesLabel = weekEnd ? `Cases, 4 weeks to ${fmtDate(weekEnd).replace(/ \d{4}$/, '')}` : 'Cases, last 4 weeks';

    const shortReason = (h: Record<string, any>): string => {
      const ch = numOrNull(h.change_pct);
      const prior = numOrNull(h.cases_prior_4w);
      const trend = ch == null ? '' : ch > 0 ? `Up ${Math.round(ch)}%` : ch < 0 ? `Down ${Math.round(-ch)}%` : 'Level';
      const worst = h.items?.[0] as Record<string, any> | undefined;
      const stock = worst && worst.commodity_name && numOrNull(worst.mos) != null
        ? `${worst.commodity_name} ${fmtNum(worst.mos)} months` : '';
      return [trend && prior != null ? `${trend} on ${prior.toLocaleString()} before` : trend, stock].filter(Boolean).join('; ');
    };

    let page = 0, q = '';
    ctx.el.innerHTML = `
      <div class="local-controls"><span class="search-row" style="max-width:220px"><span class="search-ico"><svg class="ico ico-sm"><use href="#i-search"/></svg></span><input type="text" class="search-input rm-aw-q" placeholder="Search..."></span></div>
      <div class="rm-aw-body"></div>`;
    const body = ctx.el.querySelector('.rm-aw-body') as HTMLElement;
    const pill = (tok: string, text: string) => `<span class="pill ${tok}">${escHtml(text)}</span>`;
    const draw = () => {
      const view = q ? groups.filter(g => [regionName(g.head.region_id), g.head.disease_label, ...g.items.map(i => i.commodity_name)]
        .some(v => String(v ?? '').toLowerCase().includes(q))) : groups;
      const pages = Math.max(1, Math.ceil(view.length / PAGE));
      if (page >= pages) page = pages - 1;
      const slice = view.slice(page * PAGE, page * PAGE + PAGE);
      const trs = slice.map(g => {
        const h = g.head;
        const n = g.items.length;
        const band = String(h.priority_band ?? '');
        const reason = shortReason({ ...h, items: g.items });
        const head = `
          <td rowspan="${n}" style="vertical-align:top">${band ? pill(BAND_TONE[band] ?? 'neutral', band) : ''}</td>
          <td rowspan="${n}" style="vertical-align:top;font-weight:600;color:${t.ink[0]}">${escHtml(regionName(h.region_id))}</td>
          <td rowspan="${n}" style="vertical-align:top">${escHtml(h.disease_label ?? h.disease_code ?? '')}</td>
          <td rowspan="${n}" class="num" style="vertical-align:top">${numOrNull(h.cases_4w) == null ? '' : Number(h.cases_4w).toLocaleString()}</td>
          <td rowspan="${n}" style="vertical-align:top;max-width:260px">${h.priority_reason ? detailsCellHtml({ summary: escHtml(reason), text: String(h.priority_reason) }) : escHtml(reason)}</td>`;
        return g.items.map((i, k) => {
          const st = String(i.supply_status ?? '');
          const cells = `
            <td>${escHtml(i.commodity_name ?? 'No tracked countermeasure')}</td>
            <td style="color:${t.ink[2]}">${escHtml(i.commodity_role ?? '')}</td>
            <td class="num">${numOrNull(i.mos) == null ? '' : fmtNum(i.mos)}</td>
            <td>${st ? pill(STATUS_TONE[st] ?? 'neutral', STATUS_LABEL[st] ?? st.replace(/_/g, ' ')) : ''}</td>`;
          return `<tr${k === n - 1 ? '' : ' style="border-bottom:0"'}>${k === 0 ? head : ''}${cells}</tr>`;
        }).join('');
      }).join('');
      body.innerHTML = `
        <div class="scrollable" style="max-height:420px;overflow:auto"><table class="dash">
          <thead><tr>
            <th>Concern priority</th><th>Region</th><th>Disease</th><th class="num">${escHtml(casesLabel)}</th><th>Reason</th>
            <th>Response commodity</th><th>Role</th><th class="num">Months of stock, region</th><th>Commodity status</th>
          </tr></thead><tbody>${trs}</tbody></table></div>
        ${view.length > PAGE ? `<div class="pager"><span class="pg-info">${view.length} concerns</span><span class="pg-spacer"></span>
          <button class="pg-btn prev"${page === 0 ? ' disabled' : ''}><svg class="ico ico-sm" style="transform:rotate(180deg)"><use href="#i-chevron-right"/></svg></button>
          <span style="padding:0 .4rem">${page + 1} / ${pages}</span>
          <button class="pg-btn next"${page >= pages - 1 ? ' disabled' : ''}><svg class="ico ico-sm"><use href="#i-chevron-right"/></svg></button></div>` : ''}`;
      const prev = body.querySelector<HTMLButtonElement>('.prev'), next = body.querySelector<HTMLButtonElement>('.next');
      if (prev) prev.onclick = () => { if (page > 0) { page--; draw(); } };
      if (next) next.onclick = () => { if (page < pages - 1) { page++; draw(); } };
    };
    const qi = ctx.el.querySelector<HTMLInputElement>('.rm-aw-q');
    if (qi) qi.oninput = () => { q = qi.value.trim().toLowerCase(); page = 0; draw(); };
    draw();
    return bindDetails(ctx.el);
  },
};
export default def;
