"""DHIS2 completeDataSetRegistrations: which reports were received.

A data value says what was reported; a complete data set registration says
that a report (one dataSet, one period, one org unit) was received. With the
dataSet's org-unit assignment (the metadata pipeline's data_sets child table)
it gives received against expected reports, and it is the only record that
separates a report that came in with zero cases from one that never came in.

Full refresh on every run (write_disposition replace): the table is small (one
row per received report) and a registration can be withdrawn in DHIS2, which
an incremental pull would never see. Runs inside the data-value-sets pipeline
so the same ingest job (dhis2-ingest-dvs) carries it.

Window: every period from REGISTRATIONS_START to one year ahead, or the dev
period bracket when DHIS2_DEV_START_DATE / DHIS2_DEV_END_DATE are set.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Iterator

import dlt

from ..config import Config
from ._client import DHIS2Client

log = logging.getLogger(__name__)

REGISTRATIONS_START = "2000-01-01"


def _root_ou(client: DHIS2Client, cfg: Config) -> str:
    """The dev scope org unit, or the level-1 root (as the dataValueSets pull)."""
    if cfg.dhis2_dev_root_ou:
        return cfg.dhis2_dev_root_ou
    roots = list(client.paginated("organisationUnits", fields="id,name,level",
                                  extra_params={"filter": "level:eq:1"}))
    if not roots:
        raise RuntimeError("DHIS2 has no level-1 organisationUnit; cannot scope registrations.")
    return roots[0]["id"]


def registration_rows(payload: dict, data_set_id: str) -> Iterator[dict]:
    """Map one completeDataSetRegistrations response to lake rows."""
    for r in payload.get("completeDataSetRegistrations") or []:
        yield {
            "data_set": r.get("dataSet") or data_set_id,
            "period": r.get("period"),
            "org_unit": r.get("organisationUnit"),
            "attribute_option_combo": r.get("attributeOptionCombo"),
            "completion_date": r.get("date"),
            "stored_by": r.get("storedBy"),
            "completed": r.get("completed"),
            "last_updated": r.get("lastUpdated"),
            "last_updated_by": r.get("lastUpdatedBy"),
        }


@dlt.resource(
    name="complete_data_set_registrations",
    write_disposition="replace",
    primary_key=("data_set", "period", "org_unit", "attribute_option_combo"),
)
def complete_data_set_registrations(cfg: Config) -> Iterator[dict]:
    client = DHIS2Client(cfg)
    root = _root_ou(client, cfg)
    if cfg.dhis2_dev_start_date and cfg.dhis2_dev_end_date:
        start, end = cfg.dhis2_dev_start_date, cfg.dhis2_dev_end_date
    else:
        start = REGISTRATIONS_START
        end = (dt.date.today() + dt.timedelta(days=366)).isoformat()
    for ds in client.paginated("dataSets", fields="id,name"):
        payload = client.get("completeDataSetRegistrations.json", params={
            "dataSet": ds["id"], "orgUnit": root, "children": "true",
            "startDate": start, "endDate": end,
        })
        n = 0
        for row in registration_rows(payload, ds["id"]):
            n += 1
            yield row
        log.info("  registrations %s (%s): %d", ds["name"], ds["id"], n)
