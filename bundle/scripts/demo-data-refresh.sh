#!/usr/bin/env bash
# demo-data-refresh.sh - refresh the synthetic demonstration scenario on the live
# host through the supported data flow, on demand:
#
#   source generators -> source replicas -> ingestors -> lake -> dbt -> marts
#
# Nothing else does this on the live host: deploy.yml/ci-redeploy.sh never run a
# generator or an ingestor, and the pipeline_refresh DAG is paused by design. The
# GitHub workflow demo-data-refresh.yml calls this script on the self-hosted
# runner, in the same concurrency group as deploy.yml.
#
# DEFAULT IS A DRY RUN: it prints the plan and runs read-only pre-flight checks
# (kubectl get, docker inspect, read-only SELECTs). It writes nothing anywhere.
# --apply runs the selected steps, in this fixed order:
#
#   preflight   host, kubectl, active profile, source containers healthy, free
#               disk, no deploy or pipeline job running (always runs)
#   backup      pg_dump nhdw_vault + nhdw_ops (custom format), pg_dump of the
#               DHIS2 database, BACKUP DATABASE of every HCMIS SQL Server
#               database; each verified before the next step; files mode 600
#               in a dated folder under the backups area
#   climate     sources-up.sh up climate (generates weekly.csv if missing,
#               starts climate-api) from the stacks home, then a health check
#   generators  the scenario generators through their own entry points, with
#               NHDW_SCENARIO set (DHIS2 seed_ethiopia.py --scenario-delta, HMIS and
#               IDSR values the scenario changes; HCMISWDM synthesize.py and
#               synthesize_analytics.py after their dry runs pass; the warehouse
#               demo EMR fixture), all ending with the periods.json reference period
#   ingest      rerun only dhis2-ingest-dvs, hcmiswdm-ingest, climate-ingest
#   dbt         ch-raw-views -> dbt-staging -> bridge-sync -> dbt-vault ->
#               dbt-marts -> mdm-matcher (job logs kept in the run folder)
#   verify      scenario row counts per layer, compared with the pre-flight
#               baseline; the Gambela control rows must not change
#   ml          OFF unless asked (--with-ml or steps=...,ml): seed-ml.sh --retrain
#
# Any write step requires the backup step in the same run. On any failure the
# script stops and prints how to restore from the backups this run made.
#
# Usage:
#   demo-data-refresh.sh [--scenario=bg-malaria-2026] [--steps=all|a,b,c]
#                        [--apply] [--with-ml] [--backup-dir=DIR] [--sources-dir=DIR]
# Env:
#   NS                 k8s namespace (default nhdw)
#   NHDW_BACKUP_DIR    backups area (default $HOME/nhdw-backups, the convention
#                      predeploy-check.sh reads)
#   NHDW_SOURCES_DIR   the source stacks home that docker compose runs from
#                      (default /opt/nhdw-external/sources when it exists). Never
#                      the runner work dir: actions/checkout cleans it, and
#                      deploy.yml refuses to run while a container mounts from it.
#   NHDW_RUNNER_WS     runner work dir (default: the nhdw runner's)
#   INGEST_WAIT        per-ingestor budget in seconds (default 1500)
#   DHIS2_ADMIN_USER / DHIS2_ADMIN_PASSWORD   passed to the DHIS2 seeder (its
#                      own defaults apply when unset or empty)
# Exit: 0 = done (or dry run with no FAIL), 1 = FAIL, 2 = usage error.
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NS="${NS:-nhdw}"
export PATH="$HOME/.local/bin:$PATH"   # kustomize on the runner
GH_REPO="national-data-intelligence/national-data-intelligence-platform"
RUNNER_WS="${NHDW_RUNNER_WS:-/opt/actions-runner/_work/national-data-intelligence-platform/national-data-intelligence-platform}"
SRC="$REPO/0_external/sources"         # generator entry points (checkout copy)
SQLCMD=/opt/mssql-tools18/bin/sqlcmd
INGEST_WAIT="${INGEST_WAIT:-1500}"

SCENARIO="${NHDW_SCENARIO:-bg-malaria-2026}"
# The reference period's last day: every generator ends its data there.
PERIODS_JSON="$REPO/bundle/seeds/entity-model/_build/periods.json"
EMR_FIXTURE="$REPO/3_storage/postgres/init/30_demo_patient_phi.sql"
REF_END="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["days"][-1]["day_id"])' "$PERIODS_JSON" 2>/dev/null)"
STEPS_ARG="all"
APPLY=0
WITH_ML=0
BACKUP_ROOT="${NHDW_BACKUP_DIR:-$HOME/nhdw-backups}"
STACKS_SRC="${NHDW_SOURCES_DIR:-}"

ORDER=(preflight backup climate generators ingest dbt verify ml)
DEFAULT_STEPS="preflight,backup,climate,generators,ingest,dbt,verify"
INGEST_JOBS=(dhis2-ingest-dvs hcmiswdm-ingest climate-ingest)
DBT_CHAIN=("ch-raw-views 420" "dbt-staging 1200" "bridge-sync 1800" "dbt-vault 2400" "dbt-marts 2400" "mdm-matcher 420")

usage() { sed -n '2,54p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
for a in "$@"; do case "$a" in
  --scenario=*)    SCENARIO="${a#--scenario=}" ;;
  --steps=*)       STEPS_ARG="${a#--steps=}" ;;
  --apply)         APPLY=1 ;;
  --dry-run)       APPLY=0 ;;
  --with-ml)       WITH_ML=1 ;;
  --backup-dir=*)  BACKUP_ROOT="${a#--backup-dir=}" ;;
  --sources-dir=*) STACKS_SRC="${a#--sources-dir=}" ;;
  -h|--help)       usage; exit 0 ;;
  *) echo "unknown argument: $a (see --help)" >&2; exit 2 ;;
esac; done

# ── logging: every line carries a UTC timestamp ──────────────────────────────
ts()    { date -u +%Y-%m-%dT%H:%M:%SZ; }
log()   { printf '%s  %s\n' "$(ts)" "$*"; }
stamp() { while IFS= read -r l; do printf '%s      %s\n' "$(ts)" "$l"; done; }
FAILS=0; WARNS=0
pass()  { log "  PASS  $*"; }
warn()  { log "  WARN  $*"; WARNS=$((WARNS+1)); }
fail()  { log "  FAIL  $*"; FAILS=$((FAILS+1)); }
info()  { log "        $*"; }

