# Argo Makefile — thin wrappers over the repo's own scripts and the exact CI gates.
# Self-documenting: `make` (or `make help`) lists every target below.

.DEFAULT_GOAL := help

.PHONY: help check spec test test-server deploy verify rollback logs evidence design-shot db-sync verify-pages version

help: ## List available targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

# The unit suites run in a host test slot when `factory` is installed, so a lead's run waits its turn like the other heavy
# steps. project.yaml `steps.unit` lets the factory run `make test` on its Linux step host when the mini's line is longer;
# there the factory sets FACTORY_STEP_CORES and already holds the slot, so the bare commands run. CI runs them bare too.
SLOT_PROJECT = argo
slot = $(if $(FACTORY_STEP_CORES),,$(if $(shell command -v factory 2>/dev/null),factory slot run --name "$(SLOT_PROJECT) $(1)" --,))

check: ## Run exactly the local validation CI runs (tool pins, basalt-server doctor, drift, lint, format, typechecks, dashboard build, the fast test tier and the server tier)
	bun node_modules/basalt-config/src/pins.ts
	apps/api/node_modules/.bin/basalt-server doctor apps/api
	./node_modules/.bin/basalt-ui sync --check
	bun run lint
	bun run format:check
	bun --cwd apps/api typecheck
	bun --cwd apps/dashboard typecheck
	bun run typecheck:scripts
	bun run --cwd apps/dashboard build
	@$(MAKE) --no-print-directory test
	@$(MAKE) --no-print-directory test-server

spec: ## Rewrite apps/api/openapi.json from the app (the unit tests of `make check` compare it by bytes)
	bun run --cwd apps/api spec

test: ## Fast tier: dashboard and API tests that need no database (every API *.test.ts but *.server.test.ts)
	@$(call slot,unit) sh -c 'bun --cwd apps/dashboard test $${FACTORY_JUNIT_DIR:+--reporter=junit --reporter-outfile="$$FACTORY_JUNIT_DIR/dashboard.xml"} && bun run --cwd apps/api test:unit $${FACTORY_JUNIT_DIR:+--reporter=junit --reporter-outfile="$$FACTORY_JUNIT_DIR/api.xml"}'

test-server: ## Server tier: every *.server.test.ts, each file on its own database of a private PostgreSQL cluster that the run starts and deletes (basalt-server/test)
	@$(call slot,server) sh -c 'bun run --cwd apps/api test:server $${FACTORY_JUNIT_DIR:+--reporter=junit --reporter-outfile="$$FACTORY_JUNIT_DIR/server.xml"}'

deploy: ## Deploy origin/master to the mini: release, LaunchAgent, health wait, rollback on failure (DRY_RUN=1 = plan only)
	@zsh scripts/deploy.sh

version: ## Print the deployed commit sha (what the factory checks a shipped commit against)
	@cat "$(HOME)/.argo/data/deployed-sha"

verify: ## Prove the deployed process: launchd, sha = origin/master, SPA + assets, bearer guard, both DB schemas, clean stderr
	@zsh scripts/verify.sh

rollback: ## Put the previous release live again (exit non-zero if it cannot); a second rollback goes forward
	@zsh scripts/deploy.sh rollback

logs: ## Last 200 lines of the mini's argo.out.log / argo.err.log, then exit (no follow)
	@for f in "$$HOME/Library/Logs/argo.out.log" "$$HOME/Library/Logs/argo.err.log"; do \
		if [ -f "$$f" ]; then echo "==> $$f <=="; tail -n 200 "$$f"; else echo "==> $$f: not found"; fi; \
	done

evidence: ## Real-data baseline (bundle/screens/lighthouse): make evidence LABEL=<label>
	@test -n "$(LABEL)" || { echo "usage: make evidence LABEL=<label>"; exit 2; }
	@bun scripts/evidence/index.ts "$(LABEL)"

design-shot: ## Live-data screenshots + crops board: make design-shot [ROUTES="/models /usage-tracking"] [LABEL=<label>] [SKIP_BUILD=1]
	@DESIGN_SHOT_LABEL='$(LABEL)' DESIGN_SHOT_ROUTES='$(ROUTES)' DESIGN_SHOT_SKIP_BUILD='$(SKIP_BUILD)' bun scripts/design-shot/index.ts

db-sync: ## Copy the live argo schema from the mini (read-only) into the local shared database, row counts + md5 proven (replaces local shared.argo; refuses the live copy)
	@secrets-run run --env-file=apps/api/.env.local.tpl -- ./scripts/db-sync.sh

verify-pages: ## Load every dashboard route in Chrome against the running Argo (BASE=<origin>, default the mini loopback); exit 1 on page errors / 5xx
	@bun run verify:pages
