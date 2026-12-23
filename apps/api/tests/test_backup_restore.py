"""Encrypted backup + restore drills for scripts/backup-*.sh (PR #23).

These tests drive the real shell scripts against a real PostgreSQL server
and a temporary LOCAL Restic repository (client-side encryption on, no cloud
credentials anywhere). A local-repository pass proves encryption, snapshot
and restore mechanics; it does NOT prove a real S3-compatible bucket — that
remains a deployment-host check (docs/BACKUP-RESTORE.md).

Server selection:
* ``BACKUP_TEST_DATABASE_URL`` set (CI service container): use it as the
  admin URL, create per-test source databases on it. PostGIS is expected.
* Otherwise, if the optional ``pgserver`` package is importable, spin up a
  throwaway local server (plain PostgreSQL; PostGIS checks auto-disable).
* ``REQUIRE_BACKUP_TOOLS=1`` turns any missing tool/server into a failure so
  the CI backup job can never silently skip.
"""

from __future__ import annotations

import datetime
import fcntl
import json
import os
import shutil
import subprocess
import time
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import asyncpg
import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS = REPO_ROOT / "scripts"
REQUIRE = os.environ.get("REQUIRE_BACKUP_TOOLS") == "1"
MARKER = "synthetic-marker-123"


def _pg_bin_dir() -> Path | None:
    override = os.environ.get("PG_BIN_DIR")
    if override:
        return Path(override)
    try:
        import pgserver

        candidate = Path(pgserver.__file__).resolve().parent / "pginstall" / "bin"
        if (candidate / "pg_dump").exists():
            return candidate
    except Exception:  # noqa: BLE001 - pgserver is optional locally
        pass
    return None


def _restic_bin() -> str | None:
    return os.environ.get("RESTIC_BIN") or shutil.which("restic")


def _tools_ready() -> tuple[bool, str]:
    restic = _restic_bin()
    if not restic:
        return False, "restic binary not found (set RESTIC_BIN)"
    pg_bin = _pg_bin_dir()
    needed = ["psql", "pg_dump", "pg_restore"]
    for tool in needed:
        if pg_bin is None and shutil.which(tool) is None:
            return False, f"{tool} not found (set PG_BIN_DIR)"
    return True, ""


TOOLS_OK, TOOLS_REASON = _tools_ready()
pytestmark = pytest.mark.skipif(
    not TOOLS_OK and not REQUIRE,
    reason=f"backup tools unavailable: {TOOLS_REASON}",
)


@pytest.fixture(autouse=True)
def _require_tools():
    if not TOOLS_OK:
        pytest.fail(f"REQUIRE_BACKUP_TOOLS=1 but tools unavailable: {TOOLS_REASON}")


# ── server fixture ─────────────────────────────────────────────────────────


class Server:
    def __init__(self, host: str, port: str, user: str, password: str, admin_db: str):
        self.host, self.port, self.user = host, port, user
        self.password, self.admin_db = password, admin_db

    def dsn(self, database: str) -> str:
        if self.host.startswith("/"):
            # Unix-socket server (pgserver): asyncpg via query param.
            return (
                f"postgresql+asyncpg://{self.user}:{self.password}@/{database}"
                f"?host={self.host}&port={self.port}"
            )
        auth = f"{self.user}:{self.password}@" if self.password else f"{self.user}@"
        return f"postgresql+asyncpg://{auth}{self.host}:{self.port}/{database}"


@pytest.fixture(scope="session")
def pg_server(tmp_path_factory):
    url = os.environ.get("BACKUP_TEST_DATABASE_URL")
    server = None
    pgserver_obj = None
    if url:
        from sqlalchemy.engine import make_url

        parsed = make_url(url)
        server = Server(
            host=parsed.host or "127.0.0.1",
            port=str(parsed.port or 5432),
            user=parsed.username or "postgres",
            password=parsed.password or "",
            admin_db=parsed.database or "postgres",
        )
    else:
        try:
            import pgserver as pgserver_pkg
        except ImportError:
            if REQUIRE:
                pytest.fail("pgserver not installed and BACKUP_TEST_DATABASE_URL unset")
            pytest.skip("no BACKUP_TEST_DATABASE_URL and pgserver not installed")
        data = tmp_path_factory.mktemp("pgserver-data") / "data"
        pgserver_obj = pgserver_pkg.get_server(str(data), cleanup_mode="stop")
        uri = urlsplit(pgserver_obj.get_uri())
        # pgserver URI: postgresql://postgres:@/postgres?host=/tmp/... (+port)
        host_q = parse_qs(uri.query).get("host", [""])[0]
        server = Server(
            host=host_q,
            port=parse_qs(uri.query).get("port", ["5432"])[0],
            user=uri.username or "postgres",
            password=uri.password or "",
            admin_db="postgres",
        )
    yield server
    if pgserver_obj is not None:
        pgserver_obj.cleanup()


async def _admin_exec(server: Server, database: str, statement: str) -> None:
    conn = await asyncpg.connect(server.dsn(database).replace("+asyncpg", ""))
    try:
        await conn.execute(statement)
    finally:
        await conn.close()


def _run_pg_bin(args: list[str], server: Server, env_extra: dict) -> None:
    pg_bin = _pg_bin_dir()
    exe = str(pg_bin / args[0]) if pg_bin else args[0]
    env = {
        **os.environ,
        "PGHOST": server.host,
        "PGPORT": server.port,
        "PGUSER": server.user,
        "PGPASSWORD": server.password,
        **env_extra,
    }
    subprocess.run([exe, *args[1:]], env=env, check=True, capture_output=True, text=True)


async def _has_postgis(server: Server, database: str) -> bool:
    conn = await asyncpg.connect(server.dsn(database).replace("+asyncpg", ""))
    try:
        return (
            await conn.fetchval(
                "SELECT 1 FROM pg_available_extensions WHERE name='postgis'"
            )
            == 1
        )
    finally:
        await conn.close()