# ── inputs ───────────────────────────────────────────────────────────────────
[[ "$SCENARIO" =~ ^[a-z0-9][a-z0-9-]{1,63}$ ]] || { echo "bad scenario name: $SCENARIO" >&2; exit 2; }
[ "$STEPS_ARG" = "all" ] && STEPS_ARG="$DEFAULT_STEPS"
declare -A WANT=([preflight]=1)
IFS=',' read -r -a _req <<<"$STEPS_ARG"
for s in "${_req[@]}"; do
  s="${s//[[:space:]]/}"; [ -z "$s" ] && continue
  case " ${ORDER[*]} " in *" $s "*) WANT[$s]=1 ;; *) echo "unknown step: $s (allowed: ${ORDER[*]}, all)" >&2; exit 2 ;; esac
done
[ "$WITH_ML" = 1 ] && WANT[ml]=1
want() { [ -n "${WANT[$1]:-}" ]; }
SELECTED=(); for s in "${ORDER[@]}"; do want "$s" && SELECTED+=("$s"); done
WRITE_STEPS=0
for s in climate generators ingest dbt ml; do want "$s" && WRITE_STEPS=1; done
if [ "$APPLY" = 1 ] && [ "$WRITE_STEPS" = 1 ] && ! want backup; then
  echo "refusing: a step that writes data was selected without the backup step" >&2; exit 2
fi
# an empty secret in the workflow must not become an empty password
[ -n "${DHIS2_ADMIN_USER:-}" ] || unset DHIS2_ADMIN_USER
[ -n "${DHIS2_ADMIN_PASSWORD:-}" ] || unset DHIS2_ADMIN_PASSWORD

# stacks home: where docker compose runs the source replicas from
if [ -z "$STACKS_SRC" ]; then
  if [ -d /opt/nhdw-external/sources ]; then STACKS_SRC=/opt/nhdw-external/sources; else STACKS_SRC="$SRC"; fi
fi

