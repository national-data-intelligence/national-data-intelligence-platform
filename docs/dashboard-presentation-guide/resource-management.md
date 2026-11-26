# Internal BI: Commodity Management (route `resource`)

*Part of the NHDW Dashboard Presentation Guide — see [README.md](README.md). Read
[general.md](general.md) first. Metric formulas: [metric-glossary.md](metric-glossary.md).
Data provenance: [data-sources.md](data-sources.md).*

Catalog: `.../catalog/pages/internal-bi--resource.yaml` + the seven
`sections/internal-bi--resource--*.yaml` files. The page was titled "Resource
Management"; only the label changed (route id, page id and grants are the same).

---

## Page overview

- **What it is.** The **commodity / supply-chain** command view — stockout risk,
  where supply is stressed geographically, commodity-level detail (wastage,
  cold-chain), and how stockouts translate into missed services.
- **The story.** *Here's the national stockout headline; here's where supply is
  stressed on the map and which regions are worst; here's the commodity-level
  detail (waste, cold-chain safety); and here's the human cost — services missed
  and days-to-stockout.*
- **Audience.** EPSS / logistics leadership, programme supply officers, planners.
- **Decisions it supports.** Which commodities are about to run out and where;
  where to reallocate; which stockouts are hurting services.
- **One-line takeaway.** *"From 'how many months of stock' to 'how many services
  that stockout costs' — the supply story with a service consequence."*
- **Filters:** region, period, programme, **commodity**. Commodity is a plain UI
  narrowing filter (no user is scoped by commodity), applied only where a mart
  has a `commodity_name` column.

> **Grain reality (say once).** HCMIS stock lives at **EPSS hubs** (warehouses),
> not facilities. National marts aggregate across all hubs; **regional** supply is
> obtained by allocating a hub's stock/consumption to the regions it serves via a
> catchment weighting (so all 14 regions are covered and nothing is
> double-counted). There is **no honest facility-level supply cut**.

Sections, grouped by eyebrow (one scroll, ordered by section `ordering`):
**Now** (Stockout Headline, National Stock Distribution, Act This Week, Supply
Stress Geography), **Risk ahead** (Stockout Forecast with Days to Stockout),
**History** (Stockout Impact on Service, Commodity Detail).

> **Data as of.** Every lane on this page ends in **June 2026** (stock 2026-06,
> IDSR week of 29 Jun 2026, cold chain 2026-06). The supply data is a simulated
> national HCMIS profile, not client data.

---

## Section: Stockout Headline

*`internal-bi--resource--stockout-headline.yaml`, eyebrow "Now · commodity availability".
Widgets: `rm-hero` (5 cols, 3 rows), `rm-statboard` (7 cols, 3 rows).*

- **Purpose.** The at-a-glance current supply state.
- **Interpretation.** rm-hero = the "how bad is it" callout; rm-statboard = the
  four supporting numbers.
- **Questions answered.** How many commodities are at risk / stocked out right
  now? What's average months-of-stock? How much waste?
- **Message.** "Current state — a snapshot, not a trend."

### Widget: Stockout Watch (`rm-hero`)

- **Data source.** `bi_supply.mart_resource_allocation` (month × commodity,
  national) + a subselect on `bi_supply.mart_supply_region_stock`. `data_class` =
  `DC.STK`.
- **Fields.** commodities_at_risk (national average `mos<3`),
  commodity_region_pairs (region-commodity pairs with `mos<3`), total_region_pairs
  (all pairs in the latest month), already_stockout (`mos<1`), urgent_items
  (`mos<1`), data_month, and **honest NULLs** (printed "-", never 0):
  value_at_risk_etb, services_exposed, estimated_service_disruption.
- **What the card says.** "8 under 3 months of stock, national average, Jun 2026",
  then two chips: "0 stocked out nationally" and "194 of 476 region-commodity pairs
  under 3 months" (demo data). The old line "of 194 commodity-region pairs" read as
  a total; 194 is the number of pairs at risk.
- **Calculation.** All at the **latest month**. "at risk" = `mos < 3` months of
  stock; "stockout/urgent" = `mos < 1`.
