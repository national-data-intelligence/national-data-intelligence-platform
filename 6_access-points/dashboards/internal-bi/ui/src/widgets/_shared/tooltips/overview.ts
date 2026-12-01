/** Tooltip text for the Overview page, keyed by widget id, and by
 *  "<widget-id>:<metric-key>" where a card holds several figures. */
export const TOOLTIPS: Record<string, string> = {
  // Current situation
  'ov-brief':
    'Four national figures, each counted the same way as on the page it comes from. Select a card to open that page.',
  'ov-brief:active-episodes':
    'Disease outbreak episodes still active in the latest complete IDSR week, with the new cases reported that week. Source: DHIS2 IDSR.',
  'ov-brief:out-of-stock':
    'Hub and commodity pairs with no stock on the latest stock date. Source: HCMIS.',
  'ov-brief:out-within-30-days':
    'Hub and commodity pairs that still have stock but are projected to run out within 30 days of the latest stock date. Source: HCMIS.',
  'ov-brief:indicators-meeting-target':
    'Service indicators that met their target, out of the indicators that have a target, over the months shown. Source: DHIS2 HMIS.',

  // Headline
  'ov-benchmarks':
    'The size of the health system in the selected region: facilities, population, regions and woredas.',
  'ov-benchmarks:facilities':
    'Health facilities on the facility list for the selected region. Source: DHIS2 facility list.',
  'ov-benchmarks:population':
    'Population of the regions in view, in millions. Source: population and workforce reference.',
  'ov-benchmarks:regions':
    'Regions with at least one health facility in view.',
  'ov-benchmarks:woredas':
    'Woredas with at least one health facility, counted from the DHIS2 organisation unit tree.',

  // National Reliability Headline
  'ov-reliability-table':
    'Regions ranked by one score: 40% service coverage, 35% share of facilities reporting and 25% share of commodities with at least one month of stock. Coverage is the average over the months selected; stock is the latest month. Sources: DHIS2 HMIS and HCMIS.',

  // Priority concerns
  'ov-act-first-woredas':
    'Each row is one disease in one region. Immediate means cases are rising and a response commodity has under one month of stock; This week means cases are rising with under three months of stock, or no response commodity is tracked. Rising means at least 20% and 5 cases more than in the previous 4 weeks. Sources: DHIS2 IDSR and HCMIS.',

  // Data coverage and quality
  'ov-source-pulse':
    'One tile per data source. Where a source has a list of expected reports (DHIS2 and IDSR), the value is the share of expected reports received in the latest complete period; other sources show a dash.',
  'ov-source-pulse:DHIS2':
    'Monthly facility service reports (HMIS) sent through DHIS2. The value is reports received out of reports expected for the latest month.',
  'ov-source-pulse:IDSR':
    'Weekly woreda disease reports (IDSR) sent through DHIS2. The value is reports received out of reports expected for the latest complete week.',
  'ov-source-pulse:HCMIS':
    'Month-end stock records from HCMIS, the commodity management system. It has no list of expected reports, so there is no reporting rate.',
  'ov-source-pulse:EthioEMR':
    'Patient visits from EthioEMR, the electronic medical record. It has no list of expected reports, so there is no reporting rate.',
  'ov-source-pulse:MFR':
    'The Master Facility Registry, the list of health facilities. It is a registry, not a report, so there is no reporting rate.',
  'ov-source-pulse:Climate':
    'Weekly rainfall and temperature series used alongside disease trends. It has no list of expected reports, so there is no reporting rate.',
  'ov-trust-completeness':
    'Woredas that sent their weekly IDSR report, out of the woredas expected to report, for the latest complete week. The ring fills to that share. A report of zero cases counts as sent. Source: DHIS2 IDSR.',
  'ov-trust-completeness:change':
    'Change from the week before, in percentage points.',
  'ov-trust-mapping':
    'Facilities on the Master Facility Registry that are linked to a facility in DHIS2, as a share of all registry facilities. The dark part of the bar is the linked facilities. Source: MFR and DHIS2.',
  'ov-trust-silent':
    'Facilities on the DHIS2 facility list that are linked to a record in HCMIS, the commodity management system, as a share of all DHIS2 facilities. Linked means an HCMIS record has been matched to the facility, so the two sources can be read together. Source: DHIS2 and HCMIS.',
  'ov-disease-snapshot':
    'New cases of all notifiable diseases reported in the latest complete IDSR week. The bars show the cases of up to three diseases the outbreak detector flagged that week. Source: DHIS2 IDSR.',
  'ov-disease-snapshot:alerts':
    'Diseases the outbreak detector flagged in at least one woreda that week. Point at a bar to see its cases and the region where the alarm is highest.',
};