# ── read-only helpers ────────────────────────────────────────────────────────
vault_ro() { # SQL on stdin -> TSV, session forced read-only
  kubectl -n "$NS" exec -i postgres-vault-0 -- sh -c \
    'PGOPTIONS="-c default_transaction_read_only=on" psql -X -U "$POSTGRES_USER" -d nhdw_vault -t -A -F "	" -P footer=off -v ON_ERROR_STOP=1 -f -'
}
mssql_q() { # one query, run inside the container with its own SA password
  docker exec hcmiswdm-sqlserver sh -c "$SQLCMD"' -S localhost -U sa -P "$SA_PASSWORD" -C -b -h -1 -W -s "	" -Q "$1"' _ "SET NOCOUNT ON; $1"
}
health() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null; }
under() { case "$(readlink -m "$1")/" in "$(readlink -m "$2")"/*) return 0 ;; esac; return 1; }
climate_mount() { docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' climate-api 2>/dev/null; }
dhis2_curl() { # path -> HTTP status, credentials kept off the command line
  printf 'user = "%s:%s"\n' "${DHIS2_ADMIN_USER:-admin}" "${DHIS2_ADMIN_PASSWORD:-district}" \
    | curl -s -o /dev/null -w '%{http_code}' -K - --max-time 15 "http://127.0.0.1:8080$1"
}
render_jobs() { kustomize build --load-restrictor=LoadRestrictionsNone "$REPO/1_infrastructure/k8s/jobs"; }

# Scenario verification: row counts per layer. Read-only. GA rows are the
# control (Gambela must not change); climate rows were 0 everywhere before the
# climate lane was restored.
read -r -d '' VERIFY_SQL <<'SQL'
WITH bg AS (SELECT id FROM nhdw_landing.stg_dhis2__organisation_units WHERE code = 'ET-BG'),
dv AS (
  SELECT de.code, dv.period, dv.value
  FROM nhdw_landing.stg_dhis2__data_value_sets dv
  JOIN nhdw_landing.stg_dhis2__data_elements de ON de.id = dv.data_element
  JOIN nhdw_landing.stg_dhis2__organisation_units ou ON ou.id = dv.org_unit
  WHERE de.code IN ('IDSR-MAL-C', 'MAL-RDT')
    AND ou.path LIKE '%/' || (SELECT id FROM bg) || '%'),
assa AS (
  SELECT f.date_id, f.soh
  FROM nhdw_landing.stg_hcmiswdm__fact_dailyrecord f
  JOIN nhdw_landing.stg_hcmiswdm__dim_environment e ON e.environment_id = f.environment_id
  JOIN nhdw_landing.stg_hcmiswdm__dim_item i ON i.item_id = f.item_id
  WHERE e.environment_code = 'ASSA' AND i.full_item_name = 'Malaria RDT pf/pv'),
assa_last AS (   -- the latest month, all supply modes summed
  SELECT f.date_id, sum(f.standard_quantity_requested) AS requested, sum(f.standard_issued) AS issued, count(*) AS n
  FROM nhdw_landing.stg_hcmiswdm__fact_dailyrecord f
  JOIN nhdw_landing.stg_hcmiswdm__dim_environment e ON e.environment_id = f.environment_id
  JOIN nhdw_landing.stg_hcmiswdm__dim_item i ON i.item_id = f.item_id
  WHERE e.environment_code = 'ASSA' AND i.full_item_name = 'Malaria RDT pf/pv'
    AND f.date_id = (SELECT max(date_id) FROM nhdw_landing.stg_hcmiswdm__fact_dailyrecord)
  GROUP BY f.date_id)
SELECT 'layer', 'check', 'rows', 'periods', 'first', 'last', 'total'
UNION ALL
SELECT 'landing', 'BG IDSR malaria weeks', count(*)::text, count(DISTINCT period)::text,
       min(split_part(period,'W',1)||'-W'||lpad(split_part(period,'W',2),2,'0')),
       max(split_part(period,'W',1)||'-W'||lpad(split_part(period,'W',2),2,'0')),
       round(sum(value::numeric))::text
  FROM dv WHERE code = 'IDSR-MAL-C'
UNION ALL
SELECT 'mart', 'BG malaria weeks', count(*)::text, count(DISTINCT iso_week)::text, min(iso_week), max(iso_week), sum(new_cases)::text
  FROM bi_idsr.mart_idsr_disease_weekly WHERE region_id = 'BG' AND disease_code = 'MAL'
UNION ALL
SELECT 'mart', 'GA malaria weeks (control)', count(*)::text, count(DISTINCT iso_week)::text, min(iso_week), max(iso_week), sum(new_cases)::text
  FROM bi_idsr.mart_idsr_disease_weekly WHERE region_id = 'GA' AND disease_code = 'MAL'
UNION ALL
SELECT 'landing', 'ASSA Malaria RDT months', count(*)::text, count(DISTINCT date_id / 100)::text,
       min((date_id / 100)::text), max((date_id / 100)::text), round(sum(soh::numeric))::text
  FROM assa
UNION ALL
SELECT 'landing', 'ASSA Malaria RDT days without stock, latest month', n::text, '1', (date_id / 100)::text, (date_id / 100)::text,
       CASE WHEN requested > issued THEN round(30 * (requested - issued) / requested, 1) ELSE 0 END::text
  FROM assa_last
UNION ALL
SELECT 'landing', 'HCMIS vaccine weekly records', count(*)::text, count(DISTINCT date)::text, min(date)::text, max(date)::text, ''
  FROM nhdw_landing.stg_hcmiswdm__vaccine_dailyrecord
UNION ALL
SELECT 'landing', 'EMR fixture encounters', count(*)::text, count(DISTINCT date_trunc('month', encounter_date))::text,
       min(encounter_date)::text, max(encounter_date)::text, ''
  FROM nhdw_landing.demo_patient_phi
UNION ALL
SELECT 'mart', 'BG Malaria RDT months', count(*)::text, count(DISTINCT month_id)::text, min(month_id), max(month_id), round(sum(soh_eom_avg)::numeric)::text
  FROM bi_supply.mart_supply_region_stock WHERE region_id = 'BG' AND commodity_name = 'Malaria RDT pf/pv'
UNION ALL
SELECT 'mart', 'GA Malaria RDT months (control)', count(*)::text, count(DISTINCT month_id)::text, min(month_id), max(month_id), round(sum(soh_eom_avg)::numeric)::text
  FROM bi_supply.mart_supply_region_stock WHERE region_id = 'GA' AND commodity_name = 'Malaria RDT pf/pv'
UNION ALL
SELECT 'landing', 'BG MAL-RDT values', count(*)::text, count(DISTINCT period)::text, min(period), max(period), round(sum(value::numeric))::text
  FROM dv WHERE code = 'MAL-RDT'
UNION ALL
SELECT 'mart', 'BG MAL-RDT months', count(*)::text, count(DISTINCT month_id)::text, min(month_id), max(month_id), round(sum(total_value)::numeric)::text
  FROM bi_hmis.mart_hmis_indicator_coverage WHERE region_id = 'BG' AND indicator_id = 'MAL-RDT'
UNION ALL
SELECT 'mart', 'GA MAL-RDT months (control)', count(*)::text, count(DISTINCT month_id)::text, min(month_id), max(month_id), round(sum(total_value)::numeric)::text
  FROM bi_hmis.mart_hmis_indicator_coverage WHERE region_id = 'GA' AND indicator_id = 'MAL-RDT'
UNION ALL
SELECT 'landing', 'climate rows', count(*)::text, count(DISTINCT iso_week)::text, min(iso_week), max(iso_week), count(DISTINCT region_id)::text
  FROM nhdw_landing.stg_climate__weekly
UNION ALL
SELECT 'vault', 'climate rows (sat)', count(*)::text, count(DISTINCT week_start)::text, min(week_start)::text, max(week_start)::text, ''
  FROM nhdw_vault_raw.sat_climate_week
UNION ALL
SELECT 'mart', 'climate rows with rainfall', count(*)::text, count(DISTINCT iso_week)::text, min(iso_week), max(iso_week), count(DISTINCT region_id)::text
  FROM bi_idsr.mart_idsr_climate_drivers WHERE rainfall_mm IS NOT NULL;
SQL
verify_table() { printf '%s\n' "$VERIFY_SQL" | vault_ro 2>&1; }
show_table() { column -t -s $'\t' | stamp; }
col() { awk -F'\t' -v c="$1" -v k="$2" '$2==k{print $c}'; }   # col <n> <check> < table
row() { awk -F'\t' -v k="$1" '$2==k'; }                          # row <check> < table

# ── restore guidance (printed on failure, and saved in the run folder) ───────
RUN_DIR=""; WRITES_STARTED=0; CLIMATE_EXISTED=0
declare -a BK_FILES=()
restore_text() {
  echo "HOW TO RESTORE (backups of run $SCENARIO, folder ${RUN_DIR:-none})"
  echo "Take the steps for the systems the failed run had reached. Expect a short"
  echo "dashboard outage while the warehouse database is restored."
  local f db
  for f in "${BK_FILES[@]}"; do
    db="$(basename "$f")"; db="${db%%-[0-9]*}"
    case "$f" in
      */vault-*)
        echo
        echo "# warehouse database ${db#vault-} (pod postgres-vault-0)"
        echo "kubectl -n $NS exec -i postgres-vault-0 -- sh -c 'pg_restore -U \"\$POSTGRES_USER\" -d ${db#vault-} --clean --if-exists --single-transaction' < $f" ;;
      */dhis2-*)
        echo
        echo "# DHIS2 source database (container dhis2-db); stop the web app first"
        echo "docker stop dhis2-web"
        echo "docker exec -i dhis2-db sh -c 'pg_restore -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" --clean --if-exists --single-transaction' < $f"
        echo "docker start dhis2-web" ;;
      */mssql-*)
        echo
        echo "# HCMIS SQL Server database ${db#mssql-} (container hcmiswdm-sqlserver)"
        echo "docker cp $f hcmiswdm-sqlserver:/tmp/restore-${db#mssql-}.bak"
        echo "docker exec -u root hcmiswdm-sqlserver chown mssql:0 /tmp/restore-${db#mssql-}.bak"
        echo "docker exec hcmiswdm-sqlserver sh -c '$SQLCMD -S localhost -U sa -P \"\$SA_PASSWORD\" -C -b -Q \"ALTER DATABASE [${db#mssql-}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; RESTORE DATABASE [${db#mssql-}] FROM DISK = N'\\''/tmp/restore-${db#mssql-}.bak'\\'' WITH REPLACE; ALTER DATABASE [${db#mssql-}] SET MULTI_USER\"'"
        echo "docker exec -u root hcmiswdm-sqlserver rm -f /tmp/restore-${db#mssql-}.bak" ;;
    esac
  done
  echo
  if [ "$CLIMATE_EXISTED" = 0 ]; then
    echo "# climate-api did not exist before this run; to take it away again:"
    echo "docker compose -f $STACKS_SRC/Climate/docker-compose.yml down"
  fi
  echo
  echo "# The lake (nhdw-raw) is not backed up. After restoring the sources it still"
  echo "# holds the rows this run ingested, and DHIS2 values ingested by this run carry"
  echo "# a newer lastUpdated than the restored ones. Restoring nhdw_vault puts the"
  echo "# dashboards back; before the next dbt run, rebuild the lake from the restored"
  echo "# sources: bash bundle/scripts/seed-realistic.sh --full-refresh"
}
die() {
  log "STOPPED: $*"
  if [ "$WRITES_STARTED" = 1 ]; then
    restore_text | stamp
  else
    log "no data was changed by this run (no write step had started)"
  fi
  exit 1
}

