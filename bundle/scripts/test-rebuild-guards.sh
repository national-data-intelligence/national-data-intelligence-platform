#!/usr/bin/env bash
# test-rebuild-guards.sh — every fix that supported tonight's rebuild must be
# PRESENT IN THE CODE, so a future full rebuild never re-hits the same wall.
#
# This exists because several of those fixes were, at some point, believed
# applied when the edit had silently no-op'd. A grep-based assertion per fix is
# cheap insurance that the repeatable path really is repeatable.
set -uo pipefail
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
P=0; F=0
ok(){ P=$((P+1)); echo "  ✓ $1"; }
no(){ F=$((F+1)); echo "  ✗ $1"; }
has(){ grep -q "$2" "$R/$1" && ok "$3" || no "$3 — missing in $1"; }
absent(){ grep -q "$2" "$R/$1" && no "$3 — still present in $1" || ok "$3"; }

echo "── boot integrity"
has 3_storage/postgres/init/99_init_complete.sql "initdb_sentinel" "initdb sentinel exists (catches half-init)"
has bundle/scripts/bootstrap.sh "initdb sentinel is missing" "bootstrap waits on the sentinel, not just Ready"
has bundle/scripts/bootstrap.sh "secrets.yaml is missing keys" "bootstrap gates on secrets parity"

echo "── images"
has bundle/scripts/cache-images.sh 'tar -tf "\$tar.tmp"' "cache saves are verified before rename"
has bundle/scripts/cache-images.sh "failed to load (corrupt?)" "a corrupt tar self-heals to a remote pull"

echo "── country switch is real"
has bundle/scripts/lib-country-guard.sh "profile_matches" "shared country guard exists"
has bundle/scripts/sources-up.sh "resetting source containers" "a country switch resets host source containers"
has bundle/scripts/sources-up.sh "profile_matches" "sources-up compares the stamp"
has 1_infrastructure/ansible/roles/seed/tasks/main.yml "NHDW_PROFILE" "the seed role passes the profile down"

echo "── the specific walls this rebuild hit"
has 1_infrastructure/ansible/roles/seed/tasks/main.yml "RESOLVES from inside the cluster" "host-alias check tests resolution, not k3d internals"
has 1_infrastructure/ansible/roles/deploy/tasks/main.yml "adopt-into-helm.sh" "deploy adopts pre-existing objects before helm upgrade"
has bundle/scripts/sources-up.sh "dhis.conf is a directory" "dhis.conf directory-mount is repaired"
has bundle/scripts/sources-up.sh "sudo rm -rf" "the dhis.conf repair can escalate for a root-owned dir"
has bundle/scripts/seed-realistic.sh "PF_TRIES" "source preflight retries a cold source"
has bundle/scripts/seed-realistic.sh "JOBTMP" "job manifests use a private per-run tmp dir"
has bundle/scripts/sources-up.sh "weekly.csv missing — generating" "climate regenerates its gitignored seed if absent"
has bundle/scripts/seed-realistic.sh "PF_SKIP" "preflight skips sources the profile does not provide"
has bundle/scripts/seed-realistic.sh "_keep+=" "the ingestor list drops sources the profile does not provide"
has bundle/scripts/sources-up.sh "hcmis/mbrana have no" "Ethiopian-only supply sources are skipped for a non-default profile"
has bundle/scripts/sources-up.sh "synthesizing Zambian supply history" "eLMIS synthesizes when the dump is absent (no lost-artifact hard stop)"
has bundle/scripts/sources-up.sh "ensure_elmis_reader" "eLMIS reader-provisioning is decoupled from the data restore and run every up"
has 0_external/sources/OpenLMIS/scripts/synthesize.sh "reference, history, mutation" "eLMIS synthesizer wrapper is committed"
has bundle/scripts/profile-swap-worker.sh "NHDW_USERS_YAML.*/seeds/security/.*seed" "profile swap repoints the keycloak cast at the resolved users file (no orphaned configmap)"
has bundle/scripts/seed-realistic.sh "was TTL-collected after finishing" "wait_job does not hang on a TTL-collected phantom job"
has bundle/scripts/bootstrap.sh "Force-clear finalizers on any" "teardown force-clears PVC finalizers so a redeploy is not blocked by a Terminating PVC"
absent 1_infrastructure/k8s/base/ingestor-jobs.yaml "ttlSecondsAfterFinished: 1800" "ingestor jobs are not TTL-collected mid-run (a slow sibling can take ~49min)"

echo "── dhis.conf ships (was gitignored → docker made a directory)"
git -C "$R" ls-files --error-unmatch 0_external/sources/DHIS2/config/dhis.conf >/dev/null 2>&1 \
  && ok "the DHIS2 demo config is tracked" || no "dhis.conf is not tracked — docker will make a directory"

echo "── a merge reaches the cluster"
has bundle/scripts/ci-redeploy.sh 'set image "deploy/\$deploy"' "redeploy moves a hand-pinned deployment onto the image it built"