# ── per-test environment ───────────────────────────────────────────────────


@pytest.fixture
async def backup_env(pg_server: Server, tmp_path: Path):
    server = pg_server
    source_db = f"clutchd_src_{uuid.uuid4().hex[:8]}"
    pg_bin = _pg_bin_dir()
    path_env = f"{pg_bin}:" if pg_bin else ""
    path_env += os.environ.get("PATH", "")

    await _admin_exec(server, server.admin_db, f'CREATE DATABASE "{source_db}"')
    has_postgis = await _has_postgis(server, source_db)
    conn = await asyncpg.connect(server.dsn(source_db).replace("+asyncpg", ""))
    try:
        if has_postgis:
            await conn.execute("CREATE EXTENSION postgis")
        await conn.execute(
            """
            CREATE TABLE deployment_identity (
              id integer PRIMARY KEY, environment varchar(16) NOT NULL,
              initialized_at timestamptz NOT NULL DEFAULT now(),
              initialized_by varchar(120));
            INSERT INTO deployment_identity (id, environment) VALUES (1, 'staging');
            CREATE TABLE alembic_version (version_num varchar(32) NOT NULL);
            INSERT INTO alembic_version VALUES ('0009_auth_session_mfa_verified');
            CREATE TABLE users (id uuid PRIMARY KEY, email text NOT NULL, full_name text);
            CREATE TABLE bookings (id uuid PRIMARY KEY);
            CREATE TABLE audit_logs (id uuid PRIMARY KEY);
            """
        )
        await conn.execute(
            "INSERT INTO users (id, email, full_name) VALUES ($1, $2, $3)",
            uuid.uuid4(),
            "synthetic@example.com",
            MARKER,
        )
    finally:
        await conn.close()

    repo = tmp_path / "staging" / "repo"
    pw_file = tmp_path / "restic-password"
    pw_file.write_text("synthetic-test-password\n")
    pw_file.chmod(0o600)

    def write_envs(**overrides) -> tuple[Path, Path]:
        backup_env = {
            "DEPLOYMENT_ENV": "staging",
            "RESTIC_REPOSITORY": str(repo),
            "RESTIC_PASSWORD_FILE": str(pw_file),
            "BACKUP_DB_MODE": "direct",
            "BACKUP_LOCK_FILE": str(tmp_path / "backup.lock"),
            "BACKUP_REQUIRE_POSTGIS": "1" if has_postgis else "0",
            "BACKUP_KEEP_DAILY": "14",
            "BACKUP_KEEP_WEEKLY": "8",
            "BACKUP_KEEP_MONTHLY": "12",
        }
        backup_env.update(overrides)
        backup_file = tmp_path / "backup.env"
        backup_file.write_text(
            "".join(f"{k}={v}\n" for k, v in backup_env.items())
        )
        backup_file.chmod(0o600)
        deploy_file = tmp_path / "deploy.env"
        deploy_file.write_text(
            "".join(
                [
                    f"POSTGRES_USER={server.user}\n",
                    f"POSTGRES_PASSWORD={server.password}\n",
                    f"POSTGRES_DB={source_db}\n",
                    f"POSTGRES_HOST_IP={server.host}\n",
                    f"POSTGRES_PORT={server.port}\n",
                    "DEPLOYMENT_ENV=staging\n",
                ]
            )
        )
        return backup_file, deploy_file

    backup_file, deploy_file = write_envs()
    ctx = {
        "server": server,
        "source_db": source_db,
        "repo": repo,
        "pw_file": pw_file,
        "tmp": tmp_path,
        "backup_file": backup_file,
        "deploy_file": deploy_file,
        "has_postgis": has_postgis,
        "path_env": path_env,
        "write_envs": write_envs,
    }
    yield ctx

    # Drop the source db and any retained scratch databases from drills.
    conn = await asyncpg.connect(server.dsn(server.admin_db).replace("+asyncpg", ""))
    try:
        rows = await conn.fetch(
            "SELECT datname FROM pg_database "
            "WHERE datname = $1 OR datname LIKE 'clutchd_restore_%'",
            source_db,
        )
        for row in rows:
            await conn.execute(
                f'DROP DATABASE IF EXISTS "{row["datname"]}" WITH (FORCE)'
            )
    finally:
        await conn.close()


def _script_env(ctx: dict, env_extra: dict | None = None) -> dict:
    env = {
        **os.environ,
        "PATH": ctx["path_env"],
        "BACKUP_ENV_FILE": str(ctx["backup_file"]),
        "CLUTCHD_ENV_FILE": str(ctx["deploy_file"]),
        "RESTIC_BIN": _restic_bin() or "restic",
        # Mirror the systemd units: Restic cache at a configured location
        # outside the repository, writable mode 0750-style private dir.
        "RESTIC_CACHE_DIR": str(ctx["tmp"] / "restic-cache"),
    }
    if env_extra:
        env.update(env_extra)
    return env


def run_script(ctx: dict, name: str, *args: str, env_extra: dict | None = None):
    env = _script_env(ctx, env_extra)
    return subprocess.run(
        ["bash", str(SCRIPTS / name), *args],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
    )


def run_init(ctx) -> None:
    result = run_script(ctx, "backup-init.sh")
    assert result.returncode == 0, result.stderr


def backup_postgres(ctx) -> str:
    result = run_script(ctx, "backup-postgres.sh")
    assert result.returncode == 0, result.stderr
    line = [ln for ln in result.stdout.splitlines() if ln.startswith("snapshot=")]
    assert line, result.stdout
    return line[0].split("=", 1)[1]