# ── preflight (read-only) ────────────────────────────────────────────────────
preflight() {
  log "== preflight (read-only) =="
  log "host $(hostname)  user $(id -un)  repo $REPO @ $(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo '?')"
  local c miss=""
  for c in kubectl kustomize docker python3 curl sha256sum column git; do command -v "$c" >/dev/null || miss="$miss $c"; done
  [ -z "$miss" ] && pass "tools present (kubectl kustomize docker python3 curl sha256sum column git)" || fail "missing tools:$miss"

  # active country profile: the scenario is Ethiopian synthetic data
  local active
  active="$(cat /opt/nhdw-state/ACTIVE 2>/dev/null || cat /opt/nhdw-profiles/ACTIVE 2>/dev/null || echo et-v3)"
  if [ "$active" = "et-v3" ] && [ "${NHDW_PROFILE:-et-v3}" = "et-v3" ]; then
    pass "active profile et-v3 (the scenario is Ethiopian synthetic data)"
  else
    fail "active profile is '$active' (NHDW_PROFILE='${NHDW_PROFILE:-}'); the scenario applies to et-v3 only"
  fi

  # cluster
  if kubectl -n "$NS" get ns "$NS" >/dev/null 2>&1; then
    pass "kubectl reaches namespace $NS"
    local nr; nr=$(kubectl get nodes --no-headers 2>/dev/null | awk '$2!="Ready"{print $1}' | tr '\n' ' ')
    [ -z "$nr" ] && pass "every node Ready" || fail "nodes not Ready: $nr"
    [ "$(kubectl -n "$NS" get pod postgres-vault-0 -o jsonpath='{.status.phase}' 2>/dev/null)" = Running ] \
      && pass "postgres-vault-0 Running" || fail "postgres-vault-0 is not Running"
    # capture first: with pipefail, grep -q closing the pipe early fails the pipeline
    local pods; pods=$(kubectl -n "$NS" get pods --no-headers 2>/dev/null)
    grep -q '^clickhouse-.* Running' <<<"$pods" \
      && pass "clickhouse Running" || fail "no Running clickhouse pod"
    local active_jobs
    active_jobs=$(kubectl -n "$NS" get jobs -o jsonpath='{range .items[?(@.status.active>0)]}{.metadata.name} {end}' 2>/dev/null)
    [ -z "$active_jobs" ] && pass "no Job is running in $NS" || fail "Jobs still running in $NS: $active_jobs"
    # every Job this run needs must exist in the jobs kustomization
    local names need missing=""
    names=$(render_jobs 2>/dev/null | python3 -c 'import sys,yaml; [print(d["metadata"]["name"]) for d in yaml.safe_load_all(sys.stdin) if d and d.get("kind")=="Job"]' 2>/dev/null)
    for need in "${INGEST_JOBS[@]}" ${DBT_CHAIN[@]%% *}; do
      grep -qx "$need" <<<"$names" || missing="$missing $need"
    done
    [ -z "$missing" ] && pass "jobs kustomization renders every Job this run uses" || fail "Jobs missing from the jobs kustomization:$missing"
  else
    fail "kubectl cannot reach namespace $NS (KUBECONFIG=${KUBECONFIG:-default})"
  fi

  # no deploy or other pipeline run in flight
  local busy
  # the script must be what the shell runs (bash x.sh), not text inside bash -c
  busy=$(ps -eo pid=,args= | awk -v me="$$" '$1!=me && $2 ~ /(^|\/)(ba)?sh$/ && $3 ~ /(^|\/)(ci-redeploy|seed-realistic|bootstrap|sources-up|run-dbt-from-host|seed-ml)\.sh$/' | cut -c1-120)
  [ -z "$busy" ] && pass "no deploy, seed or sources script is running on the host" || { fail "scripts running on the host:"; printf '%s\n' "$busy" | stamp; }
  local q; q=$(ls -A /opt/nhdw-state/swap-requests 2>/dev/null | wc -l)
  [ "${q:-0}" = 0 ] && pass "no profile swap queued" || fail "$q profile swap request(s) queued in /opt/nhdw-state/swap-requests"
  local runs
  if runs=$(curl -fs --max-time 10 "https://api.github.com/repos/$GH_REPO/actions/runs?per_page=50" 2>/dev/null); then
    local live
    live=$(printf '%s' "$runs" | python3 -c '
import sys, json
for r in json.load(sys.stdin).get("workflow_runs", []):
    if r.get("path", "").endswith(("/deploy.yml", "/provision.yml")) and r.get("status") not in ("completed",):
        print(r["path"].rsplit("/", 1)[-1], r["status"], r["id"])' 2>/dev/null | tr '\n' ' ')
    [ -z "$live" ] && pass "no deploy.yml or provision.yml run in flight on GitHub" || fail "deploy/provision runs in flight: $live"
  else
    warn "could not read workflow runs from GitHub; check by hand that no deploy is running"
  fi

  # source replicas
  local s
  for s in dhis2-db dhis2-web hcmiswdm-sqlserver; do
    [ "$(health "$s")" = healthy ] && pass "$s healthy" || fail "$s is '$(health "$s")', not healthy"
  done
  local code; code=$(dhis2_curl /api/system/info.json)
  [ "$code" = 200 ] && pass "DHIS2 API answers with the seeder credentials" || fail "DHIS2 API returned $code for the seeder credentials"
  if docker inspect climate-api >/dev/null 2>&1; then
    CLIMATE_EXISTED=1
    local wd; wd=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' climate-api)
    info "climate-api exists ($(health climate-api)), compose dir $wd, serves $(climate_mount)"
    [ "$(readlink -m "$wd")" = "$(readlink -m "$STACKS_SRC/Climate")" ] \
      && pass "climate-api runs from the stacks home" \
      || fail "climate-api was started from $wd, not $STACKS_SRC/Climate; compose would collide"
  else
    info "climate-api absent (expected on this host: the climate step creates it)"
  fi

  # stacks home: never the runner work dir
  info "stacks home: $STACKS_SRC"
  if under "$STACKS_SRC" "$RUNNER_WS" || { [ -n "${GITHUB_WORKSPACE:-}" ] && under "$STACKS_SRC" "$GITHUB_WORKSPACE"; }; then
    fail "stacks home is inside the runner work dir; a container started from it blocks every deploy (deploy.yml guard) and loses its files on the next checkout"
  elif [ -f "$STACKS_SRC/Climate/docker-compose.yml" ]; then
    pass "stacks home is outside the runner work dir and has Climate/docker-compose.yml"
    local csv_home; csv_home="$(readlink -m "$STACKS_SRC/Climate/../../..")/bundle/seeds/sources/climate"
    info "climate-api will serve $csv_home/weekly.csv (where that compose file mounts from)"
    if [ "$(readlink -m "$STACKS_SRC")" != "$(readlink -m "$SRC")" ]; then
      local f drift=""
      for f in generate_climate.py docker-compose.yml api/app.py api/Dockerfile api/requirements.txt; do
        cmp -s "$STACKS_SRC/Climate/$f" "$SRC/Climate/$f" || drift="$drift $f"
      done
      [ -z "$drift" ] && pass "stacks home Climate files match this checkout" \
        || fail "stacks home Climate files differ from this checkout:$drift (sync $STACKS_SRC/Climate first)"
    fi
  else
    fail "no Climate/docker-compose.yml under $STACKS_SRC"
  fi

  # generator entry points, and do they know the scenario?
  local g gmiss="" gscn=""
  for g in DHIS2/scripts/seed_ethiopia.py IDSR/seed_idsr_dhis2.py HCMISWDM/scripts/synthesize.py \
           HCMISWDM/scripts/synthesize_analytics.py HCMISWDM/scripts/synthesize_dispatch.py Climate/generate_climate.py; do
    [ -f "$SRC/$g" ] || gmiss="$gmiss $g"
    grep -q NHDW_SCENARIO "$SRC/$g" 2>/dev/null && gscn="$gscn $g"
  done
  [ -z "$gmiss" ] && pass "generator entry points present" || fail "generator entry points missing:$gmiss"

  # every supply-lane input ends with the reference period, not the wall clock
  if [[ "$REF_END" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
    pass "reference period ends $REF_END (periods.json)"
  else
    fail "could not read the reference period end from $PERIODS_JSON"
  fi
  if grep -q 'date\.today()' "$SRC/HCMISWDM/scripts/synthesize.py" || ! grep -q '_history_end()' "$SRC/HCMISWDM/scripts/synthesize.py"; then
    fail "HCMISWDM synthesize.py still dates the vaccine history from the run date"
  else
    pass "HCMISWDM synthesize.py ends the vaccine history with periods.json"
  fi
  if [ -n "$REF_END" ] && grep -q "DATE '$REF_END'" "$EMR_FIXTURE" && ! grep -q 'now()::date' "$EMR_FIXTURE"; then
    pass "the demo EMR fixture ends $REF_END"
  else
    fail "the demo EMR fixture ($EMR_FIXTURE) does not end with the reference period $REF_END"
  fi
  if [ -n "$gscn" ]; then
    pass "generators that read NHDW_SCENARIO:$gscn"
  elif want generators; then
    fail "no generator in this checkout reads NHDW_SCENARIO; the generators step would only rebuild the baseline (merge the scenario generators first)"
  else
    info "no generator in this checkout reads NHDW_SCENARIO (generators step not selected)"
  fi

  # disk: the dumps must fit with room to spare (sizes are uncompressed, an upper bound)
  local pgb dhb msb need avail
  pgb=$(printf "SELECT sum(pg_database_size(d)) FROM unnest(array['nhdw_vault','nhdw_ops']) d;" | vault_ro 2>/dev/null | tail -1 | tr -dc 0-9)
  dhb=$(docker exec dhis2-db sh -c 'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT pg_database_size(current_database())"' 2>/dev/null | tr -dc 0-9)
  msb=$(mssql_q "SELECT CAST(SUM(CAST(size AS bigint))*8192 AS bigint) FROM sys.master_files WHERE database_id > 4 AND type = 0" 2>/dev/null | tr -dc 0-9)
  need=$(( ${pgb:-0} + ${dhb:-0} + ${msb:-0} + 5*1024*1024*1024 ))
  local probe="$BACKUP_ROOT"; while [ ! -d "$probe" ]; do probe="$(dirname "$probe")"; done
  avail=$(( $(df -Pk "$probe" | awk 'NR==2{print $4}') * 1024 ))
  info "database sizes: warehouse $(( ${pgb:-0}/1048576 )) MB, DHIS2 $(( ${dhb:-0}/1048576 )) MB, SQL Server $(( ${msb:-0}/1048576 )) MB"
  if [ -z "$pgb" ] || [ -z "$dhb" ] || [ -z "$msb" ]; then
    fail "could not read every database size (warehouse='$pgb' dhis2='$dhb' sqlserver='$msb')"
  elif [ "$avail" -gt "$need" ]; then
    pass "free disk at $probe: $(( avail/1073741824 )) GB, need at most $(( need/1073741824 )) GB"
  else
    fail "free disk at $probe: $(( avail/1073741824 )) GB, need up to $(( need/1073741824 )) GB"
  fi

  log "-- baseline scenario counts (read-only)"
  BASELINE="$(verify_table)"
  printf '%s\n' "$BASELINE" | show_table
  log "preflight: FAIL=$FAILS WARN=$WARNS"
}

# ── plan ─────────────────────────────────────────────────────────────────────
print_plan() {
  log "== plan: scenario $SCENARIO, steps ${SELECTED[*]}, mode $([ "$APPLY" = 1 ] && echo APPLY || echo DRY-RUN) =="
  local s
  for s in "${SELECTED[@]}"; do case "$s" in
    preflight)  info "preflight   read-only checks above" ;;
    backup)     info "backup      into $BACKUP_ROOT/demo-refresh-<UTC>-$SCENARIO/ (dir 700, files 600):"
                info "              kubectl exec postgres-vault-0 -- pg_dump -Fc nhdw_vault | nhdw_ops, each checked with pg_restore -l"
                info "              docker exec dhis2-db pg_dump -Fc dhis2, checked with pg_restore -l"
                info "              hcmiswdm-sqlserver: BACKUP DATABASE <each user db> WITH COPY_ONLY, CHECKSUM;"
                info "              RESTORE VERIFYONLY + HEADERONLY; docker cp out; sha256 compared" ;;
    climate)    info "climate     NHDW_SOURCES_DIR=$STACKS_SRC sources-up.sh up climate; wait for climate-api healthy;"
                info "              /healthz 200; mount must be outside the runner work dir" ;;
    generators) info "generators  NHDW_SCENARIO=$SCENARIO NHDW_PROFILE=et-v3:"
                info "              climate CSV for the IDSR coupling: generate_climate.py in the checkout, must equal the served CSV"
                info "              (cd 0_external/sources/DHIS2 && python3 scripts/seed_ethiopia.py --scenario-delta)   only the changed values"
                info "              HCMISWDM dry runs into the run folder: no vaccine row after $REF_END, scenario check kept"
                info "              (cd 0_external/sources/HCMISWDM && python3 scripts/synthesize.py)   vaccine tables, one transaction"
                info "              (cd 0_external/sources/HCMISWDM && python3 scripts/synthesize_analytics.py)   analytics tables"
                info "              psql nhdw_vault < 3_storage/postgres/init/30_demo_patient_phi.sql   demo EMR fixture (truncate + insert)"
                info "              print the SynthMeta markers after" ;;
    ingest)     info "ingest      in-cluster reachability probe (8080, 1433, 8095), then one at a time:"
                info "              ${INGEST_JOBS[*]} (budget ${INGEST_WAIT}s each)" ;;
    dbt)        info "dbt         one at a time, each waited on (name:budget seconds):"
                info "              $(printf '%s ' "${DBT_CHAIN[@]/ /:}")" ;;
    verify)     info "verify      scenario counts per layer vs the baseline; GA control rows must be unchanged;"
                info "              supply-lane rows end by $REF_END; ASSA RDT days match the generator's scenario check" ;;
    ml)         info "ml          NHDW_ML_ONLY=${ML_ONLY:-all} bash bundle/scripts/seed-ml.sh --retrain (Phase 4)" ;;
  esac; done
}

