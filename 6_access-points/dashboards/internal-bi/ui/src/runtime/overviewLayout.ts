/**
 * Overview page layout (visual only). After the catalog sections render, the
 * three reporting cards and the disease-cases card move out of "Data coverage
 * and quality" into a "This week at a glance" band placed before "Priority
 * concerns": one surface, the three measures as rows on the left, disease cases
 * on the right. The cards are the SAME mounted widgets (moved DOM nodes, not
 * re-mounts), so their data, tooltips, scope gating and filters are unchanged.
 * The catalog (section order, spans) is untouched; styling lives in
 * styles/runtime.css under .ov-page.
 */
const LEFT = ['ov-trust-completeness', 'ov-trust-mapping', 'ov-trust-silent'];
const RIGHT = 'ov-disease-snapshot';

export function isOverviewPage(pageId: unknown): boolean {
  return /(^|\/)overview$/.test(String(pageId ?? ''));
}

export function applyOverviewLayout(mount: HTMLElement): void {
  mount.classList.add('ov-page');
  const trust = mount.querySelector<HTMLElement>('section.page-section[data-section-id$="/trust"]');
  if (!trust) return;
  const left = LEFT
    .map(id => trust.querySelector<HTMLElement>(`[data-widget-id="${id}"]`))
    .filter((el): el is HTMLElement => !!el);
  const right = trust.querySelector<HTMLElement>(`[data-widget-id="${RIGHT}"]`);
  if (!left.length && !right) return;

  const band = document.createElement('section');
  band.className = 'page-section ov-glance-band';
  band.dataset.sectionId = 'internal-bi/overview/glance';
  band.innerHTML = `
    <div class="ps-hdr"><div><h3 class="ps-title">This week at a glance</h3></div></div>
    <div class="ov-glance">
      <div class="ov-glance-left"></div>
      <div class="ov-glance-right"></div>
    </div>`;
  const leftEl = band.querySelector<HTMLElement>('.ov-glance-left')!;
  const rightEl = band.querySelector<HTMLElement>('.ov-glance-right')!;
  for (const c of left) leftEl.appendChild(c);
  if (right) rightEl.appendChild(right);
  else band.querySelector('.ov-glance')!.classList.add('ov-glance-single');

  const actNow = mount.querySelector<HTMLElement>('section.page-section[data-section-id$="/act-now"]');
  mount.insertBefore(band, actNow ?? trust);
}
