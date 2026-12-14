// Export the generated Ethiopian EPSS plan (src/ct/data/plan.ts) as the JSON payload
// shape the gateway's /api/ct/plan returns (see app/routes/ct.py) so a country profile
// can carry it as profile data. Usage:
//   bun ui/scripts/export-plan-et-json.ts > /tmp/plan-et.raw.json
import * as P from '../src/ct/data/plan';

const out = {
  regions: P.REGIONS,
  regionNames: P.REGION_NAMES,
  periods: P.PERIODS,
  currentPeriod: P.CURRENT_PERIOD,
  commodities: P.COMMODITIES,
  warehouses: P.WAREHOUSES,
  nodes: P.NODES,
  movements: P.MOVEMENTS,
  vehicleRuns: P.VEHICLE_RUNS,
  selectedId: P.SELECTED_ID,
  periodStats: P.PERIOD_STATS,
  summary: P.SUMMARY,
  baseline: P.BASELINE,
};
process.stdout.write(JSON.stringify(out));