# ── job runner (same contract as ci-redeploy.sh run_job) ─────────────────────
run_job() { # name timeout-seconds
  local job="$1" budget="$2" waited=0 state=""
  printf '%s\n' "$JOBS_YAML" | JOB="$job" python3 -c '
import os, sys, yaml
for d in yaml.safe_load_all(sys.stdin):
    if d and d.get("kind") == "Job" and d["metadata"]["name"] == os.environ["JOB"]:
        print(yaml.safe_dump(d)); break' > "$RUN_DIR/jobs/$job.yaml"
  [ -s "$RUN_DIR/jobs/$job.yaml" ] || die "job $job not found in the jobs kustomization"
  log "run job $job (budget ${budget}s)"
  kubectl -n "$NS" delete job "$job" --ignore-not-found --wait=true >/dev/null 2>&1
  kubectl -n "$NS" apply -f "$RUN_DIR/jobs/$job.yaml" 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "could not apply job $job"
  while [ "$waited" -lt "$budget" ]; do
    if ! kubectl -n "$NS" get "job/$job" >/dev/null 2>&1; then state=gone; break; fi
    [ "$(kubectl -n "$NS" get "job/$job" -o jsonpath='{.status.conditions[?(@.type=="Complete")].status}' 2>/dev/null)" = True ] && { state=complete; break; }
    [ "$(kubectl -n "$NS" get "job/$job" -o jsonpath='{.status.conditions[?(@.type=="Failed")].status}' 2>/dev/null)" = True ] && { state=failed; break; }
    sleep 10; waited=$((waited + 10))
  done
  # keep the job log in the run folder whatever happened
  kubectl -n "$NS" logs "job/$job" --all-containers --timestamps > "$RUN_DIR/logs/$job.log" 2>&1 || true
  case "$state" in
    complete) log "  job $job complete after ${waited}s (log: $RUN_DIR/logs/$job.log)" ;;
    failed)   tail -25 "$RUN_DIR/logs/$job.log" | stamp; die "job $job FAILED after ${waited}s" ;;
    gone)     die "job $job no longer exists (deleted outside this run while waiting)" ;;
    *)        tail -25 "$RUN_DIR/logs/$job.log" | stamp; die "job $job still running after ${budget}s" ;;
  esac
}

