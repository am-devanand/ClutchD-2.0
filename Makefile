SHELL := /bin/bash
PYTHON ?= python3.11
API_DIR := apps/api
VENV := $(API_DIR)/.venv
COMPOSE := docker compose --env-file .env -f infra/docker-compose.yml

.PHONY: help install install-api install-web install-mobile dev dev-api dev-web \
        migrate migration verify-migrations test test-api test-web test-domain \
        test-mobile typecheck typecheck-mobile doctor-mobile build docker-up \
        docker-down docker-logs secret-scan clean

help:
	@echo "ClutchD 2.0"
	@echo ""
	@echo "  make install       Install API (editable, dev extras) and web dependencies"
	@echo "  make install-mobile  Install npm workspaces (native apps included)"
	@echo "  make dev-api       Run the API with reload on :8000"
	@echo "  make dev-web       Run the web app on :3000"
	@echo "  make migrate       Apply Alembic migrations"
	@echo "  make verify-migrations  Replay migrations on PostgreSQL (needs TEST_POSTGRES_URL)"
	@echo "  make test          API + web + domain tests"
	@echo "  make test-mobile   Native Customer/Provider + mobile-core tests"
	@echo "  make lint          ruff check (API)"
	@echo "  make typecheck     tsc --noEmit (web/domain/contracts)"
	@echo "  make typecheck-mobile  tsc across mobile-core and both native apps"
	@echo "  make doctor-mobile   expo-doctor for both native apps"
	@echo "  make build         Production build of the web app"
	@echo "  make docker-up     Full stack behind Caddy (infra/docker-compose.yml)"
	@echo "  make secret-scan   Scan the tree for committed credentials"

install: install-api install-web

install-api:
	$(PYTHON) -m venv $(VENV)
	$(VENV)/bin/pip install --upgrade pip
	$(VENV)/bin/pip install -e "$(API_DIR)[dev]"

install-web:
	npm ci --no-audit --no-fund

# The native apps and packages/mobile-core are npm workspaces, so the existing
# workspace install covers them. This alias keeps the mobile workflow explicit.
install-mobile:
	npm install --no-audit --no-fund

dev: dev-api

dev-api:
	cd $(API_DIR) && .venv/bin/uvicorn app.main:app --reload --host 0.0.0.0 --port 8000

dev-web:
	npm --workspace @clutchd/web run dev

migrate:
	cd $(API_DIR) && .venv/bin/alembic upgrade head

migration:
	@test -n "$(name)" || (echo "usage: make migration name=add_something" && exit 1)
	cd $(API_DIR) && .venv/bin/alembic revision --autogenerate -m "$(name)"

verify-migrations:
	@test -n "$$TEST_POSTGRES_URL" || { \
		echo "error: TEST_POSTGRES_URL is not set."; \
		echo "Point it at a disposable PostgreSQL + PostGIS server, e.g."; \
		echo "  TEST_POSTGRES_URL=postgresql+asyncpg://user:pass@127.0.0.1:5432/postgres make verify-migrations"; \
		echo "The tests create and drop their own databases on that server."; \
		exit 1; \
	}
	cd $(API_DIR) && REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_migrations_postgres.py

test: test-api test-domain test-web

test-api:
	cd $(API_DIR) && .venv/bin/pytest -q

test-domain:
	npm --workspace @clutchd/domain run test

test-web:
	npm --workspace @clutchd/web run test

test-mobile:
	npm run test:mobile

lint:
	cd $(API_DIR) && .venv/bin/ruff check app tests

typecheck:
	npm run typecheck

typecheck-mobile:
	npm run typecheck:mobile

doctor-mobile:
	npm run doctor:mobile

build:
	NEXT_PUBLIC_API_URL=$${NEXT_PUBLIC_API_URL:-http://localhost:8000} npm run build

docker-up:
	$(COMPOSE) up --build -d

docker-down:
	$(COMPOSE) down

docker-logs:
	$(COMPOSE) logs -f --tail=100

secret-scan:
	bash scripts/scan-secrets.sh

clean:
	rm -rf apps/web/.next packages/*/dist
	find . -type d -name __pycache__ -prune -exec rm -rf {} +
	find . -type d -name .pytest_cache -prune -exec rm -rf {} +