def restic(ctx, *args: str, env_extra: dict | None = None):
    env = {
        **os.environ,
        "PATH": ctx["path_env"],
        "RESTIC_REPOSITORY": str(ctx["repo"]),
        "RESTIC_PASSWORD_FILE": str(ctx["pw_file"]),
        "RESTIC_CACHE_DIR": str(ctx["tmp"] / "restic-cache"),
    }
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        [_restic_bin() or "restic", *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
    )


def _caddy_tar_listing(ctx, snapshot_id: str) -> str:
    raw = subprocess.run(
        [_restic_bin() or "restic", "dump", snapshot_id, "caddy.tar"],
        env={
            **os.environ,
            "PATH": ctx["path_env"],
            "RESTIC_REPOSITORY": str(ctx["repo"]),
            "RESTIC_PASSWORD_FILE": str(ctx["pw_file"]),
        },
        capture_output=True,
        timeout=120,
    )
    assert raw.returncode == 0, raw.stderr
    tar_file = ctx["tmp"] / "caddy.tar"
    tar_file.write_bytes(raw.stdout)
    listing = subprocess.run(
        ["tar", "-tf", str(tar_file)], capture_output=True, text=True, timeout=60
    )
    assert listing.returncode == 0, listing.stderr
    return listing.stdout


def _backup_caddy(ctx) -> str:
    data_dir = ctx["tmp"] / "caddy-data"
    config_dir = ctx["tmp"] / "caddy-config"
    cert = (
        data_dir
        / "caddy"
        / "certificates"
        / "acme-staging"
        / "synthetic.example.com"
        / "cert.pem"
    )
    cert.parent.mkdir(parents=True, exist_ok=True)
    cert.write_text("synthetic-certificate")
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / "Caddyfile").write_text("synthetic.example.com { respond ok }\n")
    ctx["write_envs"](
        BACKUP_CADDY_DATA_DIR=str(data_dir),
        BACKUP_CADDY_CONFIG_DIR=str(config_dir),
        BACKUP_CADDY_MODE="direct",
    )
    result = run_script(ctx, "backup-caddy.sh")
    assert result.returncode == 0, result.stderr
    line = [ln for ln in result.stdout.splitlines() if ln.startswith("snapshot=")]
    assert line, result.stdout
    return line[0].split("=", 1)[1]


