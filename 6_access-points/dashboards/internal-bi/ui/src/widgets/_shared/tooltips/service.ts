/**
 * Tooltips for the Service Performance page, keyed by widget id, and by
 * "<widget-id>:<metric-key>" where a card holds several numbers. The card
 * title shows them on hover and keyboard focus. Plain words, one to three
 * short sentences: what the number is, how it is counted, the period and the
 * source.
 */
export const TOOLTIPS: Record<string, string> = {
  // Headline
  'sv-topline-kpis':
    'Four headline figures for the selected region, programme and period. Source: DHIS2 monthly facility reports.',
  'sv-topline-kpis:indicators-meeting-target':
    'Indicators that met their target, out of the indicators that have a target, for the selected period. Counted from the same rows as the Indicator Scorecard. Source: DHIS2 monthly facility reports.',
  'sv-topline-kpis:reporting-completeness':
    'Facility reports received as a share of the reports expected, across every indicator in scope, for the selected period. Source: DHIS2 monthly facility reports.',
  'sv-topline-kpis:facility-reports':
    'Reports received in an average month, counting each facility and indicator once. It is not a count of separate facilities. Source: DHIS2 monthly facility reports.',
  'sv-topline-kpis:indicators-tracked':
    'Health indicators with data for the selected region, programme and period, the same list as the Indicator Scorecard. Source: DHIS2.',

  'sv-compliance':
    'Malaria rapid diagnostic tests performed each month, with the selected period in full colour and earlier months lighter. The grey line is the number of facilities that reported tests. Source: DHIS2 monthly malaria testing totals.',
  'sv-compliance:tests':
    'Malaria rapid diagnostic tests performed in the month, added up over every reporting facility in scope. Source: DHIS2.',
  'sv-compliance:estimated-missed':
    'Tests the demand model estimates were not done because a supply hub was out of test kits that month. Shown only for months with measured stockout days. It is an estimate.',
  'sv-compliance:facilities-reporting':
    'Facilities that sent a malaria testing report for the month, out of the facilities expected to report. Source: DHIS2.',

  // Indicator results against target
  'sv-flagship-table':
    'Each health indicator in scope with its value for the selected period, its target and whether the target was met. Reporting completeness is reports received out of reports expected. Source: DHIS2 monthly facility reports; targets from the national indicator list.',
  'sv-risk-woredas':
    'Woredas below target on at least one indicator that has a target, with the indicator where each is furthest below and the gap in percentage points, for the selected period. Largest gap first. Source: DHIS2 monthly facility reports.',

  // Service volumes along care pathways
  'sv-cascade-hiv':
    'People tested for HIV, those who tested positive and those started on treatment, each as a percent of people tested, for the selected years. These are separate yearly counts, not the same people followed through. Source: DHIS2.',
  'sv-cascade-tb':
    'TB cases notified and new cases started on treatment, as a percent of cases notified, for the selected years. These are separate yearly counts, not the same people followed through. Source: DHIS2.',
  'sv-cascade-mnch':
    'First antenatal visits, fourth antenatal visits, births with a skilled attendant and first postnatal checks, each as a percent of first antenatal visits, for the selected years. Separate yearly counts. Source: DHIS2.',
  'sv-cascade-ncd':
    'People screened for high blood pressure and those diagnosed, as a percent of people screened, for the selected years. Separate yearly counts. Source: DHIS2.',
  'sv-continuity-mnch':
    'Fourth antenatal visits, skilled births and first postnatal checks, each as a percent of first antenatal visits, over the selected period. These are separate monthly counts added up, not the same women followed through. Source: DHIS2.',
  'sv-dropoff-region':
    'For each region, the drop between one maternal service and the next, in points of first antenatal visits, over the selected period. The three parts add up to the total drop from the first antenatal visit to the first postnatal check. Source: DHIS2.',
  'sv-dropoff-region:anc1-to-anc4':
    'First antenatal visits minus fourth antenatal visits, as points of first antenatal visits.',
  'sv-dropoff-region:anc4-to-skilled-birth':
    'Fourth antenatal visits minus births with a skilled attendant, as points of first antenatal visits.',
  'sv-dropoff-region:skilled-birth-to-pnc1':
    'Births with a skilled attendant minus first postnatal checks, as points of first antenatal visits.',
  'sv-zero-dose':
    'First Penta doses reported per 1,000 expected infants in each region, for the latest year in the selected period. Expected infants are estimated as 3.2% of the population. The lowest figures show where unvaccinated children are most likely. Source: DHIS2 immunisation and population data.',

  // Reported vs Recorded
  'sv-agreement-donut':
    'How closely the rates reported in DHIS2 match the rates recorded in the EMR, for each region and indicator pair in the selected period. The centre is the average agreement; the ring splits the pairs into agree, moderate and low. Source: DHIS2 and the EMR feed.',
  'sv-agreement-donut:overall-agreement':
    'Average agreement over all region and indicator pairs in scope. Agreement is the smaller rate divided by the larger rate, so 100% means the two sources match.',
  'sv-agreement-donut:agree':
    'Share of region and indicator pairs where the two sources agree by 80% or more.',
  'sv-agreement-donut:moderate':
    'Share of region and indicator pairs where the two sources agree by 60 to 79%.',
  'sv-agreement-donut:low':
    'Share of region and indicator pairs where the two sources agree by less than 60%.',
  'sv-data-trust-table':
    'For each region and indicator, the monthly rate per reporting facility in DHIS2 and in the EMR over the selected period, how closely they agree and which one is higher. Lowest agreement first. Source: DHIS2 and the EMR feed.',
  'sv-rr-timeliness':
    'Share of facility requisitions that arrived by the reporting deadline each month, with the typical delay in days. Source: eLMIS, the one source that records when each report arrived.',
};
