# Contributing — renderkitfram

- **TypeScript**: pnpm workspace (`core`, `infrastructure/instabox`, `apps/gateway`). Run `pnpm typecheck` and
  `pnpm test` before committing; edit `scripts/setup-instabox-worker.sh` and run `pnpm sync:bootstrap` when the
  bootstrap changes (CI fails if `apps/gateway/src/bootstrap-script.ts` is stale).
- **Engine catalogue**: `core/src/engine-catalogue.json` is generated from the Python engine — after changing scene
  kinds, instruments, drums, SFX, voices, moods or the manifest model run `node scripts/sync-engine-catalogue.mjs --write`
  and commit the result (CI runs `--check`; the gateway and the engine must never drift apart).
- **Vendored JS libraries** (`engines/renderkitfram_engine/vendor`): pinned versions, built with the pinned esbuild into
  `assets/vendor/` (`pnpm --filter @renderkitfram/vendor-libs build`). The build is deterministic — CI rebuilds and fails
  on any diff. Keep `assets/vendor/LICENSES.md` in sync when adding or upgrading a library.
- **Instabox APIs**: add documented endpoints to `infrastructure/instabox/endpoints.json` (id, method, path, body/query
  fields, admin/idempotency/confirm flags). They become callable through MCP (`instabox_api`) without gateway code.
  Never invent an endpoint: copy it from the published API/OpenAPI document.
- **Python**: `.venv` with `pip install -r engines/renderkitfram_engine/requirements.txt pytest`; format with
  `ruff` (line length 100, target py311); `pytest tests/python -q` must stay green (real Chromium renders included).
- **Secrets**: never commit tokens. `.env.local`, `.dev.vars`, `.local-*-key` are ignored; `node scripts/secret-scan.mjs`
  scans tree and history and runs in CI. Placeholder values in `.env.example` must use `<…>` form.
- **Renders**: never report success without a real execution; QC must pass and FFprobe frame counts must match.
  Keep the 60 FPS / 48 kHz integer-timeline invariants (`ALLOWED_FPS` only on explicit request).
- **Database**: additive D1 migrations only (`apps/gateway/migrations/NNNN_*.sql`), applied with
  `wrangler d1 migrations apply renderkitfram-db --remote`.
- Commits: conventional messages (`feat:`, `fix:`, `docs:`); PRs describe what was executed and what was not.
