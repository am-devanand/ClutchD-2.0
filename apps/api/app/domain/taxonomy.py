"""Canonical taxonomy loader.

The JSON file in ``packages/domain/taxonomy.json`` is the single source of
truth shared with the web app. V1 kept two copies (Python and JS) and tested
for parity; V2 removes the duplication instead.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any


class TaxonomyError(RuntimeError):
    pass


class UnknownServiceError(TaxonomyError):
    """A service id that does not exist in the canonical taxonomy."""


class ServiceExpertiseMissingError(TaxonomyError):
    """A canonical service that maps to no expertise, so cannot be matched."""


@dataclass(frozen=True)
class IssueTag:
    id: str
    expertise: str | None
    urgency: str
    min_paise: int
    max_paise: int
    label_en: str
    label_ta: str


@dataclass(frozen=True)
class Service:
    id: str
    category_id: str
    expertise: str | None
    label_en: str
    label_ta: str


def _find_taxonomy_path() -> Path:
    override = os.environ.get("TAXONOMY_PATH")
    if override:
        path = Path(override)
        if path.is_file():
            return path
        raise TaxonomyError(f"TAXONOMY_PATH does not exist: {path}")

    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "packages" / "domain" / "taxonomy.json"
        if candidate.is_file():
            return candidate
    raise TaxonomyError("Could not locate packages/domain/taxonomy.json")


@lru_cache
def load_taxonomy() -> dict[str, Any]:
    path = _find_taxonomy_path()
    with path.open(encoding="utf-8") as handle:
        data = json.load(handle)
    _validate(data)
    return data


def _validate(data: dict[str, Any]) -> None:
    expertise_ids = {item["id"] for item in data.get("expertise", [])}
    issue_ids: set[str] = set()
    for tag in data.get("issue_tags", []):
        if tag["id"] in issue_ids:
            raise TaxonomyError(f"duplicate issue tag: {tag['id']}")
        issue_ids.add(tag["id"])
        target = tag.get("expertise")
        if target is not None and target not in expertise_ids:
            raise TaxonomyError(f"issue {tag['id']} references unknown expertise {target}")
        band = tag.get("estimate_paise", {})
        if not (isinstance(band.get("min"), int) and isinstance(band.get("max"), int)):
            raise TaxonomyError(f"issue {tag['id']} has an invalid estimate band")
        if band["min"] <= 0 or band["max"] < band["min"]:
            raise TaxonomyError(f"issue {tag['id']} estimate band is not ordered")

    service_ids: set[str] = set()
    for category in data.get("service_categories", []):
        for service in category.get("services", []):
            if service["id"] in service_ids:
                raise TaxonomyError(f"duplicate service: {service['id']}")
            service_ids.add(service["id"])
            target = service.get("expertise")
            if target is not None and target not in expertise_ids:
                raise TaxonomyError(
                    f"service {service['id']} references unknown expertise {target}"
                )


@lru_cache
def issue_tags() -> dict[str, IssueTag]:
    tags: dict[str, IssueTag] = {}
    for item in load_taxonomy()["issue_tags"]:
        tags[item["id"]] = IssueTag(
            id=item["id"],
            expertise=item.get("expertise"),
            urgency=item["urgency"],
            min_paise=item["estimate_paise"]["min"],
            max_paise=item["estimate_paise"]["max"],
            label_en=item["label"]["en"],
            label_ta=item["label"]["ta"],
        )
    return tags


@lru_cache
def services() -> dict[str, Service]:
    items: dict[str, Service] = {}
    for category in load_taxonomy()["service_categories"]:
        for service in category["services"]:
            items[service["id"]] = Service(
                id=service["id"],
                category_id=category["id"],
                expertise=service.get("expertise"),
                label_en=service["label"]["en"],
                label_ta=service["label"]["ta"],
            )
    return items


@lru_cache
def expertise_ids() -> frozenset[str]:
    return frozenset(item["id"] for item in load_taxonomy()["expertise"])


@lru_cache
def kyc_document_type_ids() -> frozenset[str]:
    return frozenset(item["id"] for item in load_taxonomy()["kyc_document_types"])


@lru_cache
def kyc_status_ids() -> frozenset[str]:
    return frozenset(item["id"] for item in load_taxonomy()["kyc_statuses"])


@lru_cache
def kyc_upload_status_ids() -> frozenset[str]:
    return frozenset(item["id"] for item in load_taxonomy()["kyc_upload_statuses"])


@lru_cache
def kyc_scan_status_ids() -> frozenset[str]:
    return frozenset(item["id"] for item in load_taxonomy()["kyc_scan_statuses"])


@lru_cache
def kyc_rejection_reason_ids() -> frozenset[str]:
    return frozenset(item["id"] for item in load_taxonomy()["kyc_rejection_reasons"])


def issue_tag_to_expertise(tag: str | None) -> str | None:
    """Idempotent: accepts both an issue tag and an expertise id.

    V1's dispatch called this twice by accident and lost the expertise; the
    explicit two-step fallback is preserved deliberately.
    """
    if not tag:
        return None
    issue = issue_tags().get(tag)
    if issue is not None:
        return issue.expertise
    if tag in expertise_ids():
        return tag
    return None


def assert_known_service(service_id: str) -> Service:
    service = services().get(service_id)
    if service is None:
        raise UnknownServiceError(f"Unknown service id: {service_id}")
    return service


def dispatch_expertise(
    issue_tag: str | None, service_id: str | None
) -> str | None:
    """Expertise used to filter dispatch and search candidates.

    One rule, one place:

    * A supplied service id must exist in the canonical taxonomy before
      anything else happens. An unknown service always raises, even when a
      valid issue tag would otherwise resolve: a request that names a service
      the product does not know is malformed, and the issue tag must not hide
      that. This keeps every caller (dispatch, search, estimate, booking
      validation) fail-closed through the same check.
    * An issue tag that resolves to an expertise keeps its existing meaning, so
      an issue-tag booking behaves exactly as before even if a service is also
      present (the tag wins, it never widens the pool). A known-but-unmapped
      service therefore does not block an issue tag that carries expertise.
    * Otherwise a service id resolves through the canonical taxonomy.

    A known service mapped to no expertise raises instead of returning
    ``None``: returning ``None`` would silently match every available provider.
    A tag-only booking with no service still returns ``None``, which preserves
    the existing "no expertise filter" behaviour.
    """
    service: Service | None = None
    if service_id:
        service = services().get(service_id)
        if service is None:
            raise UnknownServiceError(f"Unknown service id: {service_id}")

    resolved = issue_tag_to_expertise(issue_tag)
    if resolved is not None:
        return resolved
    if service is None:
        return None
    if service.expertise is None:
        raise ServiceExpertiseMissingError(
            f"Service {service_id} has no expertise mapping"
        )
    return service.expertise


def assert_known_issue(issue_id: str) -> IssueTag:
    issue = issue_tags().get(issue_id)
    if issue is None:
        raise TaxonomyError(f"Unknown issue id: {issue_id}")
    return issue


def estimate_band_paise(
    issue_id: str | None, service_id: str | None
) -> tuple[int, int]:
    """Return an integer-paise ``(min, max)`` band for a pre-booking estimate.

    An issue tag already carries a canonical band. A service only carries an
    expertise, so its band is the union of the bands of every issue tag that
    requires that expertise. When neither resolves to a band (for example a
    service whose expertise has no issue tags), fall back to the union of all
    issue bands so the customer always sees an honest range instead of a
    fabricated zero.
    """
    if issue_id:
        issue = issue_tags().get(issue_id)
        if issue is not None:
            return issue.min_paise, issue.max_paise

    expertise: str | None = None
    if service_id:
        service = services().get(service_id)
        if service is not None:
            expertise = service.expertise

    candidates = [
        tag
        for tag in issue_tags().values()
        if expertise is None or tag.expertise == expertise
    ]
    if not candidates:
        candidates = list(issue_tags().values())
    if not candidates:
        raise TaxonomyError("taxonomy has no issue tags to build an estimate band")
    return (
        min(tag.min_paise for tag in candidates),
        max(tag.max_paise for tag in candidates),
    )