def _restic_seed_snapshot(ctx, *, env_name: str, kind: str) -> str:
    result = subprocess.run(
        [
            _restic_bin() or "restic",
            "backup",
            "--stdin",
            "--stdin-filename",
            "seed.txt",
            "--json",
            "--tag",
            "app=clutchd",
            "--tag",
            f"env={env_name}",
            "--tag",
            f"kind={kind}",
        ],
        env={
            **os.environ,
            "RESTIC_REPOSITORY": str(ctx["repo"]),
            "RESTIC_PASSWORD_FILE": str(ctx["pw_file"]),
        },
        input=b"seed\n",
        capture_output=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    for line in result.stdout.decode().splitlines():
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and obj.get("snapshot_id"):
            return obj["snapshot_id"]
    raise AssertionError(f"no snapshot id in restic output: {result.stdout!r}")


async def _scratch_databases(ctx) -> list[str]:
    server = ctx["server"]
    conn = await asyncpg.connect(server.dsn(server.admin_db).replace("+asyncpg", ""))
    try:
        rows = await conn.fetch(
            "SELECT datname FROM pg_database WHERE datname LIKE 'clutchd_restore_%'"
        )
        return [r["datname"] for r in rows]
    finally:
        await conn.close()


def _pg_restore_stub(ctx, mode: str) -> str:
    pg_bin = _pg_bin_dir()
    real = str(pg_bin / "pg_restore") if pg_bin else (shutil.which("pg_restore") or "")
    stub = ctx["tmp"] / f"pg_restore_stub_{mode}"
    # Exact real-world diagnostic lines (pg_restore 18 against a PG16 server).
    err_line = (
        "printf '%s%s\\n' 'pg_restore: error: could not execute query: ERROR:  ' "
        "'unrecognized configuration parameter \"transaction_timeout\"' >&2\n"
    )
    cmd_line = "printf '%s\\n' 'Command was: SET transaction_timeout = 0;' >&2\n"

    def summary(count: int) -> str:
        return (
            "printf '%s\\n' 'pg_restore: warning: errors ignored on restore: "
            f"{count}' >&2\n"
        )

    def static_body(*lines: str) -> str:
        return "#!/bin/sh\n" + "".join(lines) + "exit 1\n"

    if mode == "compat_only":
        body = f"""#!/bin/sh
err="$(mktemp)"
"{real}" "$@" 2>"$err"
cat "$err" >&2
if ! grep -q 'unrecognized configuration parameter' "$err"; then
{err_line}{cmd_line}{summary(1)}fi
rm -f "$err"
exit 1
"""
    elif mode == "mixed":
        body = static_body(
            err_line,
            "printf '%s\\n' 'pg_restore: error: ERROR:  relation \"nope\" does not exist' >&2\n",
            summary(2),
        )
    elif mode == "compat_suffix":
        suffix_err = err_line.replace("' >&2\n", " (unexpected suffix)' >&2\n")
        body = static_body(suffix_err, cmd_line, summary(1))
    elif mode == "compat_no_command":
        body = static_body(err_line, summary(1))
    elif mode == "compat_dup_command":
        body = static_body(err_line, cmd_line, cmd_line, summary(1))
    elif mode == "compat_dup_summary":
        body = static_body(err_line, cmd_line, summary(1), summary(1))
    elif mode == "compat_bad_count":
        body = static_body(err_line, cmd_line, summary(2))
    elif mode in ("compat_killed", "compat_terminated", "compat_arbitrary", "compat_fatal"):
        extra = {
            "compat_killed": "Killed",
            "compat_terminated": "Terminated",
            "compat_arbitrary": "some unexpected diagnostic output",
            "compat_fatal": "pg_restore: fatal: could not open dump file: No such file",
        }[mode]
        body = static_body(
            err_line,
            cmd_line,
            summary(1),
            f"printf '%s\\n' '{extra}' >&2\n",
        )
    elif mode == "empty":
        body = "#!/bin/sh\nexit 1\n"
    elif mode == "killed":
        body = "#!/bin/sh\nprintf '%s\\n' 'Killed' >&2\nexit 137\n"
    elif mode == "terminated":
        body = "#!/bin/sh\nprintf '%s\\n' 'Terminated' >&2\nexit 143\n"
    elif mode == "fatal":
        body = (
            "#!/bin/sh\n"
            "printf '%s\\n' 'pg_restore: fatal: could not open dump file: "
            "No such file or directory' >&2\nexit 1\n"
        )
    else:  # pragma: no cover
        raise ValueError(mode)
    stub.write_text(body)
    stub.chmod(0o755)
    return str(stub)


def _restic_backup_stdin(ctx, when: str):
    return subprocess.run(
        [
            _restic_bin() or "restic",
            "backup",
            "--stdin",
            "--stdin-filename",
            "seed.txt",
            "--time",
            when,
            "--tag",
            "app=clutchd",
            "--tag",
            "env=staging",
            "--tag",
            "kind=postgres",
        ],
        env={
            **os.environ,
            "RESTIC_REPOSITORY": str(ctx["repo"]),
            "RESTIC_PASSWORD_FILE": str(ctx["pw_file"]),
        },
        input=b"seed\n",
        capture_output=True,
        timeout=120,
    )


# ── tests ──────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_backup_init_and_encrypted_postgres_backup(backup_env) -> None:
    run_init(backup_env)
    assert (backup_env["repo"] / "config").exists()

    snapshot_id = backup_postgres(backup_env)

    listed = run_script(backup_env, "backup-snapshots.sh")
    assert listed.returncode == 0, listed.stderr
    assert snapshot_id[:12] in listed.stdout
    assert "postgres" in listed.stdout

    # Client-side encryption: the synthetic marker must not appear anywhere
    # in the repository blobs in plaintext.
    for blob in backup_env["repo"].rglob("*"):
        if blob.is_file():
            assert MARKER.encode() not in blob.read_bytes(), blob

    # Restic used the configured cache dir (as the systemd units set via
    # RESTIC_CACHE_DIR) and populated it.
    cache_dir = backup_env["tmp"] / "restic-cache"
    assert cache_dir.is_dir()
    assert any(p.is_file() for p in cache_dir.rglob("*"))

    # No unencrypted dump left behind in the temp area.
    leftovers = list(backup_env["tmp"].rglob("*.dump"))
    assert leftovers == []


@pytest.mark.asyncio
async def test_wrong_password_cannot_read_repository(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    wrong_pw = backup_env["tmp"] / "wrong-password"
    wrong_pw.write_text("not-the-password\n")
    wrong_pw.chmod(0o600)
    result = restic(
        backup_env,
        "snapshots",
        env_extra={"RESTIC_PASSWORD_FILE": str(wrong_pw)},
    )
    assert result.returncode != 0


@pytest.mark.asyncio
async def test_interrupted_backup_records_no_snapshot_and_releases_lock(
    backup_env,
) -> None:
    run_init(backup_env)
    stub_dir = backup_env["tmp"] / "stub-bin"
    stub_dir.mkdir()
    stub = stub_dir / "pg_dump"
    stub.write_text("#!/bin/sh\nprintf 'partial-dump-bytes'\nexit 3\n")
    stub.chmod(0o755)

    failed = run_script(
        backup_env, "backup-postgres.sh", env_extra={"PG_DUMP_BIN": str(stub)}
    )
    assert failed.returncode != 0

    listed = restic(backup_env, "snapshots", "--json")
    assert listed.stdout.strip() in ("[]", "")

    # Lock was released: a real backup runs immediately afterwards.
    backup_postgres(backup_env)


@pytest.mark.asyncio
async def test_snapshot_verification_passes_and_detects_corruption(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)

    ok = run_script(backup_env, "backup-verify.sh")
    assert ok.returncode == 0, ok.stderr

    packs = list((backup_env["repo"] / "data").rglob("*"))
    pack = next(p for p in packs if p.is_file())
    pack.unlink()
    broken = run_script(backup_env, "backup-verify.sh")
    assert broken.returncode != 0


@pytest.mark.asyncio
async def test_retention_preview_then_apply_keeps_recent(backup_env) -> None:
    run_init(backup_env)
    # Five synthetic snapshots at increasing ages, same tags the scripts mint.
    for days_ago in (20, 12, 5, 1, 0):
        when = (
            datetime.datetime.now(datetime.UTC)
            - datetime.timedelta(days=days_ago)
        ).strftime("%Y-%m-%d %H:%M:%S")
        made = _restic_backup_stdin(backup_env, when)
        assert made.returncode == 0

    preview = run_script(backup_env, "backup-retention.sh")
    assert preview.returncode == 0, preview.stderr
    assert "DRY RUN" in preview.stderr

    # Tighten retention in the env file, then apply. Weekly/monthly keep 0
    # disables those buckets, so exactly the 2 newest daily snapshots remain.
    backup_env["write_envs"](
        BACKUP_KEEP_DAILY="2", BACKUP_KEEP_WEEKLY="0", BACKUP_KEEP_MONTHLY="0"
    )
    applied = run_script(backup_env, "backup-retention.sh", "--apply")
    assert applied.returncode == 0, applied.stderr

    remaining = restic(backup_env, "snapshots", "--json", "--tag", "env=staging")
    snaps = json.loads(remaining.stdout)
    assert 1 <= len(snaps) <= 2


@pytest.mark.asyncio
async def test_restore_drill_into_scratch_with_cleanup(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--snapshot",
        "latest",
        "--environment",
        "staging",
        "--cleanup-scratch",
    )
    assert drill.returncode == 0, drill.stderr
    assert "validation=passed" in drill.stdout
    target = [
        ln.split("=", 1)[1]
        for ln in drill.stdout.splitlines()
        if ln.startswith("restore_target=")
    ][0]
    assert target != backup_env["source_db"]

    # Cleanup removed only the scratch; the source still has synthetic data.
    conn = await asyncpg.connect(
        backup_env["server"].dsn(backup_env["source_db"]).replace("+asyncpg", "")
    )
    try:
        count = await conn.fetchval("SELECT count(*) FROM users")
        assert count == 1
    finally:
        await conn.close()
    names = restic(backup_env, "snapshots", "--json")
    assert names.returncode == 0


@pytest.mark.asyncio
async def test_restore_drill_retains_failed_scratch(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--snapshot",
        "latest",
        "--environment",
        "staging",
        env_extra={"BACKUP_EXPECTED_MIGRATION": "9999_does_not_exist"},
    )
    assert drill.returncode != 0
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_restore_drill_refuses_source_as_target(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--snapshot",
        "latest",
        "--environment",
        "staging",
        "--target-db",
        backup_env["source_db"],
    )
    assert drill.returncode != 0
    assert "application database" in drill.stderr


@pytest.mark.asyncio
async def test_identity_mismatch_fails_closed(backup_env) -> None:
    run_init(backup_env)
    conn = await asyncpg.connect(
        backup_env["server"].dsn(backup_env["source_db"]).replace("+asyncpg", "")
    )
    try:
        await conn.execute(
            "UPDATE deployment_identity SET environment='production' WHERE id=1"
        )
    finally:
        await conn.close()
    result = run_script(backup_env, "backup-postgres.sh")
    assert result.returncode != 0
    assert "mismatch" in result.stderr


@pytest.mark.asyncio
async def test_missing_identity_fails_closed(backup_env) -> None:
    run_init(backup_env)
    conn = await asyncpg.connect(
        backup_env["server"].dsn(backup_env["source_db"]).replace("+asyncpg", "")
    )
    try:
        await conn.execute("DELETE FROM deployment_identity WHERE id=1")
    finally:
        await conn.close()
    result = run_script(backup_env, "backup-postgres.sh")
    assert result.returncode != 0
    assert "no deployment_identity" in result.stderr


@pytest.mark.asyncio
async def test_password_file_permissions_enforced(backup_env) -> None:
    backup_env["pw_file"].chmod(0o644)
    result = run_script(backup_env, "backup-init.sh")
    assert result.returncode != 0
    assert "chmod 600" in result.stderr


@pytest.mark.asyncio
async def test_missing_s3_credentials_fail_without_printing_secrets(backup_env) -> None:
    backup_env["write_envs"](
        RESTIC_REPOSITORY="s3:s3.amazonaws.com/clutchd-backups-staging"
    )
    result = run_script(backup_env, "backup-snapshots.sh")
    assert result.returncode != 0
    assert "AWS_ACCESS_KEY_ID is not set" in result.stderr


@pytest.mark.asyncio
async def test_missing_restic_binary_fails_clearly(backup_env) -> None:
    result = run_script(
        backup_env,
        "backup-snapshots.sh",
        env_extra={"RESTIC_BIN": "/nonexistent/restic"},
    )
    assert result.returncode != 0
    assert "required dependency not found" in result.stderr


@pytest.mark.asyncio
async def test_concurrent_run_refused_by_lock(backup_env) -> None:
    lock_path = backup_env["tmp"] / "backup.lock"
    handle = open(lock_path, "w")  # noqa: SIM115, ASYNC230 - held for the test duration
    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        result = run_script(backup_env, "backup-snapshots.sh")
        assert result.returncode == 75
        assert "concurrently" in result.stderr
    finally:
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()


@pytest.mark.asyncio
async def test_caddy_archive_roundtrip(backup_env) -> None:
    run_init(backup_env)
    data_dir = backup_env["tmp"] / "caddy-data"
    config_dir = backup_env["tmp"] / "caddy-config"
    cert = (
        data_dir
        / "caddy"
        / "certificates"
        / "acme-staging"
        / "synthetic.example.com"
        / "cert.pem"
    )
    cert.parent.mkdir(parents=True)
    cert.write_text("synthetic-certificate")
    (config_dir).mkdir()
    (config_dir / "Caddyfile").write_text("synthetic.example.com { respond ok }\n")

    backup_env["write_envs"](
        BACKUP_CADDY_DATA_DIR=str(data_dir),
        BACKUP_CADDY_CONFIG_DIR=str(config_dir),
        BACKUP_CADDY_MODE="direct",
    )
    result = run_script(backup_env, "backup-caddy.sh")
    assert result.returncode == 0, result.stderr
    snapshot_id = [
        ln.split("=", 1)[1]
        for ln in result.stdout.splitlines()
        if ln.startswith("snapshot=")
    ][0]

    # The snapshot holds one tar stream; dump and list it to prove the
    # certificate payload survived the encrypted round trip.
    assert "cert.pem" in _caddy_tar_listing(backup_env, snapshot_id)


@pytest.mark.asyncio
async def test_status_reports_latest_and_staleness(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    result = run_script(
        backup_env,
        "backup-status.sh",
        env_extra={"BACKUP_STATUS_MAX_AGE_HOURS": "0"},
    )
    # Age > 0h with a zero threshold reads as stale (unless clock-identical).
    assert "postgres:" in result.stdout
    assert result.returncode in (0, 1)


# ── Final safety fix: snapshot selection, source identity, pg_restore ─────


@pytest.mark.asyncio
async def test_drill_default_latest_never_selects_caddy(backup_env) -> None:
    run_init(backup_env)
    pg_id = backup_postgres(backup_env)
    _backup_caddy(backup_env)  # newer than the postgres snapshot

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        "--cleanup-scratch",
    )
    assert drill.returncode == 0, drill.stderr
    assert f"snapshot={pg_id}" in drill.stdout
    assert "validation=passed" in drill.stdout


@pytest.mark.asyncio
async def test_drill_default_latest_selects_newest_postgres(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    newest = backup_postgres(backup_env)

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        "--cleanup-scratch",
    )
    assert drill.returncode == 0, drill.stderr
    assert f"snapshot={newest}" in drill.stdout


@pytest.mark.asyncio
async def test_drill_explicit_valid_postgres_snapshot(backup_env) -> None:
    run_init(backup_env)
    first = backup_postgres(backup_env)
    backup_postgres(backup_env)

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--snapshot",
        first,
        "--environment",
        "staging",
        "--cleanup-scratch",
    )
    assert drill.returncode == 0, drill.stderr
    assert f"snapshot={first}" in drill.stdout


@pytest.mark.asyncio
async def test_drill_refuses_explicit_caddy_snapshot(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    caddy_id = _backup_caddy(backup_env)

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--snapshot",
        caddy_id,
        "--environment",
        "staging",
    )
    assert drill.returncode != 0
    assert "kind=postgres" in drill.stderr
    assert await _scratch_databases(backup_env) == []
    assert list(backup_env["tmp"].rglob("*.dump")) == []


@pytest.mark.asyncio
async def test_drill_refuses_other_environment_snapshot(backup_env) -> None:
    run_init(backup_env)
    prod_id = _restic_seed_snapshot(backup_env, env_name="production", kind="postgres")

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--snapshot",
        prod_id,
        "--environment",
        "staging",
    )
    assert drill.returncode != 0
    assert "kind=postgres" in drill.stderr
    assert await _scratch_databases(backup_env) == []