# ── steps that write ─────────────────────────────────────────────────────────
step_backup() {
  log "== backup =="
  local f n
  for db in nhdw_vault nhdw_ops; do
    f="$RUN_DIR/vault-$db-$STAMP.dump"
    log "pg_dump $db -> $f"
    kubectl -n "$NS" exec postgres-vault-0 -- sh -c 'pg_dump -U "$POSTGRES_USER" -d "$1" -Fc' _ "$db" > "$f" \
      || die "pg_dump of $db failed"
    chmod 600 "$f"
    n=$(kubectl -n "$NS" exec -i postgres-vault-0 -- pg_restore -l < "$f" 2>/dev/null | grep -c ';' || true)
    [ "${n:-0}" -gt 0 ] || die "pg_restore -l could not read $f"
    BK_FILES+=("$f"); log "  ok: $(du -h "$f" | cut -f1), $n TOC entries"
  done

  f="$RUN_DIR/dhis2-dhis2-$STAMP.dump"
  log "pg_dump DHIS2 (dhis2-db) -> $f"
  docker exec dhis2-db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$f" || die "pg_dump of the DHIS2 database failed"
  chmod 600 "$f"
  n=$(docker exec -i dhis2-db pg_restore -l < "$f" 2>/dev/null | grep -c ';' || true)
  [ "${n:-0}" -gt 0 ] || die "pg_restore -l could not read $f"
  BK_FILES+=("$f"); log "  ok: $(du -h "$f" | cut -f1), $n TOC entries"

  local dbs in_ctr hs cs hdr
  dbs=$(mssql_q "SELECT name FROM sys.databases WHERE database_id > 4 AND state_desc = 'ONLINE' ORDER BY name") \
    || die "could not list the SQL Server databases"
  [ -n "$dbs" ] || die "no user database found on hcmiswdm-sqlserver"
  for db in $dbs; do
    in_ctr="/tmp/nhdw-demo-refresh-$db-$STAMP.bak"; f="$RUN_DIR/mssql-$db-$STAMP.bak"
    log "BACKUP DATABASE [$db] (hcmiswdm-sqlserver) -> $f"
    mssql_q "BACKUP DATABASE [$db] TO DISK = N'$in_ctr' WITH COPY_ONLY, CHECKSUM, INIT, FORMAT" 2>&1 | stamp
    [ "${PIPESTATUS[0]}" = 0 ] || die "BACKUP DATABASE [$db] failed"
    mssql_q "RESTORE VERIFYONLY FROM DISK = N'$in_ctr' WITH CHECKSUM" 2>&1 | stamp
    [ "${PIPESTATUS[0]}" = 0 ] || die "RESTORE VERIFYONLY failed for [$db]"
    hdr=$(mssql_q "RESTORE HEADERONLY FROM DISK = N'$in_ctr'" 2>/dev/null)
    grep -qw "$db" <<<"$hdr" || die "RESTORE HEADERONLY does not name [$db]"
    docker cp "hcmiswdm-sqlserver:$in_ctr" "$f" >/dev/null || die "docker cp of the [$db] backup failed"
    chmod 600 "$f"
    hs=$(sha256sum "$f" | cut -d' ' -f1); cs=$(docker exec hcmiswdm-sqlserver sha256sum "$in_ctr" | cut -d' ' -f1)
    [ -n "$hs" ] && [ "$hs" = "$cs" ] || die "the copied [$db] backup does not match the one in the container"
    docker exec -u root hcmiswdm-sqlserver rm -f "$in_ctr"
    BK_FILES+=("$f"); log "  ok: $(du -h "$f" | cut -f1), VERIFYONLY + HEADERONLY passed, sha256 matches"
  done

  { printf 'file\tbytes\tsha256\n'
    for f in "${BK_FILES[@]}"; do printf '%s\t%s\t%s\n' "$f" "$(stat -c %s "$f")" "$(sha256sum "$f" | cut -d' ' -f1)"; done
  } > "$RUN_DIR/MANIFEST.tsv"
  restore_text > "$RUN_DIR/RESTORE.txt"
  chmod 600 "$RUN_DIR/MANIFEST.tsv" "$RUN_DIR/RESTORE.txt"
  log "backups verified; manifest $RUN_DIR/MANIFEST.tsv, restore steps $RUN_DIR/RESTORE.txt"
}

