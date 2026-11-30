from __future__ import annotations

import pytest

from app.domain.taxonomy import (
    TaxonomyError,
    assert_known_issue,
    assert_known_service,
    expertise_ids,
    issue_tag_to_expertise,
    issue_tags,
    load_taxonomy,
    services,
)


def test_supported_locales_are_english_and_tamil() -> None:
    data = load_taxonomy()
    assert data["supported_locales"] == ["en", "ta"]
    assert data["default_locale"] == "en"


def test_every_label_has_english_and_tamil_text() -> None:
    data = load_taxonomy()
    groups = (
        data["provider_kinds"],
        data["provider_statuses"],
        data["booking_statuses"],
        data["expertise"],
        data["issue_tags"],
        [
            service
            for category in data["service_categories"]
            for service in category["services"]
        ],
    )
    for group in groups:
        for item in group:
            assert item["label"]["en"].strip()
            assert item["label"]["ta"].strip()
            assert item["label"]["en"] != item["label"]["ta"]


def test_issue_estimates_are_ordered_positive_paise() -> None:
    for tag in issue_tags().values():
        assert tag.min_paise > 0
        assert tag.max_paise >= tag.min_paise


def test_issue_tag_mapping_is_idempotent() -> None:
    assert issue_tag_to_expertise("flat_tire") == "tires"
    assert issue_tag_to_expertise("tires") == "tires"
    assert issue_tag_to_expertise("other") is None
    assert issue_tag_to_expertise("unknown") is None
    assert issue_tag_to_expertise(None) is None
    assert issue_tag_to_expertise("") is None


def test_all_issue_expertise_targets_exist() -> None:
    for tag in issue_tags().values():
        if tag.expertise is not None:
            assert tag.expertise in expertise_ids()


def test_service_lookup() -> None:
    service = assert_known_service("oil_change")
    assert service.category_id == "maintenance"
    assert service.expertise == "oil"
    assert service.label_ta
    assert "oil_change" in services()


def test_unknown_ids_are_rejected() -> None:
    with pytest.raises(TaxonomyError):
        assert_known_service("not-a-service")
    with pytest.raises(TaxonomyError):
        assert_known_issue("not-an-issue")
