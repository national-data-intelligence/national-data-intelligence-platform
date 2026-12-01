# Internal BI tooltips

Explanations of what a card or a number means live in tooltips, never as extra
text on the page. Every new or changed card must have a tooltip entry, and so
must each metric inside a card that holds several.

## Where the text lives

One file per page under `ui/src/widgets/_shared/tooltips/`:
`overview.ts`, `disease.ts`, `resource.ts` and `service.ts`. Each exports

```ts
export const TOOLTIPS: Record<string, string> = { ... };
```

Keys:

- `<widget-id>` for the card as a whole, for example `sv-topline-kpis`.
- `<widget-id>:<metric-key>` for one number inside a card, for example
  `sv-topline-kpis:reporting-completeness`.

The metric key of a KPI tile is the slug of its label: tags removed,
lowercase, every run of characters other than a to z and 0 to 9 turned into
one hyphen, hyphens trimmed from both ends. "Reporting completeness (%)"
gives `reporting-completeness`. `tipSlug(label)` in `tooltips/index.ts`
computes it.

## How it shows

- A card with an entry gets a small info button beside its title. Hover,
  keyboard focus or a tap opens the text. A card without an entry shows
  nothing new.
- When a card draws no title of its own (a frameless strip, or a title that
  repeats the section name), its entry is shown from the same button on the
  section header instead.
- KPI tiles drawn by `kpiStrip`, `kpiStripIconHead` and `iconCard` pick up
  their metric entries by themselves.
- In any other widget, mark the element with `data-tip="<metric-key>"` for a
  registry entry, or with `data-tip-text="..."` for text that depends on the
  value and is written when the widget renders. The page renderer attaches
  both. Do not use the plain `title` attribute for explanations.
- From code: `tooltipFor(widgetId, metricKey?)`, `attachTooltip(el, key)`,
  `attachTooltipText(el, text)` and `attachTooltips(root, widgetId)`.

## Writing standard

- Plain words that a presenter who is not a specialist can say out loud.
- One to three short sentences.
- Say what the number is, how it is counted, the period it covers and the
  source.
- No jargon, no hedging, no marketing tone, no em dashes.
- Do not start with "This card shows" or similar; start with the thing itself.
- No emoji or symbols used as decoration.

## Examples

Good, for a reporting card:

> Woredas that sent their weekly IDSR report, out of the woredas expected to
> report, for the week of 22 June 2026. Source: DHIS2 IDSR.

Good, for a stock metric:

> Health facilities that had no stock of at least one tracer medicine on the
> last day of the month, out of all facilities that reported stock. Source:
> eLMIS monthly stock reports.

Not like this:

> This card shows a robust, best-in-class view of reporting performance
> leveraging multiple data streams.

It names no number, no count, no period and no source, and the wording is
marketing.