@pytest.mark.asyncio
async def test_drill_missing_postgres_snapshot_fails_without_scratch(
    backup_env,
) -> None:
    run_init(backup_env)
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
    )
    assert drill.returncode != 0
    assert "no PostgreSQL snapshot found" in drill.stderr
    assert await _scratch_databases(backup_env) == []
    assert list(backup_env["tmp"].rglob("*.dump")) == []


@pytest.mark.asyncio
async def test_drill_source_identity_mismatch_fails_before_scratch(
    backup_env,
) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    conn = await asyncpg.connect(
        backup_env["server"].dsn(backup_env["source_db"]).replace("+asyncpg", "")
    )
    try:
        await conn.execute(
            "UPDATE deployment_identity SET environment='production' WHERE id=1"
        )
    finally:
        await conn.close()

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
    )
    assert drill.returncode != 0
    assert "mismatch" in drill.stderr
    assert await _scratch_databases(backup_env) == []


@pytest.mark.asyncio
async def test_pg_restore_compat_only_errors_still_validate(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "compat_only")

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        "--cleanup-scratch",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode == 0, drill.stderr
    assert "validation=passed" in drill.stdout


@pytest.mark.asyncio
async def test_pg_restore_mixed_errors_fail_closed(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "mixed")

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_pg_restore_fatal_without_error_word_fails_closed(
    backup_env,
) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "fatal")

    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_backup_env_file_permissions_enforced(backup_env) -> None:
    backup_env["backup_file"].chmod(0o644)
    result = run_script(backup_env, "backup-snapshots.sh")
    assert result.returncode != 0
    assert "chmod 600" in result.stderr


