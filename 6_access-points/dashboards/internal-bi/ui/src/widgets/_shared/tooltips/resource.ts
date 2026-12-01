/** Resource Management page: hover and focus text for each widget, and for each
 *  metric where a card holds several ("<widget-id>:<metric-key>"). */
export const TOOLTIPS: Record<string, string> = {
  // Current stock position
  'rm-hero': 'Stock position for the selected region, or the whole country when no region is picked, in the latest stock month. Source: EPSS hub stock records (HCMIS).',
  'rm-hero:under-3m': 'Commodities with less than 3 months of stock left, counted over the commodities with a months-of-stock value, in the latest stock month. Source: EPSS hub stock records (HCMIS).',
  'rm-hero:out-of-stock': 'Hub and commodity pairs with zero stock on hand at the hubs serving the selected area. Select it to open the active stockout episode. Source: EPSS hub stock records (HCMIS).',
  'rm-hero:services-exposed': 'Services delivered at the facilities behind the stockouts. No data source feeds this figure yet, so it shows a dash.',
  'rm-hero:missed': 'Tests or services estimated as not delivered while a commodity was out of stock, over the last 12 months. Worked out from the services delivered on days with stock. Source: DHIS2 and EPSS hub stock records.',

  'rm-statboard': 'Four stock measures for the selected area in the latest stock month. Source: EPSS hub stock records (HCMIS).',
  'rm-statboard:adequacy': 'Commodities with 3 or more months of stock, out of the commodities with a months-of-stock value, in the latest stock month. Source: EPSS hub stock records (HCMIS).',
  'rm-statboard:mos': 'Average months of stock across commodities in the latest stock month. An average can hide a shortage at a single hub. Source: EPSS hub stock records (HCMIS).',
  'rm-statboard:stockout': 'Commodities with less than 1 month of stock left in the latest stock month. Source: EPSS hub stock records (HCMIS).',
  'rm-statboard:wastage': 'Units reported expired or damaged in the latest month, for the whole country. There is no breakdown by region, so with a region picked it shows a dash. Source: EPSS hub stock records (HCMIS).',

  'rm-events': 'Each row is one stockout episode of a commodity at a hub. Days out are measured from requested and issued quantities where those exist, otherwise from month-end stock. Source: EPSS hub stock records (HCMIS).',
  'rm-stock-heatmap': 'Months of stock left for each commodity in each region, in the latest stock month. Red is low stock, green is healthy. Source: EPSS hub stock records (HCMIS).',

  // Upcoming supply risks
  'rm-stockout-risk-kpi': 'Hub stock projected to run out within the next 30 days if use stays at its 12-month average and no deliveries arrive. Source: EPSS hub stock records (HCMIS).',
  'rm-stockout-risk-kpi:commodities-30d': 'Commodities projected to run out within 30 days at one or more hubs serving the selected area. Source: EPSS hub stock records (HCMIS).',
  'rm-stockout-risk-kpi:pairs-30d': 'Hub and commodity pairs with stock left today that are projected to run out within 30 days. Source: EPSS hub stock records (HCMIS).',
  'rm-stockout-risk-kpi:soonest': 'The commodity and hub with the fewest days of stock left, from the same projection. Source: EPSS hub stock records (HCMIS).',
  'rm-stockout-risk-kpi:national-model': 'Commodities the national stockout forecast model expects to run out within 30 days, using national stock. It can be lower than the hub count, because one hub can run short while national stock still covers it.',

  'rm-forecast': 'Days of stock left at each hub for each commodity: stock on hand divided by the 12-month average use, times 30. The soonest pairs are at the top. Source: EPSS hub stock records (HCMIS).',

  // Where to intervene
  'rm-act-week': 'Active disease outbreaks with the stock of the commodities that answer them in the same region. Priority uses the same rules as the Overview. Source: DHIS2 IDSR and EPSS hub stock records.',
  'rm-map': 'Share of commodities with less than 3 months of stock in each region, in the latest stock month. Darker regions have a larger share. Source: EPSS hub stock records (HCMIS).',
  'rm-hotspots': 'Regions ranked by their share of commodities with less than 3 months of stock, in the latest stock month. Source: EPSS hub stock records (HCMIS).',

  // Stockout impact on services
  'rm-stockout-impact': 'Tests or services estimated as not delivered during stockouts, by commodity and region, over the last 12 months. Worked out from the services delivered on days with stock. Source: DHIS2 and EPSS hub stock records.',

  // History and supporting evidence
  'rm-wastage': 'Units expired or damaged as a share of units received, by commodity, over the selected period, for the whole country. Tile colour runs from green for the lowest rate shown to red for the highest. Source: EPSS stock records (HCMIS).',
  'rm-wastage:high': 'High wastage: 10% or more of received units expired or damaged.',
  'rm-wastage:moderate': 'Moderate wastage: from 3% to under 10% of received units expired or damaged.',
  'rm-wastage:low': 'Low wastage: under 3% of received units expired or damaged.',

  'rm-cold-chain': 'Cold-chain temperature excursions and reports of adverse events after immunisation, for the latest month. Source: DHIS2 EPI monthly reports.',
  'rm-cold-chain:temperature-excursions': 'Times a vaccine fridge or cold box went outside its safe temperature range, reported for the latest month. Source: DHIS2 EPI monthly reports.',
  'rm-cold-chain:aefi-reports': 'Reports of adverse events after immunisation, mild and serious together, for the latest month. Source: DHIS2 EPI monthly reports.',
};