- **Filters / geo / period.** Supports programme and commodity. **Period is
  hidden** — this is a current-state snapshot (a rolling window always contains
  the latest month, so it can't change the answer); the widget hides if a period
  is picked. No region column → geography not supported.
- **Limitations.** Monetary value-at-risk and service-exposure are honest NULL (no
  pricing or commodity→service linkage feed at this grain).
- **Common misinterpretations.** "At risk" (`mos<3`) is a warning band, not
  "stocked out"; "stocked out" is `mos<1`. A national 0 stocked out does not mean
  no regional stockouts: the heatmap shows region cells under 1 month.
- **Talking points.** "Two thresholds: under 3 months = watch, under 1 month =
  act now." / "We don't show a birr value — no pricing feed, so we won't invent
  one."

### Widget: Commodity Status & Facility Integrity (`rm-statboard`)

- **Data source.** `bi_supply.mart_resource_allocation` (latest month).
- **Fields (4 tiles).** **Stock Availability** (% commodities with `mos≥3`),
  **Avg Months of Stock** (avg `mos`), **Commodities Stocked Out** (`mos<1`
  count), **Wastage Units** (sum). target/delta/spark are honest-null.
- **Filters / geo / period.** Supports programme, commodity. **Period hidden**
  (current-state).
- **Common misinterpretations.** Availability uses `mos≥3` as "available" — a
  planning buffer standard, not "any stock at all".

---

## Section: Supply Stress Geography

*`internal-bi--resource--supply-stress-geography.yaml`. Widgets: `rm-map` (7 cols),
`rm-hotspots` (5 cols). The heatmap now has its own section (below).*

- **Purpose.** Where supply is stressed, ranked and mapped.
- **Interpretation.** Map + hotspots read the same region stress metric: the share
  of a region's commodities with under 3 months of stock (shown with a %).
- **Questions answered.** Which regions have the most commodities under stress?
  Which commodity is short in which region?
- **Message.** "The map tells you where; the heatmap tells you what."

### Widget: Supply Stress Map (`rm-map`)

- **Data source.** `bi_supply.mart_supply_region_stock` (latest month).
- **Fields.** region, composite_score = **drug_stress** = % of a region's
  commodities with `mos < 3`; facility_gap & readiness_gap are honest NULL. A view
  button is offered only when its metric has a value in some region, so the
  Facility gap and Readiness gap buttons are hidden until a source lands; the
  region strip and tooltip list only the components with data.
- **Filters / geo / period.** Supports region. **Period hidden** (latest-month
  regional stress — current state).
- **Common misinterpretations.** Higher `drug_stress` = worse (more commodities
  stressed).

### Widget: Supply Hotspots (`rm-hotspots`)

- **Data source.** `bi_supply.mart_supply_region_stock` (latest month).
- **Fields.** rank, region, **composite** (= % commodities with `mos<3`, column
  "Under 3 months"), exposed_services / service_volume_month / trend all honest
  NULL. Columns with no value in any row are not drawn. No service-volume
  weighting is applied (the lead used to claim one).
- **Filters / geo / period.** Supports region. **Period hidden.** Deterministic
  rank (region tiebreak). Top 12.
- **Talking point.** "Same stress metric as the map, ranked — the worst regions
  first."

## Section: National Stock Distribution

*`internal-bi--resource--stock-distribution.yaml` (ordering 12, directly under the
Stockout Headline). Widget: `rm-stock-heatmap` (full width). The section title is
the widget title, so the card shows no second heading.*

### Widget: National Stock Distribution (`rm-stock-heatmap`)

*(Formerly the "drug-stock heatmap"; it sat at the bottom of Supply Stress
Geography.)*

- **Data source.** `bi_supply.mart_supply_region_stock` (latest month).
- **Fields.** commodity_name, region_id, **mos** (rounded to 1 dp) — the widget
  pivots these into a commodity (rows) × region (columns) heatmap of months-on-hand.
- **Calculation.** Latest month only; rows with `mos IS NULL` are dropped.
- **Filters / geo / period.** Supports region, programme, commodity, **and period
  (month grain)** — this one *does* react to period because the mart is genuinely
  time-indexed here.
- **Common misinterpretations.** Cells are **months of stock**, not units or a
  percentage. A dark low-MOS cell = short; a light high-MOS cell = well stocked
  (or possibly over-stocked).
- **Talking points.** "The full picture: every tracer commodity against every
  region in one grid." / "Read down a column for a region's weak spots, across a
  row for a commodity's national coverage."

---

## Section: Commodity Detail

*`internal-bi--resource--commodity-detail.yaml`. Widgets: `rm-wastage` (7 cols),
`rm-cold-chain` (5 cols).*

- **Purpose.** Commodity-level efficiency (waste) and vaccine cold-chain safety.
- **Questions answered.** Which commodities are we wasting? Are there cold-chain
  excursions / adverse events?
- **Message.** "Availability isn't the whole story — waste and cold-chain matter."

### Widget: Wastage (`rm-wastage`; formerly "Wastage & Consistency")

- **Data source.** `bi_supply.mart_resource_allocation`.
- **Fields.** commodity, **wastage_score** = `100·wastage_units ÷ received`,
  **use_band** (`≥10` High, `≥3` Moderate, else Low).
- **What the card shows.** Treemap boxes carry the score with a % sign (% of
  received stock expired or damaged, summed over the window). The right panel,
  **Wastage bands**, shows the share of the shown commodities in High, Moderate
  and Low. It used to be titled "Use vs service output" and looked for
  adequate/high/low labels the data never sends, so every line read 0%. A
  use-versus-service consistency check is not computed yet.
- **Filters / geo / period.** Supports programme, commodity, **and period (month
  grain)**. Only commodities with `received > 0`. Top 14 by wastage.
- **Common misinterpretations.** wastage_score is **% of received units wasted**
  (expired + damaged), not absolute units.

### Widget: Cold-Chain & Safety (`rm-cold-chain`)

- **Data source.** `bi_hmis.mart_epi_cold_chain_safety` (latest month, national).
  `data_class` = `DC.CAT`.
- **Fields.** temperature_excursions, prev_excursions (previous month),
  aefi_serious, aefi_mild, linked_aefi_events (total), month_id, prev_month_id (all
  real); affected_batches, recipients_exposed, batch_notes are honest NULL and no
  longer drawn.
- **Tiles.** Temperature excursions (latest month, national), Excursions previous
  month, Serious AEFI reports, Mild AEFI reports. Captions name the month; the old
  "logged this quarter" and "doses, FHIR-linked" captions were not true.
- **Filters / geo / period.** No geo (national). **Period hidden** (latest-month
  snapshot).
- **Common misinterpretations.** AEFI = Adverse Events Following Immunization;
  "linked" here means counted in the same month, not causally linked to a specific
  excursion.
- **Talking point.** "Fridge temperature alarms and vaccine side-effect reports,
  national, from monthly facility reporting. They are reported side by side, not
  linked: there is no batch-level cold-chain feed yet."

---

## Section: Stockout Impact on Service

*`internal-bi--resource--stockout-impact-service.yaml`, eyebrow "History". Widgets:
`rm-stockout-impact` (full width), `rm-events` (full width). Days to Stockout moved
to the Stockout Forecast section ("Risk ahead").*

- **Purpose.** Translate past stock shortages into **service consequences**.
- **Interpretation.** Impact table = missed services; events = the actual stockout
  episodes.
- **Questions answered.** Which stockouts cost the most services? What stockout
  episodes actually happened?
- **Message.** "This is the 'so what' — stock numbers become missed appointments."

### Widget: Stockout Impact (`rm-stockout-impact`)

- **Data source.** `bi_supply.mart_stockout_service_impact`. `data_class` =
  `DC.STK`.
- **Fields.** commodity, region, days_out_ytd (a rolling 12 months, shown as
  "Days out (last 12 months)"; it is not year to date), **estimated_missed
  _services** (a derived estimate or NULL, shown as "No linked service"),
  service_disruption_pct ("-" when NULL); facilities_affected & trend are honest
  NULL and their columns are not drawn while every row is empty.
- **Known limitation.** The mart anchors its 12-month window on today's date, not
  on the data's latest month, so the list shrinks as time passes with no new data.
  The fix is a dbt view change (not in this release).
- **Calculation.** estimated_missed_services ≈ `days_out × (enabled indicator's
  monthly regional volume ÷ 30)` — the commodity→service linkage rides the
  `commodity_reference.enables_indicator` seed; where no linkage exists the value
  is **NULL**, never guessed. Top 10 by estimated missed services.
- **Filters / geo / period.** Supports region, programme. **Snapshot** — fixed
  12-month window inside the mart (period not a widget control here).
- **Common misinterpretations.** "estimated_missed_services" is a **labelled
  estimate** from a linkage assumption, not a counted number of turned-away
  patients.
- **Talking points.** "The one widget that connects a stockout to a service — via
  an explicit, auditable commodity→indicator map." / "Blank estimate = that
  commodity has no service linkage, not zero impact."
- **Likely questions.** *"How reliable is the estimate?"* It's a modelled linkage;
  treat it as directional. **_Requires confirmation_** of the exact per-indicator
  volume basis if pressed (defined in the mart).

### Widget: Days to Stockout by Warehouse (`rm-forecast`)

*Now in the Stockout Forecast section (eyebrow "Risk ahead"), full width under the
model tile. It is a burn-rate calculation, not the model.*

- **Data source.** `bi_supply.mart_supply_stockout_forecast` (hub × commodity), hub
  name from `nhdw_vault_business.v_sat_hcmis_environment_current` (the same lookup
  `mart_supply_stockout_events` uses). `data_class` = `DC.STK`.
- **Fields.** commodity, hub, as_of, **days_left** (`projected_days_remaining`),
  floor_days (0), horizon_days (90).
- **Calculation.** Days-to-stockout = latest on-hand ÷ (12-month AMC per day),
  computed in the mart. The chart shows a 0-line and a 90-day horizon. The 12
  warehouse stocks with the fewest days: a display cap, not a count. Each bar is
  labelled "Commodity, Hub hub"; the footer stamps the stock date. The old
  hard-coded "Batch, updated 2 days ago" and "14-day floor" lines are gone.
- **Three "at risk" numbers.** The headline 8 (national average under 3 months),
  the forecast tile 7 (national forecast under 90 days) and these 12 (individual
  warehouse stocks) use different grains; see
  [metric-glossary.md](metric-glossary.md).
- **Filters / geo / period.** Supports commodity. **Period hidden** — a
  forward-looking single-as-of snapshot (a history window can't change "current
  forecast").
- **Common misinterpretations.** This is a **simple burn-rate projection** (on-hand
  ÷ AMC), not a demand-forecasting model.

### Widget: Recent stockout events (`rm-events`)

- **Data source.** `bi_supply.mart_supply_stockout_events`. `data_class` = `DC.STK`.
- **Fields.** region_id, commodity_name, hub_name (shown as Warehouse),
  episode_start_month, months_out, days_out, severity, status.
- **Severity.** How long the warehouse was empty: 1 month Moderate, 2 months High,
  3 or more Critical (Critical in alert red, High amber, Moderate grey). The mart's
  alert / watch / critical names had the colours the wrong way round.
- **Filters / geo / period.** Supports region, programme, commodity, **period**
  (episodes **starting** in the window, `episode_start_month`, month grain). Most
  recent 50.
- **Common misinterpretations.** One row = one stockout **episode** (a run of
  zero-stock), not one day.

> **Note on `rm-act-week`** ("Act This Week", eyebrow "Outbreaks vs response
> stock"): placed on this page (section `internal-bi--resource--act-this-week.yaml`,
> ordering 14, in the "Now" group). It joins outbreak pressure to response-commodity
> stock from `bi_supply.mart_supply_outbreak_response`; the same logic also feeds
> line 1 of the Overview **Decision Brief**
> (see [bi-dashboard.md](bi-dashboard.md#the-decision-brief-narrative-86--per-narrative-block)).