echo "── the demo data refresh never races a deploy"
g_dep=$(awk '/^ *group:/{print $2; exit}' "$R/.github/workflows/deploy.yml")
g_demo=$(awk '/^ *group:/{print $2; exit}' "$R/.github/workflows/demo-data-refresh.yml")
[ -n "$g_dep" ] && [ "$g_dep" = "$g_demo" ] && ok "demo-data-refresh.yml shares deploy.yml's concurrency group ($g_dep)" \
  || no "demo-data-refresh.yml group '$g_demo' differs from deploy.yml '$g_dep'"
has bundle/scripts/demo-data-refresh.sh '^APPLY=0$' "demo-data-refresh.sh is a dry run unless --apply"
has bundle/scripts/demo-data-refresh.sh "without the backup step" "a data-writing refresh refuses to run without backups"

echo "── synthetic inputs end with the reference period (periods.json)"
absent 0_external/sources/HCMISWDM/scripts/synthesize.py 'date\.today()' "HCMIS vaccine history is not dated from the run date"
absent 0_external/sources/HCMISWDM/scripts/synthesize_analytics.py "row\['requested'\] + random" "HCMIS requested quantity carries the demand, not noise"
ref_end=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["days"][-1]["day_id"])' \
  "$R/bundle/seeds/entity-model/_build/periods.json" 2>/dev/null)
[ -n "$ref_end" ] && grep -q "DATE '$ref_end'" "$R/3_storage/postgres/init/30_demo_patient_phi.sql" \
  && ok "the demo EMR fixture ends with periods.json ($ref_end)" \
  || no "the demo EMR fixture does not end with periods.json (${ref_end:-unreadable})"
has bundle/scripts/demo-data-refresh.sh "no vaccine row after" "the refresh checks the vaccine dry run before loading it"

echo "── the demo data refresh: DHIS2 and IDSR lane"
RF="$R/bundle/scripts/demo-data-refresh.sh"
code_lines(){ grep -v '^[[:space:]]*#' "$RF"; }   # comments may name what is forbidden
for bad in 'seed-realistic\.sh' 'mfr-ingest' 'full-refresh' 'FULL_REFRESH' 'objstore' 'rm --recursive' 'nhdw-raw/'; do
  code_lines | grep -q -- "$bad" && no "the refresh calls or names '$bad' outside a comment" \
    || ok "the refresh never runs '$bad'"
done
line_of(){ code_lines | grep -n -- "$1" | head -1 | cut -d: -f1; }
c=$(line_of 'seed_ethiopia.py --correction-delta ) 2>&1'); d=$(line_of 'seed_ethiopia.py --scenario-delta ) 2>&1')
[ -n "$c" ] && [ -n "$d" ] && [ "$c" -lt "$d" ] && ok "the correction delta is pushed before the scenario delta" \
  || no "the correction delta is not pushed before the scenario delta"
grep -q '^INGEST_JOBS=(dhis2-ingest-metadata dhis2-ingest-dvs ' "$RF" \
  && ok "the refresh ingests DHIS2 metadata before the data values" \
  || no "INGEST_JOBS does not start with dhis2-ingest-metadata dhis2-ingest-dvs"
has bundle/scripts/demo-data-refresh.sh 'seed_ethiopia.py --org-unit-names )' "the refresh renames woredas with --org-unit-names (not --skip-values)"
absent bundle/scripts/demo-data-refresh.sh 'seed_ethiopia.py --skip-values' "the refresh never re-imports all DHIS2 metadata"
has bundle/scripts/demo-data-refresh.sh 'check_push correction ' "the refresh compares the correction push with its dry run"
has bundle/scripts/demo-data-refresh.sh 'check_push scenario ' "the refresh compares the scenario push with its dry run"
has bundle/scripts/demo-data-refresh.sh 'check_push orgunits ' "the refresh compares the org-unit rename with its dry run"
has bundle/scripts/demo-data-refresh.sh 'ahead of this checkout' "the refresh refuses when a live synth version is ahead of the checkout"
has bundle/scripts/demo-data-refresh.sh '^DEMO_LAST_DAY="2026-06-30"$' "the refresh refuses records after 30 June 2026"
has bundle/scripts/demo-data-refresh.sh 'step_ingestor_image' "the refresh rebuilds the DHIS2 ingestor image when its code changed"
order=$(sed -n 's/^ORDER=(\(.*\))$/\1/p' "$RF")
desc=$(grep -A1 '^      steps:' "$R/.github/workflows/demo-data-refresh.yml" | sed -n "s/.*description: '\(.*\)'.*/\1/p")
miss=""; for s in $order; do case "$desc" in *"$s"*) ;; *) miss="$miss $s" ;; esac; done
[ -n "$order" ] && [ -z "$miss" ] && ok "the workflow's steps input names every refresh step" \
  || no "the workflow's steps input does not name:$miss"
grep -A4 '^      dry_run:' "$R/.github/workflows/demo-data-refresh.yml" | grep -q 'default: true' \
  && ok "the workflow's dry_run input defaults to true" || no "the workflow's dry_run input does not default to true"

echo
echo "  $P passed, $F failed"
[ "$F" -eq 0 ]