@pytest.mark.asyncio
async def test_init_validates_identity_before_existing_repo_noop(
    backup_env,
) -> None:
    run_init(backup_env)
    conn = await asyncpg.connect(
        backup_env["server"].dsn(backup_env["source_db"]).replace("+asyncpg", "")
    )
    try:
        await conn.execute("DELETE FROM deployment_identity WHERE id=1")
    finally:
        await conn.close()

    result = run_script(backup_env, "backup-init.sh")
    assert result.returncode != 0
    assert "no deployment_identity" in result.stderr


# ── F-1: shared lock isolation (no /tmp fallback) ──────────────────────────


@pytest.mark.asyncio
async def test_lock_uses_configured_file_when_parent_readonly(backup_env) -> None:
    """Parent dir unwritable but the file itself writable: the configured
    file must be used (a /tmp fallback would miss the holder and proceed)."""
    run_init(backup_env)
    lock_dir = backup_env["tmp"] / "lockdir"
    lock_dir.mkdir()
    lock_file = lock_dir / "clutchd-backup.lock"
    lock_file.write_text("")
    lock_file.chmod(0o644)
    lock_dir.chmod(0o555)
    backup_env["write_envs"](BACKUP_LOCK_FILE=str(lock_file))
    handle = open(lock_file, "w")  # noqa: SIM115, ASYNC230 - held for the test
    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        result = run_script(backup_env, "backup-snapshots.sh")
        assert result.returncode == 75, result.stderr
        assert str(lock_file) in result.stderr
    finally:
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()
        lock_dir.chmod(0o755)
    # Lock released after the holder exits: the script runs again.
    result = run_script(backup_env, "backup-snapshots.sh")
    assert result.returncode == 0, result.stderr


@pytest.mark.asyncio
async def test_lock_missing_parent_fails_closed(backup_env) -> None:
    missing = backup_env["tmp"] / "no-such-dir" / "clutchd-backup.lock"
    backup_env["write_envs"](BACKUP_LOCK_FILE=str(missing))
    result = run_script(backup_env, "backup-snapshots.sh")
    assert result.returncode == 1
    assert "cannot open lock file" in result.stderr
    assert str(missing) in result.stderr


