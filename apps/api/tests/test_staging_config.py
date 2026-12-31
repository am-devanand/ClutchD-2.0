"""Staging deployment-safety configuration tests.

These tests guard the properties that are easy to lose in a future edit and
impossible to notice at runtime:

* the database and cache are bound to the host loopback, not every interface;
* the application ports are never published;
* the API trusts exactly one forwarded-header source (Caddy), never ``*``;
* the Compose project name is explicit, so staging cannot reuse volumes;
* production refuses to boot with insecure cookies or a missing/invalid
  checkout origin, while development keeps working.

They read the real ``infra/docker-compose.yml`` and ``.env.example`` rather than
a copy, so a change to either file must keep them passing.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

from app.core.config import Settings

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_PATH = REPO_ROOT / "infra" / "docker-compose.yml"
ENV_EXAMPLE_PATH = REPO_ROOT / ".env.example"

#: Long enough for the production validator, with no placeholder marker.
PRODUCTION_SECRET = "k" * 64


def _default(value: str) -> str:
    """Return ``default`` from a ``${VAR:-default}`` Compose expression."""
    match = re.fullmatch(r"\$\{[A-Z_]+:-([^}]*)\}", value)
    assert match, f"expected a ${{VAR:-default}} expression, got {value!r}"
    return match.group(1)


def _assert_no_wildcard_ports(compose: dict) -> None:
    """Fail if any published port binds IPv4/IPv6 wildcard or every interface."""
    import ipaddress

    wildcards = {"0.0.0.0", "::", "[::]"}

    def assert_loopback(host: str, service: str) -> None:
        assert host not in wildcards, f"{service} binds the wildcard address {host}"
        address = ipaddress.ip_address(host)
        assert not address.is_unspecified, f"{service} binds {host}, every interface"
        assert address.is_loopback, f"{service} binds {host}, not loopback"

    for name, service in compose["services"].items():
        for entry in service.get("ports") or []:
            if isinstance(entry, dict):
                assert_loopback(_default(entry["host_ip"]), name)
                continue

            # Short form: ``[host:]published:target``. A host part, if present,
            # must be loopback; no host part means every interface. IPv6 hosts
            # are bracketed (``[::1]:5432:5432``).
            bracketed = re.fullmatch(r"\[([^\]]+)\]:\d+:\d+", str(entry))
            if bracketed:
                assert_loopback(bracketed.group(1), name)
                continue
            parts = str(entry).split(":")
            if len(parts) >= 3:
                try:
                    literal = ipaddress.ip_address(parts[0])
                except ValueError:
                    # Not a literal host (e.g. `${HTTP_PORT:-8080}:80`); the
                    # bind address is not expressed here, so it falls through
                    # to the caddy-only rule below.
                    pass
                else:
                    assert_loopback(str(literal), name)
                    continue
            assert name == "caddy", (
                f"{name} uses short-form port {entry!r}, which binds every "
                "interface; use long-form with a loopback host_ip"
            )


@pytest.fixture(scope="module")
def compose() -> dict:
    return yaml.safe_load(COMPOSE_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def env_example() -> str:
    return ENV_EXAMPLE_PATH.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def env_values(env_example: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in env_example.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def production_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "app_env": "production",
        "database_url": "postgresql+asyncpg://clutchd:pw@db:5432/clutchd",
        "jwt_secret": PRODUCTION_SECRET,
        "payment_gateway": "razorpay",
        "razorpay_key_id": "rzp_test_placeholder",
        "razorpay_key_secret": "placeholder-key-secret",
        "razorpay_webhook_secret": "placeholder-webhook-secret",
        "public_checkout_origin": "https://staging.example.com",
        "kyc_storage_backend": "s3",
        "kyc_storage_bucket": "clutchd-kyc-prod",
        "kyc_storage_region": "ap-south-1",
        "kyc_scanner_backend": "clamav",
        "cookie_secure": True,
        "auth_debug_codes": False,
        "cors_origins": "https://staging.example.com",
        "allow_localhost_origins": False,
    }
    values.update(overrides)
    return Settings(**values)


def development_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "app_env": "development",
        "database_url": "postgresql+asyncpg://clutchd:pw@localhost:5432/clutchd",
        "jwt_secret": "d" * 32,
        "payment_gateway": "fake",
        "cookie_secure": False,
        "cookie_cross_site": False,
        "auth_debug_codes": False,
        # A developer's real .env may set these; the explicit None keeps the
        # "optional in development" assertions independent of the checkout.
        "public_checkout_origin": None,
    }
    values.update(overrides)
    return Settings(**values)


# ── Compose: public exposure ─────────────────────────────────────────────


def test_database_and_cache_bind_to_host_loopback(compose: dict) -> None:
    services = compose["services"]
    for service, target in (("db", 5432), ("redis", 6379)):
        ports = services[service]["ports"]
        assert len(ports) == 1, f"{service} should publish exactly one port"
        entry = ports[0]
        assert isinstance(entry, dict), (
            f"{service} must use long-form port binding so host_ip applies"
        )
        assert entry["target"] == target
        assert entry["published"].startswith("${"), "port must stay overridable"
        assert _default(entry["host_ip"]) == "127.0.0.1"


def test_no_service_publishes_on_every_interface(compose: dict) -> None:
    """Catch IPv4 and IPv6 wildcard bindings in both port syntaxes.

    ``0.0.0.0`` and ``[::]`` mean "every interface" — the exact thing Docker's
    NAT rules make a firewall unable to undo. A short-form ``"8080:80"`` has no
    host IP at all, so it is treated as a wildcard too; only Caddy, the one
    intentionally public service, may use it.
    """
    _assert_no_wildcard_ports(compose)


@pytest.mark.parametrize(
    "ports",
    [
        [{"target": 5432, "published": "5432", "host_ip": "0.0.0.0"}],
        [{"target": 5432, "published": "5432", "host_ip": "::"}],
        [{"target": 5432, "published": "5432", "host_ip": "[::]"}],
        ["0.0.0.0:5432:5432"],
        ["[::]:5432:5432"],
        ["5432:5432"],  # short form with no host: every interface
    ],
)
def test_wildcard_port_detection_rejects_ipv4_and_ipv6(ports: list) -> None:
    """Prove the guard itself fires, not just that today's file is clean."""
    with pytest.raises(AssertionError):
        _assert_no_wildcard_ports({"services": {"db": {"ports": ports}}})