step_climate() {
  log "== climate =="
  WRITES_STARTED=1
  NHDW_SOURCES_DIR="$STACKS_SRC" NHDW_PROFILE=et-v3 bash "$REPO/bundle/scripts/sources-up.sh" up climate 2>&1 | stamp
  # sources-up.sh reports problems as warnings and exits 0: check the result here
  local i=0
  while [ "$i" -lt 180 ] && [ "$(health climate-api)" != healthy ]; do sleep 5; i=$((i+5)); done
  [ "$(health climate-api)" = healthy ] || die "climate-api is '$(health climate-api)', not healthy"
  [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8095/healthz)" = 200 ] || die "climate-api /healthz did not answer 200"
  local m; m="$(climate_mount)"
  if under "$m" "$RUNNER_WS" || { [ -n "${GITHUB_WORKSPACE:-}" ] && under "$m" "$GITHUB_WORKSPACE"; }; then
    die "climate-api mounts $m from the runner work dir"
  fi
  [ -s "$m/weekly.csv" ] || die "climate-api serves no weekly.csv at $m"
  log "climate-api healthy, serving $(( $(wc -l < "$m/weekly.csv") - 1 )) rows from $m/weekly.csv"
}

step_generators() {
  log "== generators (NHDW_SCENARIO=$SCENARIO) =="
  WRITES_STARTED=1
  # The IDSR seeder couples weekly cases to rainfall and reads the climate CSV at
  # <repo>/bundle/seeds/sources/climate/weekly.csv. The generator is
  # deterministic (fixed seed), so the checkout copy must equal what climate-api
  # serves, or disease and climate would not line up.
  local local_csv="$REPO/bundle/seeds/sources/climate/weekly.csv" served
  served="$(climate_mount)/weekly.csv"
  [ -s "$served" ] || die "climate-api is not serving a CSV; run the climate step first"
  if [ ! -f "$local_csv" ]; then
    python3 "$SRC/Climate/generate_climate.py" 2>&1 | stamp
    [ "${PIPESTATUS[0]}" = 0 ] || die "generate_climate.py failed in the checkout"
  fi
  cmp -s "$local_csv" "$served" || die "the climate CSV the IDSR seeder reads differs from the one climate-api serves"
  log "climate CSV for the IDSR coupling matches the served CSV"

  export NHDW_SCENARIO="$SCENARIO" NHDW_PROFILE=et-v3

  # HCMIS dry runs first (no docker, no database). The vaccine history must not
  # run past the reference period; the analytics scenario check is kept for the
  # verify step.
  log "HCMISWDM: dry runs into $RUN_DIR/hcmis-dry (nothing loaded)"
  ( cd "$SRC/HCMISWDM" && python3 scripts/synthesize.py --dry-run "$RUN_DIR/hcmis-dry" \
      && python3 scripts/synthesize_analytics.py --dry-run "$RUN_DIR/hcmis-dry" ) 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "HCMISWDM dry runs failed"
  local late
  late=$(python3 - "$RUN_DIR/hcmis-dry/hcmiswdm_seed.sql" "$REF_END" <<'PY' || echo "check-failed"
import re, sys
# the record date of each vaccine row; a purchase order's expected delivery may
# lie after the end, its order date may not
pos = {"DailyRecord": 1, "Received": 1, "Issued": 1, "Expired": 1, "PurchaseOrder": 7}
late = set()
for ln in open(sys.argv[1]):
    m = re.match(r"INSERT INTO \[Vaccine\]\.\[(\w+)\].*VALUES \((.*)\);", ln.strip())
    if m and m.group(1) in pos:
        d = m.group(2).split(",")[pos[m.group(1)]].strip().strip("'")
        if d > sys.argv[2]:
            late.add(f"{m.group(1)} {d}")
print(" ".join(sorted(late)[:5]))
PY
)
  [ "$late" != "check-failed" ] || die "could not check the vaccine dry run"
  [ -z "$late" ] || die "synthesize.py would write vaccine rows after $REF_END: $late"
  log "HCMISWDM dry runs passed: no vaccine row after $REF_END"

  # DHIS2: push only the values the scenario changes (HMIS and IDSR) plus the
  # dataStore markers. A full re-seed would re-push every value, touch its
  # lastUpdated and make the next ingest copy the whole set into the lake.
  log "DHIS2: seed_ethiopia.py --scenario-delta (only the values the scenario changes)"
  ( cd "$SRC/DHIS2" && python3 scripts/seed_ethiopia.py --scenario-delta ) 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "DHIS2 seed_ethiopia.py --scenario-delta failed"

  # HCMIS: synthesize_analytics.py carries the scenario; synthesize.py rewrites
  # the vaccine tables, which now end with the reference period (checked by
  # the dry run above). synthesize_dispatch.py is not affected. Never via
  # sources-up.sh up hcmis: it runs without NHDW_SCENARIO.
  local sa; sa="$(docker exec hcmiswdm-sqlserver printenv SA_PASSWORD)"
  [ -n "$sa" ] || die "could not read the SQL Server SA password from the container"
  log "HCMISWDM: synthesize.py (vaccine tables, delete + reload in one transaction)"
  ( cd "$SRC/HCMISWDM" && export HCMISWDM_SA_PASSWORD="$sa" \
      && python3 scripts/synthesize.py ) 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "HCMISWDM synthesize.py failed"
  log "HCMISWDM: synthesize_analytics.py (analytics tables, delete + reload)"
  ( cd "$SRC/HCMISWDM" && export HCMISWDM_SA_PASSWORD="$sa" \
      && python3 scripts/synthesize_analytics.py ) 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "HCMISWDM synthesize_analytics.py failed"
  unset sa

  # The demo EMR fixture lives in the warehouse landing schema (no source system,
  # no ingest); its file is idempotent (truncate + insert, fixed seed).
  log "warehouse: demo EMR fixture $(basename "$EMR_FIXTURE") (truncate + insert, ends $REF_END)"
  kubectl -n "$NS" exec -i postgres-vault-0 -- psql -q -X -U vault_admin -d nhdw_vault -v ON_ERROR_STOP=1 \
    < "$EMR_FIXTURE" 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "loading the demo EMR fixture failed"

  log "markers after the generators:"
  mssql_q "SELECT 'SynthMeta', * FROM HCMISWDM.dbo.SynthMeta" 2>&1 | stamp
  mssql_q "SELECT 'DispatchSynthMeta', * FROM HCMISWDM.dbo.DispatchSynthMeta" 2>&1 | stamp
}

