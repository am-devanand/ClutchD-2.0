SHELL := /bin/bash
PYTHON ?= python3.11
API_DIR := apps/api
VENV := $(API_DIR)/.venv
COMPOSE := docker compose -f infra/docker-compose.yml

.PHONY: help install install-api install-web dev dev-api dev-web \
        migrate migration verify-migrations test test-api test-web test-domain lint \
        typecheck build docker-up docker-down docker-logs secret-scan clean

help:
	@echo "ClutchD 2.0"
	@echo ""
	@echo "  make install       Install API (editable, dev extras) and web dependencies"
	@echo "  make dev-api       Run the API with reload on :8000"
	@echo "  make dev-web       Run the web app on :3000"
	@echo "  make migrate       Apply Alembic migrations"
	@echo "  make verify-migrations  Replay migrations on PostgreSQL (needs TEST_POSTGRES_URL)"
	@echo "  make test          API + web + domain tests"
	@echo "  make lint          ruff check (API)"
	@echo "  make typecheck     tsc --noEmit (web/domain/contracts)"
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

lint:
	cd $(API_DIR) && .venv/bin/ruff check app tests

typecheck:
	npm run typecheck

build:
	npm run build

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
