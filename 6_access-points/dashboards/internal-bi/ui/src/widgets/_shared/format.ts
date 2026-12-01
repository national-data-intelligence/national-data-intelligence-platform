/** Shared value formatting for widgets.
 *  A value the data does not have is shown as NA with a tooltip, never as 0
 *  (owner rule 2026-11-30: missing is not zero). Use these helpers instead of
 *  `Number(x ?? 0)` when a row field may be NULL. */

export const NA = '–';
export const NA_TITLE = 'Not available in the data';

/** Inline HTML for a missing value, neutral colour, with an explanatory tooltip. */
export const naHtml = (): string => `<span class="na" title="${NA_TITLE}">${NA}</span>`;

export const isMissing = (v: unknown): boolean =>
  v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));

/** Number or null: keeps NULL as null so the caller can show NA. */
export const numOrNull = (v: unknown): number | null => {
  if (isMissing(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Formatted count with thousands separators, or NA. */
export const fmtCount = (v: unknown): string => {
  const n = numOrNull(v);
  return n === null ? NA : Math.round(n).toLocaleString();
};

/** Formatted number with fixed decimals, or NA. */
export const fmtNum = (v: unknown, digits = 1): string => {
  const n = numOrNull(v);
  return n === null ? NA : n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

/** A value already on a 0-100 scale, shown with a % sign, or NA. */
export const fmtPct = (v: unknown, digits = 1): string => {
  const n = numOrNull(v);
  return n === null ? NA : `${n.toFixed(digits)}%`;
};

/** Fixed three-letter month names: the browser's en-GB short month gives
 *  "Sept" beside "Jun" and "Dec", so the names are spelled out here. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-06-29' -> '29 Jun 2026' (UTC, so the day never shifts), or NA. */
export const fmtDate = (v: unknown): string => {
  const d = isMissing(v) ? null : new Date(String(v));
  return d && !isNaN(d.getTime())
    ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
    : NA;
};

/** '2026-06' -> 'Jun 2026', or NA. */
export const fmtMonth = (v: unknown): string => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  if (!m) return NA;
  return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
};

/** ISO week label that keeps the year: '2025-W28', '2025W28' or '2025-W8'
 *  -> 'W28 2025' (style 'short', the default) or '2025-W28' (style 'iso').
 *  Any other value is returned unchanged, so a date-keyed series still reads. */
export const fmtIsoWeek = (v: unknown, style: 'short' | 'iso' = 'short'): string => {
  const s = String(v ?? '');
  const m = /^(\d{4})-?W(\d{1,2})$/i.exec(s.trim());
  if (!m) return isMissing(v) ? NA : s;
  const wk = m[2].padStart(2, '0');
  return style === 'iso' ? `${m[1]}-W${wk}` : `W${wk} ${m[1]}`;
};