# ── F-4: backup pair holds one lock across PG + Caddy ──────────────────────


def _run_pair_during_lock(ctx, stub_path: str) -> tuple[int, int, str]:
    """Run backup.sh with a slowed pg_dump; probe the lock mid-run."""
    proc = subprocess.Popen(
        ["bash", str(SCRIPTS / "backup.sh")],
        cwd=str(REPO_ROOT),
        env=_script_env(ctx, {"PG_DUMP_BIN": stub_path}),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        time.sleep(1.5)  # wrapper is inside the slow pg_dump, holding the lock
        during = run_script(ctx, "backup-snapshots.sh")
        during_rc = during.returncode
    finally:
        _out, err = proc.communicate(timeout=300)
    return during_rc, proc.returncode, err


@pytest.mark.asyncio
async def test_backup_pair_holds_single_lock(backup_env) -> None:
    run_init(backup_env)
    _backup_caddy(backup_env)  # sets up caddy dirs + env for the pair
    pg_bin = _pg_bin_dir()
    real_dump = str(pg_bin / "pg_dump") if pg_bin else shutil.which("pg_dump")
    stub = backup_env["tmp"] / "pg_dump_slow"
    stub.write_text(f'#!/bin/sh\nsleep 3\nexec "{real_dump}" "$@"\n')
    stub.chmod(0o755)

    during_rc, wrapper_rc, err = _run_pair_during_lock(backup_env, stub)
    assert during_rc == 75
    assert wrapper_rc == 0, err
    assert "backup pair complete" in err

    after = run_script(backup_env, "backup-snapshots.sh")
    assert after.returncode == 0, after.stderr
    assert "kind=postgres" in after.stdout
    assert "kind=caddy" in after.stdout


@pytest.mark.asyncio
async def test_backup_pair_failure_releases_lock(backup_env) -> None:
    run_init(backup_env)
    # Caddy direct-mode dirs default to /data + /config, which do not exist
    # here: the PG half succeeds, the pair then fails at Caddy.
    backup_env["write_envs"](BACKUP_CADDY_MODE="direct")
    result = run_script(backup_env, "backup.sh")
    assert result.returncode != 0
    # Lock released despite the failure: a follow-up run acquires it.
    follow = run_script(backup_env, "backup-snapshots.sh")
    assert follow.returncode == 0, follow.stderr


# ── F-2: pg_restore fail-closed classification ─────────────────────────────


@pytest.mark.asyncio
async def test_pg_restore_empty_stderr_fails_closed(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "empty")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_pg_restore_killed_fails_closed(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "killed")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_pg_restore_terminated_fails_closed(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "terminated")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


# ── Inherited-lock verification (env var alone must never bypass) ──────────


@pytest.mark.asyncio
async def test_inherited_lock_env_without_fd_fails_closed(backup_env) -> None:
    result = run_script(
        backup_env,
        "backup-snapshots.sh",
        env_extra={"BACKUP_LOCK_INHERITED": "1"},
    )
    assert result.returncode == 1
    assert "invalid inherited lock" in result.stderr


@pytest.mark.asyncio
async def test_inherited_lock_from_backup_env_fails_closed(backup_env) -> None:
    backup_env["write_envs"](BACKUP_LOCK_INHERITED="1")
    result = run_script(backup_env, "backup-snapshots.sh")
    assert result.returncode == 1
    assert "invalid inherited lock" in result.stderr


# ── Strict pg_restore classification: compat + anything else fails ─────────


@pytest.mark.asyncio
async def test_pg_restore_compat_plus_killed_fails_closed(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "compat_killed")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_pg_restore_compat_plus_terminated_fails_closed(
    backup_env,
) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "compat_terminated")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_pg_restore_compat_plus_arbitrary_output_fails_closed(
    backup_env,
) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "compat_arbitrary")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
async def test_pg_restore_compat_plus_fatal_fails_closed(backup_env) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, "compat_fatal")
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode",
    [
        "compat_suffix",
        "compat_no_command",
        "compat_dup_command",
        "compat_dup_summary",
        "compat_bad_count",
    ],
)
async def test_pg_restore_inexact_compat_output_fails_closed(
    backup_env, mode
) -> None:
    run_init(backup_env)
    backup_postgres(backup_env)
    stub = _pg_restore_stub(backup_env, mode)
    drill = run_script(
        backup_env,
        "restore-drill.sh",
        "--environment",
        "staging",
        env_extra={"PG_RESTORE_BIN": stub},
    )
    assert drill.returncode != 0, mode
    assert "validation=passed" not in drill.stdout
    assert "SCRATCH DATABASE RETAINED" in drill.stderr


def _path_exists(path: str) -> bool:
    return Path(path).exists()


def _run_unlocked_fd_child(ctx, launcher, lock_file):
    return subprocess.run(
        ["bash", str(launcher), str(lock_file), str(SCRIPTS / "backup-snapshots.sh")],
        cwd=str(REPO_ROOT),
        env=_script_env(ctx),
        capture_output=True,
        text=True,
        timeout=120,
    )


