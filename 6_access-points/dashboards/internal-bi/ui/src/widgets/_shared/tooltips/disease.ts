/**
 * Tooltips for the Disease Surveillance page. One entry per widget id, and
 * "<widget-id>:<metric-key>" where a card holds several numbers. The metric
 * keys are also written on the matching elements as data-tooltip-key.
 */
export const TOOLTIPS: Record<string, string> = {
  // Current situation: headline tiles
  'dz-kpi-strip':
    'Headline surveillance figures for the selected region and programme, counted up to the last complete reporting week. Source: DHIS2 IDSR.',
  'dz-kpi-strip:active-episodes':
    'Outbreak episodes that are still open: a disease in a region whose weekly cases were above the expected level in at least one of the last three complete weeks. Source: DHIS2 IDSR.',
  'dz-kpi-strip:cases-week':
    'New cases reported in the last complete week, for every disease in scope. Hover the number for the week. Source: DHIS2 IDSR.',
  'dz-kpi-strip:case-fatality':
    'Deaths as a share of cases over the last weeks shown in the label, ending at the last complete week. Source: DHIS2 IDSR.',
  'dz-kpi-strip:largest-increase':
    'The woreda whose cases rose the most over the last weeks shown in the label, against the same number of weeks before. Hover the name for both counts. Source: DHIS2 IDSR.',
  'dz-kpi-strip:reporting':
    'Weekly IDSR reports received from woredas, out of the reports expected, for the last complete week or the chosen period. Source: DHIS2 IDSR.',

  // Current situation: episodes
  'dz-outbreaks-table':
    'Each row is an outbreak episode: one disease in one region, from the first to the last week its cases rose above the expected level. Active episodes come first. Source: DHIS2 IDSR, with stock from HCMIS.',

  // Where to focus
  'dz-woreda-table':
    'Woredas whose cases rose in the chosen period against the same number of weeks before, ranked by cases per 100,000 people. Source: DHIS2 IDSR, with stock from HCMIS and reporting from DHIS2 HMIS.',

  // Risks and context: map
  'dz-region-map':
    'Each region coloured by the measure you pick: incidence, response stock or IDSR reporting, from green for better to red for worse. Hover a region for its figures. Source: DHIS2 IDSR and HCMIS.',
  'dz-region-map:incidence':
    'New cases in the chosen period, 4 weeks unless another is set, per 100,000 people living in the woredas that report to IDSR. Source: DHIS2 IDSR.',
  'dz-region-map:response-stock':
    'Share of the region’s key health commodities with at least one month of stock, in the latest stock month. Source: HCMIS.',
  'dz-region-map:idsr-reporting':
    'Weekly IDSR reports received from the region’s woredas, out of the reports expected, in the chosen period. Source: DHIS2 IDSR.',
  'dz-region-map:selected-incidence':
    'New cases per 100,000 people in the selected region over the chosen period. Source: DHIS2 IDSR.',
  'dz-region-map:selected-cases':
    'New cases reported in the selected region in the last complete week. Source: DHIS2 IDSR.',
  'dz-region-map:selected-cfr':
    'Deaths as a share of cases in the selected region in the last complete week. Source: DHIS2 IDSR.',
  'dz-region-map:selected-trend':
    'Weekly new cases in the selected region over the last ten complete weeks. Hover the line for the dates and the peak. Source: DHIS2 IDSR.',
  'dz-region-map:ranked':
    'The five regions, or woredas when one region is selected, with the worst value of the measure shown on the map. Source: DHIS2 IDSR and HCMIS.',
  'dz-region-map:highest':
    'The region, or the woreda when one region is selected, with the highest value of the measure shown on the map.',
  'dz-region-map:median':
    'The middle value of the measure shown on the map across the regions that have one, or across the woredas when one region is selected. Hover the number for the count.',
  'dz-region-map:freshness':
    'Start date of the latest week with IDSR reports in the warehouse. Source: DHIS2 IDSR.',

  // Risks and context: climate
  'dz-climate-ts':
    'Weekly cases as bars, with average rainfall, temperature and humidity as lines, for the selected region and programme. Source: DHIS2 IDSR and the climate feed.',
  'dz-climate-corr':
    'How closely each disease’s weekly cases follow rainfall a few weeks earlier, from -1 to 1. Hover a bar for the lag in weeks and the number of weeks compared. Source: DHIS2 IDSR and the climate feed.',

  // Trends and anomalies
  'dz-signal-chart':
    'Weekly cases of one disease against the number the detection model expected. A week is flagged when cases pass the alarm threshold. Source: DHIS2 IDSR and the detection models.',
};