def test_application_ports_are_not_published(compose: dict) -> None:
    services = compose["services"]
    assert "ports" not in services["api"]
    assert "ports" not in services["web"]
    # Only the data stores (loopback) and Caddy may be published.
    published = {name for name, svc in services.items() if svc.get("ports")}
    assert published == {"db", "redis", "caddy"}


# ── Compose: trusted proxy ───────────────────────────────────────────────


def test_api_trusts_only_the_caddy_address(compose: dict) -> None:
    services = compose["services"]
    forwarded = services["api"]["environment"]["FORWARDED_ALLOW_IPS"]
    caddy_ip = services["caddy"]["networks"]["default"]["ipv4_address"]

    assert _default(forwarded) == caddy_ip, (
        "FORWARDED_ALLOW_IPS must name Caddy's fixed address, not a wildcard"
    )
    assert _default(forwarded) != "*"
    assert "--proxy-headers" in services["api"]["command"]


def test_env_example_forwarded_allow_ips_matches_caddy(
    compose: dict, env_values: dict[str, str]
) -> None:
    """The template must name the same trusted proxy the Compose file uses.

    A mismatch would silently put the API back on Caddy's container IP (rate
    limits and audit rows collapse), or trust an address that never appears.
    """
    caddy_ip = compose["services"]["caddy"]["networks"]["default"]["ipv4_address"]
    assert env_values["FORWARDED_ALLOW_IPS"] == caddy_ip


def test_caddy_address_is_inside_the_pinned_subnet(compose: dict) -> None:
    import ipaddress

    subnet = compose["networks"]["default"]["ipam"]["config"][0]["subnet"]
    caddy_ip = compose["services"]["caddy"]["networks"]["default"]["ipv4_address"]
    assert ipaddress.ip_address(caddy_ip) in ipaddress.ip_network(subnet)


# ── Compose: project isolation and canonical API URL ─────────────────────


def test_project_name_is_explicit(compose: dict, env_example: str) -> None:
    assert "COMPOSE_PROJECT_NAME" in compose["name"]
    assert "COMPOSE_PROJECT_NAME=clutchd" in env_example
    assert "clutchd-staging" in env_example, "staging guidance must be documented"


def test_web_uses_one_canonical_api_url(compose: dict) -> None:
    web = compose["services"]["web"]
    build_arg = web["build"]["args"]["NEXT_PUBLIC_API_URL"]
    runtime = web["environment"]["NEXT_PUBLIC_API_URL"]
    assert "NEXT_PUBLIC_API_URL" in build_arg
    assert "NEXT_PUBLIC_API_URL" in runtime

    raw = COMPOSE_PATH.read_text(encoding="utf-8")
    assert "${PUBLIC_API_URL" not in raw, "PUBLIC_API_URL is not a real setting"
    assert re.search(r"^PUBLIC_API_URL=", raw, re.MULTILINE) is None


def test_web_dockerfile_has_no_default_api_origin() -> None:
    # A build without an explicit origin must fail at `next build`, not bake
    # localhost into a production image.
    dockerfile = (REPO_ROOT / "apps" / "web" / "Dockerfile").read_text(encoding="utf-8")
    assert "ARG NEXT_PUBLIC_API_URL\n" in dockerfile
    assert "ARG NEXT_PUBLIC_API_URL=" not in dockerfile