step_ingest() {
  log "== ingest =="
  WRITES_STARTED=1
  log "in-cluster reachability of the three sources (host.k3d.internal)"
  local i ok=0
  for i in 1 2 3; do
    if kubectl -n "$NS" run "demo-refresh-probe-$$-$i" --rm -i --restart=Never \
        --image=nhdw/dhis2-ingestor:1.0.0 --image-pull-policy=IfNotPresent --quiet \
        --command -- python3 -c '
import socket, sys
bad = 0
for name, port in (("dhis2", 8080), ("sqlserver", 1433), ("climate", 8095)):
    s = socket.socket(); s.settimeout(4)
    try:
        s.connect(("host.k3d.internal", port)); print("ok  ", name, port)
    except Exception as exc:
        print("FAIL", name, port, exc); bad = 1
    finally:
        s.close()
sys.exit(bad)' 2>&1 | stamp; then ok=1; break; fi
    log "  not all reachable (attempt $i/3), waiting 15s"; sleep 15
  done
  [ "$ok" = 1 ] || die "sources not reachable from inside the cluster"
  local job
  for job in "${INGEST_JOBS[@]}"; do run_job "$job" "$INGEST_WAIT"; done
}

step_dbt() {
  log "== dbt chain =="
  WRITES_STARTED=1
  local e
  for e in "${DBT_CHAIN[@]}"; do run_job "${e%% *}" "${e##* }"; done
}

step_verify() {
  log "== verify =="
  local after; after="$(verify_table)"
  printf '%s\n' "$after" | show_table
  printf '%s\n' "$BASELINE" > "$RUN_DIR/verify-before.tsv"
  printf '%s\n' "$after" > "$RUN_DIR/verify-after.tsv"
  local bad=0 k
  for k in "GA malaria weeks (control)" "GA Malaria RDT months (control)" "GA MAL-RDT months (control)"; do
    if [ "$(printf '%s\n' "$BASELINE" | row "$k")" != "$(printf '%s\n' "$after" | row "$k")" ]; then
      log "  control changed: $k"; bad=1
    fi
  done
  for k in "BG malaria weeks" "BG Malaria RDT months" "BG MAL-RDT months"; do
    [ "$(printf '%s\n' "$after" | col 3 "$k")" -gt 0 ] 2>/dev/null || { log "  no rows: $k"; bad=1; }
  done
  # supply-lane inputs end with the reference period once this run reloaded them
  if want generators; then
    local last
    last=$(printf '%s\n' "$after" | col 6 "EMR fixture encounters")
    [ -n "$last" ] && [[ ! "$last" > "$REF_END" ]] || { log "  EMR fixture runs to '$last', after $REF_END"; bad=1; }
  fi
  if want generators && want ingest && want dbt; then   # landing is rebuilt by the dbt chain
    local last days want_days
    last=$(printf '%s\n' "$after" | col 6 "HCMIS vaccine weekly records")
    [ -n "$last" ] && [[ ! "$last" > "$REF_END" ]] || { log "  HCMIS vaccine records run to '$last', after $REF_END"; bad=1; }
    local k="ASSA Malaria RDT days without stock, latest month"
    days=$(printf '%s\n' "$after" | col 7 "$k")
    # the generator's own figure for the same month (0 when its scenario left the month alone)
    want_days=$(python3 -c '
import json, sys
c = json.load(open(sys.argv[1]))
m = sys.argv[2]
print(c.get(f"ASSA|MAL-RDT|{m[:4]}-{m[4:6]}", {}).get("days_without_stock", 0.0))' \
      "$RUN_DIR/hcmis-dry/scenario_check.json" "$(printf '%s\n' "$after" | col 6 "$k")" 2>/dev/null)
    if [ -n "$days" ] && [ -n "$want_days" ] && awk -v a="$days" -v b="$want_days" 'BEGIN { exit !(a + 0 == b + 0) }'; then
      log "  ASSA RDT days without stock from landing requested and issued: $days, as the generator computed"
    else
      log "  ASSA RDT days without stock from landing is '$days', the generator computed '$want_days'"; bad=1
    fi
  fi
  if want ingest && want dbt; then   # climate-ingest is in every ingest run
    for k in "climate rows" "climate rows (sat)" "climate rows with rainfall"; do
      [ "$(printf '%s\n' "$after" | col 3 "$k")" -gt 0 ] 2>/dev/null || { log "  no rows: $k"; bad=1; }
    done
  fi
  [ "$bad" = 0 ] || die "verification failed (tables saved in $RUN_DIR)"
  log "verification passed (before/after in $RUN_DIR/verify-*.tsv)"
}

step_ml() {
  log "== ml (seed-ml.sh --retrain) =="
  WRITES_STARTED=1
  NHDW_ML_ONLY="${ML_ONLY:-}" bash "$REPO/bundle/scripts/seed-ml.sh" --retrain 2>&1 | stamp
  [ "${PIPESTATUS[0]}" = 0 ] || die "seed-ml.sh failed"
}

# ── main ─────────────────────────────────────────────────────────────────────
log "demo-data-refresh: scenario $SCENARIO, mode $([ "$APPLY" = 1 ] && echo APPLY || echo DRY-RUN), steps ${SELECTED[*]}"
BASELINE=""
preflight
print_plan

if [ "$APPLY" = 0 ]; then
  log "dry run: nothing was written. Re-run with --apply to execute the plan."
  [ "$FAILS" = 0 ] || log "pre-flight has $FAILS FAIL(s); --apply would stop before any write"
  [ "$FAILS" = 0 ]; exit
fi

[ "$FAILS" = 0 ] || die "pre-flight has $FAILS FAIL(s)"

umask 077
STAMP="$(date -u +%Y%m%dT%H%MZ)"
RUN_DIR="$BACKUP_ROOT/demo-refresh-$STAMP-$SCENARIO"
mkdir -p "$RUN_DIR/logs" "$RUN_DIR/jobs" || die "cannot create $RUN_DIR"
chmod 700 "$RUN_DIR"
exec > >(tee -a "$RUN_DIR/run.log") 2>&1
log "run folder $RUN_DIR (run.log, logs/, jobs/, MANIFEST.tsv, RESTORE.txt)"
JOBS_YAML="$(render_jobs)" || die "kustomize could not render the jobs"

for s in "${SELECTED[@]}"; do
  case "$s" in
    preflight) ;;
    backup)     step_backup ;;
    climate)    step_climate ;;
    generators) step_generators ;;
    ingest)     step_ingest ;;
    dbt)        step_dbt ;;
    verify)     step_verify ;;
    ml)         step_ml ;;
  esac
done
log "done: ${SELECTED[*]} (run folder $RUN_DIR)"