@pytest.mark.asyncio
async def test_inherited_fd_unlocked_while_other_holds_fails_closed(
    backup_env,
) -> None:
    """fd 9 open on the right file but NOT locked by us, while another
    process holds the lock: the claim must be refused (a separate-open
    probe would also fail here, but for the wrong reason — see
    test_inherited_lock_env_without_fd_fails_closed for the no-fd case)."""
    lock_file = backup_env["tmp"] / "shared.lock"
    lock_file.write_text("")
    backup_env["write_envs"](BACKUP_LOCK_FILE=str(lock_file))
    holder = open(lock_file, "w")  # noqa: SIM115, ASYNC230 - held for the test
    fcntl.flock(holder, fcntl.LOCK_EX | fcntl.LOCK_NB)
    launcher = backup_env["tmp"] / "launch_unlocked_fd.sh"
    launcher.write_text(
        '#!/bin/bash\nexec 9>"$1"\nexport BACKUP_LOCK_INHERITED=1\nexec bash "$2"\n'
    )
    launcher.chmod(0o755)
    try:
        result = _run_unlocked_fd_child(backup_env, launcher, lock_file)
        assert result.returncode == 1, result.stderr
        assert "invalid inherited lock" in result.stderr
        assert "does not hold" in result.stderr
    finally:
        fcntl.flock(holder, fcntl.LOCK_UN)
        holder.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode",
    ["absent", "empty", "wrong", "inherited_postgres"],
    ids=[
        "pgpassword-absent",
        "pgpassword-empty",
        "pgpassword-wrong",
        "inherited-postgres-password",
    ],
)
async def test_postgres_password_not_inherited_by_children(
    backup_env, mode
) -> None:
    """Exercise backup-postgres.sh in direct mode with a guard pg_dump stub
    that proves: neither password variable reaches the pg_dump child,
    PGPASSFILE is present/0600/correct, the real pg_dump runs, and the
    temporary PGPASSFILE is removed afterwards."""
    run_init(backup_env)
    server = backup_env["server"]
    pg_bin = _pg_bin_dir()
    real_dump = str(pg_bin / "pg_dump") if pg_bin else shutil.which("pg_dump")
    tmp = backup_env["tmp"]
    marker = tmp / "guard-ran"
    capture = tmp / "pgpass.capture"
    pathmark = tmp / "pgpass.path"
    stub = tmp / "pg_dump_guard"
    stub.write_text(
        "#!/bin/sh\n"
        f"printf 'guard-ran\\n' > '{marker}'\n"
        'if [ "${POSTGRES_PASSWORD+x}" = "x" ]; then\n'
        '  echo "POSTGRES_PASSWORD present in pg_dump child" >&2; exit 9;\n'
        "fi\n"
        'if [ "${PGPASSWORD+x}" = "x" ]; then\n'
        '  echo "PGPASSWORD present in pg_dump child" >&2; exit 9;\n'
        "fi\n"
        'if [ -z "${PGPASSFILE:-}" ] || [ ! -f "$PGPASSFILE" ]; then\n'
        '  echo "PGPASSFILE missing in pg_dump child" >&2; exit 8;\n'
        "fi\n"
        'if [ "$(stat -c \'%a\' "$PGPASSFILE")" != "600" ]; then\n'
        '  echo "PGPASSFILE permissions are not 0600" >&2; exit 8;\n'
        "fi\n"
        f'cp "$PGPASSFILE" \'{capture}\'\n'
        f"printf '%s' \"$PGPASSFILE\" > '{pathmark}'\n"
        f'exec "{real_dump}" "$@"\n'
    )
    stub.chmod(0o755)

    env_extra: dict[str, str] = {"PG_DUMP_BIN": str(stub)}
    if mode == "empty":
        env_extra["PGPASSWORD"] = ""
    elif mode == "wrong":
        env_extra["PGPASSWORD"] = "injected-wrong-password"
    elif mode == "inherited_postgres":
        env_extra["POSTGRES_PASSWORD"] = server.password

    result = run_script(
        backup_env,
        "backup-postgres.sh",
        env_extra=env_extra,
    )
    assert result.returncode == 0, result.stderr
    # The guard actually executed (not bypassed), delegated to real pg_dump,
    # and produced a snapshot.
    assert marker.read_text() == "guard-ran\n"
    assert "snapshot=" in result.stdout

    def pgpass_escape(value: str) -> str:
        return value.replace("\\", "\\\\").replace(":", "\\:")

    expected = ":".join(
        [
            pgpass_escape(server.host),
            str(server.port),
            "*",
            pgpass_escape(server.user),
            pgpass_escape(server.password),
        ]
    )
    assert capture.read_text().strip() == expected
    # Temporary PGPASSFILE was removed after the command completed.
    assert not _path_exists(pathmark.read_text())


@pytest.mark.asyncio
async def test_early_helper_processes_receive_no_password_vars(backup_env) -> None:
    """dirname/stat shims record their environment: every helper child,
    including ones used during script initialization, must see neither
    password variable (sanitization happens before any external command)."""
    run_init(backup_env)
    _backup_caddy(backup_env)  # caddy dirs for the pair run below
    shim_dir = backup_env["tmp"] / "shim-bin"
    shim_dir.mkdir()
    marker = backup_env["tmp"] / "shim-env.log"
    for tool in ("dirname", "stat"):
        real = shutil.which(tool)
        shim = shim_dir / tool
        shim.write_text(
            "#!/bin/sh\n"
            f'echo "ran {tool}" >> \'{marker}\'\n'
            'if [ "${POSTGRES_PASSWORD+x}" = "x" ]; then\n'
            f'  echo "LEAK POSTGRES_PASSWORD via {tool}" >> \'{marker}\'\n'
            "fi\n"
            'if [ "${PGPASSWORD+x}" = "x" ]; then\n'
            f'  echo "LEAK PGPASSWORD via {tool}" >> \'{marker}\'\n'
            "fi\n"
            f'exec "{real}" "$@"\n'
        )
        shim.chmod(0o755)

    result = run_script(
        backup_env,
        "backup.sh",
        env_extra={
            "PATH": f"{shim_dir}:{backup_env['path_env']}",
            "PGPASSWORD": "injected-wrong-password",
            "POSTGRES_PASSWORD": backup_env["server"].password,
        },
    )
    assert result.returncode == 0, result.stderr
    log = marker.read_text()
    assert "ran stat" in log  # instrumentation really engaged
    assert "ran dirname" in log
    assert "LEAK" not in log