def test_expiry_scheduler_is_a_recurring_worker(compose: dict) -> None:
    service = compose["services"]["expire-offers"]
    assert any("expire_offers_worker" in part for part in service["command"]), (
        "Compose must run the recurring worker, not the one-shot sweep"
    )
    assert service["restart"] == "unless-stopped"
    assert service["stop_grace_period"] == "30s"
    env = service["environment"]
    assert env["OFFER_EXPIRY_INTERVAL_SECONDS"].endswith(":-60}")
    assert env["OFFER_EXPIRY_RETRY_SECONDS"].endswith(":-10}")


def test_env_example_documents_every_compose_variable(env_example: str) -> None:
    required = {
        "COMPOSE_PROJECT_NAME",
        "DOMAIN",
        "HTTP_PORT",
        "HTTPS_PORT",
        "POSTGRES_HOST_IP",
        "POSTGRES_PORT",
        "REDIS_HOST_IP",
        "REDIS_PORT",
        "FORWARDED_ALLOW_IPS",
        "NEXT_PUBLIC_API_URL",
        "PUBLIC_CHECKOUT_ORIGIN",
        "DEPLOYMENT_ENV",
        "OFFER_EXPIRY_INTERVAL_SECONDS",
        "OFFER_EXPIRY_RETRY_SECONDS",
    }
    keys = {
        line.split("=", 1)[0]
        for line in env_example.splitlines()
        if line and not line.lstrip().startswith("#") and "=" in line
    }
    assert required <= keys


def test_env_example_contains_only_placeholders(env_example: str) -> None:
    assert "rzp_live_" not in env_example
    assert "rzp_test_" not in env_example
    assert "sk_live_" not in env_example
    password_lines = [line for line in env_example.splitlines() if "PASSWORD=" in line]
    assert password_lines, "the template must still show where the password goes"
    assert all("replace" in line.lower() for line in password_lines)


def test_compose_has_no_duplicate_keys() -> None:
    """Compose refuses duplicate mapping keys; a YAML parser that keeps the
    last one hides the problem until `docker compose config` fails."""
    root = yaml.compose(COMPOSE_PATH.read_text(encoding="utf-8"))
    duplicates: list[str] = []

    def walk(node: yaml.Node) -> None:
        if isinstance(node, yaml.MappingNode):
            seen: set[str] = set()
            for key_node, value_node in node.value:
                key = str(key_node.value)
                if key in seen:
                    duplicates.append(key)
                seen.add(key)
                walk(value_node)
        elif isinstance(node, yaml.SequenceNode):
            for item in node.value:
                walk(item)

    assert isinstance(root, yaml.Node)
    walk(root)
    assert duplicates == []


def test_compose_is_documented_with_its_env_file() -> None:
    # `${...}` is interpolated from the project directory (infra/), so the
    # documented command must pass the root .env explicitly or every value
    # silently falls back to its default.
    assert "--env-file .env" in (REPO_ROOT / "Makefile").read_text(encoding="utf-8")
    assert "--env-file .env" in (REPO_ROOT / "README.md").read_text(encoding="utf-8")


# ── Cookies ──────────────────────────────────────────────────────────────


def test_production_refuses_insecure_cookies() -> None:
    with pytest.raises(ValidationError, match="COOKIE_SECURE"):
        production_settings(cookie_secure=False)


def test_cross_site_cookies_require_secure() -> None:
    with pytest.raises(ValidationError, match="COOKIE_CROSS_SITE"):
        development_settings(cookie_cross_site=True, cookie_secure=False)


def test_production_accepts_secure_cookies() -> None:
    settings = production_settings()
    assert settings.cookie_secure is True
    assert settings.is_production is True


def test_development_keeps_insecure_cookie_default() -> None:
    settings = development_settings()
    assert settings.cookie_secure is False
    assert settings.app_env == "development"


# ── Checkout origin ──────────────────────────────────────────────────────


def test_production_razorpay_requires_checkout_origin() -> None:
    with pytest.raises(ValidationError, match="PUBLIC_CHECKOUT_ORIGIN is required"):
        production_settings(public_checkout_origin=None)


def test_production_checkout_origin_must_be_https() -> None:
    with pytest.raises(ValidationError, match="HTTPS"):
        production_settings(public_checkout_origin="http://staging.example.com")


@pytest.mark.parametrize(
    "origin",
    [
        "https://staging.example.com/checkout",
        "https://user:pass@staging.example.com",
        "https://staging.example.com?next=1",
        "https://staging.example.com#fragment",
    ],
)
def test_checkout_origin_must_be_a_bare_origin(origin: str) -> None:
    with pytest.raises(ValidationError, match="PUBLIC_CHECKOUT_ORIGIN"):
        production_settings(public_checkout_origin=origin)


def test_production_accepts_a_same_origin_checkout() -> None:
    settings = production_settings(public_checkout_origin="https://staging.example.com/")
    assert settings.public_checkout_origin == "https://staging.example.com/"


def test_development_checkout_origin_is_optional() -> None:
    settings = development_settings()
    assert settings.public_checkout_origin is None
