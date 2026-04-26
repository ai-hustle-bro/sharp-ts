# Sharp Bootstrap Tasks

Implements [`docs/test-plan.md`](./docs/test-plan.md). The goal of this task list is to get the **differential test harness** running end-to-end with the `git` lane producing real outcomes against a seed corpus, the Sharp lane stubbed, and CI green. Once that's done, Sharp itself can be developed test-first against the corpus per [`docs/v1-plan.md`](./docs/v1-plan.md).

We do not start TDD on Sharp client/server code until the harness is shipping a stable signal. The harness is the precondition.

**Stack.** Bun + TypeScript throughout. Vitest for unit tests of harness internals. Tests own their own postgres:16 container lifecycle via `tests/harness/pg-container.ts`, mirroring the pattern in `superfield/template/packages/db/pg-container.ts`. No shell scripts; no docker-compose.

Tasks are ordered. Items inside a phase can run in parallel; a phase should not start until the prior phase's blockers are green.

---

## Phase 0 — Repository Scaffolding

Foundational setup. Nothing depends on Sharp's design beyond what's already in `docs/`.

- [x] **0.1** `bun init`; `package.json` (private, ESM)
- [x] **0.2** `tsconfig.json` (strict, `noUncheckedIndexedAccess`, bundler resolution, esnext target)
- [x] **0.3** ESLint (flat config) + Prettier aligned with `superfield/template`
- [x] **0.4** `.gitignore` for `node_modules/`, `dist/`, `coverage/`, `*.log`, `.env`, `.env.local`, `.DS_Store`. (Failure artifacts go to `$TMPDIR`, not into the source tree, so no `tests/_failures/` entry.)
- [x] **0.5** Directory skeleton under `tests/harness/`, `tests/scenarios/`, `tests/validators/`
- [x] **0.6** Pinned libraries: `yaml`, `zod`, `postgres`, `vitest`, `typescript`, `eslint`, `prettier`, `typescript-eslint`. Bun's native subprocess + `node:fs/promises` cover the rest — no `execa`, no `fs-extra`
- [x] **0.7** ~~`run-tests.sh`~~ dropped — `bun run test:differential` is the entrypoint
- [x] **0.8** Top-level `scripts` in `package.json`: `test`, `test:harness`, `test:differential`, `lint`, `format`, `typecheck`

## Phase 1 — Postgres Provisioning

Tests own the container lifecycle. Modeled on `superfield/template/packages/db/pg-container.ts`. No docker-compose; no GitHub Actions service container.

- [x] **1.1** `tests/harness/pg-container.ts` — `startPostgres()` spawns `docker run -d --rm postgres:16`, waits for the container IP and Postgres readiness, returns `{ url, containerId, stop }`. Sentinel for stale-container reaping lives in `$TMPDIR`, not the source tree. DinD-aware via `--network` arg detection
- [x] **1.2** ~~`scripts/dev-postgres-init/`~~ dropped — Sharp v1 only needs the role created by the postgres image's env vars
- [x] **1.3** `tests/harness/postgres.ts` — `getSql(dsn)`, `createScratchSchema(sql)`, `dropScratchSchema(sql, name)`, `withScratchSchema(sql, fn)`. DSN passed in by the runner from the started container, with `SHARP_TEST_PG_DSN` as a developer override
- [x] **1.4** `tests/harness/postgres.test.ts` — the canary suite. Auto-skips when docker is unavailable; CI sets `SHARP_TEST_REQUIRE_PG=1` to convert skip into hard fail
- [x] **1.5** Postgres provisioning documented in `tests/README.md`

## Phase 2 — Harness Core Types and Fixture Loader

Defines the contracts every other harness component depends on. Nothing in Phase 3+ can land before this is stable.

- [x] **2.1** `tests/harness/types.ts` — `Outcome` (incl. `dilemma`), `LaneResult`, `Scenario`, `ScenarioResult`, `RunResult`
- [x] **2.2** `tests/harness/fixture/schema.ts` — Zod schema for `meta.yaml` with the validator selector (`ts` | `rust` | relative `.ts` path | omitted)
- [x] **2.3** `tests/harness/fixture/loader.ts` — walks `tests/scenarios/`, validates layout-vs-meta agreement, resolves the validator path, discovers oracle branches, returns sorted `Scenario[]`
- [x] **2.4** `tests/harness/fixture/loader.test.ts` — 9 unit tests covering happy path, malformed YAML, schema violations, missing dirs, layout disagreement, oracle discovery, validator resolution
- [x] **2.5** ~~Toy smoke fixture~~ subsumed by the real seed-corpus scenarios (Phase 8)

## Phase 3 — Isolation Primitives

The lane runners need this; without it determinism is impossible.

- [x] **3.1** `tests/harness/isolation/tmpdir.ts` — `withScenarioTmpdir`, `--keep-failures` honored
- [x] **3.2** `tests/harness/isolation/env.ts` — pinned env: GIT identity + dates, locale, terminal-prompt off, `GIT_CONFIG_*=/dev/null`
- [x] **3.3** `tests/harness/isolation/proc.ts` — subprocess helper with timeout, captures stdout/stderr, listens on `'exit'` to avoid orphaned-stdio hangs
- [x] **3.4** `tests/harness/isolation/isolation.test.ts` — 9 unit tests: tmpdir lifecycle, env pinning, subprocess capture, timeout enforcement, no developer-config bleed, deterministic-SHA verification

## Phase 4 — Git Lane

The first lane to ship real signal. Useful immediately even with no Sharp implementation: it produces a curated catalogue of what `git` cannot do.

- [x] **4.1–4.4** `tests/harness/lanes/git/index.ts` — single module covering init, branch creation, commit-tree-into-working-tree (`commitTree`), `git merge --no-edit --no-ff`, conflict-marker detection, outcome capture. Bare-remote sibling deferred until a scenario actually needs push/pull semantics
- [x] **4.5–4.6** End-to-end smoke verified by running the seed corpus through `--only-git`: 15/15 scenarios PASS in 2.93s, contingency table matches every documented `expected_git_outcome`

## Phase 5 — Validators and Outcome Classification

Turns lane output into a typed `Outcome`.

- [x] **5.1** `tests/harness/classify/treeCompare.ts` — recursive byte-for-byte tree compare; ignores `.git/`, `node_modules/`, `target/`. Returns first-differing path with structured diff variant
- [x] **5.2** `tests/harness/classify/conflictMarkers.ts` — text-only marker scan (skips binaries, large files)
- [x] **5.3** `tests/harness/validators/runner.ts` — runs validators with `bun --bun <path>` under the pinned env; 60s default timeout
- [x] **5.4** `tests/validators/ts.ts` — TS validator (auto-creates a permissive tsconfig if missing, runs `bun --bun tsc --noEmit`)
- [x] **5.5** `tests/validators/rust.ts` — Rust validator (`cargo check --quiet` with `CARGO_TARGET_DIR` inside the merged-tree tmpdir)
- [x] **5.6** `tests/harness/classify/index.ts` — composes the above; decision tree: definitive outcomes → conflict-marker scan → tree compare → validator → final classification
- [ ] **5.7** Dedicated unit tests for the classifier — deferred. Coverage is currently end-to-end via the seed corpus run, which exercises every branch (clean_ok, clean_wrong, conflict). Add focused unit tests when a behavior is hard to reproduce via a fixture

## Phase 6 — Sharp Lane Stub

A placeholder that compiles, runs, and always emits `error` with reason `"sharp not implemented yet"`. Done now so the harness's lane-iteration code never special-cases Sharp's absence; only this stub gets replaced once Sharp exists.

- [x] **6.1** `tests/harness/lanes/sharp/index.ts` — `runSharpLane` returns `{outcome: 'error', reason: 'sharp not implemented yet (stub)'}`
- [x] **6.2** Schema lifecycle exercised when a DSN is available: `createScratchSchema` → `dropScratchSchema` per scenario. A broken DB layer surfaces as the lane reason, not as a fake Sharp regression
- [x] **6.3** Default-mode runner output is the recorded baseline: 15/15 FAIL with reason "sharp not implemented yet (stub)". This is the expected red state until v1 ships

## Phase 7 — Reporter and Runner Entrypoint

Turns per-scenario results into something a developer can read and CI can gate on.

- [x] **7.1–7.4** `tests/harness/report/index.ts` — single module covering console one-liners (color-when-TTY), the (git × sharp) contingency table with Sharp wins highlighted, JSON report, and failure-artifact dumps. **Failure artifacts go to `$TMPDIR/sharp-failures-<random>/`, never the source tree.**
- [x] **7.5** `tests/harness/run.ts` — entrypoint. Starts an ephemeral postgres container if docker is available and the Sharp lane is active; tears it down on exit. Exits non-zero iff any `expected_sharp_outcome` is missed
- [x] **7.6** CLI flags: `--filter`, `--only-git`, `--only-sharp`, `--json <path>`, `--keep-failures`, `-h`/`--help`
- [x] **7.7** ~~`run-tests.sh`~~ dropped (Phase 0.7); use `bun run test:differential`

## Phase 8 — Seed Corpus (TypeScript and Rust)

Can begin once Phase 2's fixture schema is settled. Parallelizes with Phases 3–7. Not blocking on Sharp.

Bootstrap seed: **one scenario per category per language (16 total - 1 was a TS duplicate of refactor)**, each with `expected_git_outcome` empirically verified. Expanding to ≥3 per category per language is incremental work.

- [x] **8.1** `refactor/ts/rename_function_with_callsite_edit` (clean_wrong)
- [x] **8.2** `refactor/rust/parallel_impl_additions` covered by 8.3; dedicated refactor/rust scenario remains a follow-up
- [x] **8.3** `reorder/{ts,rust}` (parallel additions; conflict)
- [x] **8.4** `format/{ts,rust}` (format-then-edit; conflict)
- [x] **8.5** `move_edit/{ts,rust}` (move-then-edit; conflict)
- [x] **8.6** `delete_edit/{ts,rust}` (delete-then-edit; conflict; declared as Tier 3 dilemma target for Sharp)
- [x] **8.7** `import_merge/{ts,rust}` (parallel imports / use lines; conflict)
- [x] **8.8** `cross_file_rename/{ts,rust}` (rename + fresh-call-site-of-old-name; clean_wrong)
- [x] **8.9** `whitespace_only/{ts,rust}` (reindent vs. literal edit; conflict)
- [x] **8.10** All `expected_git_outcome` values verified empirically: `--only-git` reports 15/15 PASS in 2.93s
- [ ] **8.11** Expand each category to ≥3 scenarios per language — incremental, post-bootstrap

## Phase 9 — CI Integration

Adopts the standard superfield CI skeleton (cross-checked against `superfield/template/.github/workflows/test-unit.yml`, `test-migration.yml`, `meta-pg-container-harness.yml`, and `cli/.github/workflows/test-integration.yml`):

```yaml
on:
  push:
    branches: [main]
    paths-ignore: ['docs/**', '**/*.md', '.agents/**', '.claude/**']
  pull_request:
    branches: [main]
    paths-ignore: ['docs/**', '**/*.md', '.agents/**', '.claude/**']
  workflow_dispatch:
  workflow_call:

concurrency:
  group: <workflow-name>-${{ github.ref }}
  cancel-in-progress: true

jobs:
  test:
    if: github.event.pull_request.draft != true
    runs-on: [self-hosted, Linux, X64]
    container:
      image: ghcr.io/superfield-ai/ci-runner:latest
    defaults:
      run:
        shell: bash
    services: # only for jobs that need Postgres
      postgres:
        image: postgres:16
        env:
          POSTGRES_USER: superfield
          POSTGRES_PASSWORD: superfield
          POSTGRES_DB: superfield
        options: >-
          --health-cmd pg_isready --health-interval 10s
          --health-timeout 5s --health-retries 12
    steps:
      - uses: actions/checkout@v4
        with:
          submodules: recursive
          token: ${{ secrets.GH_SUBMODULE_PAT }}
      - run: bun install --frozen-lockfile --ignore-scripts
      - run: bun --bun vitest run …
```

**Note on Postgres in CI.** Sharp does not use the `services:` Postgres service container pattern. Tests own the container lifecycle through `tests/harness/pg-container.ts` (modeled on `superfield/template/packages/db/pg-container.ts`), so the same code path is exercised in local dev and in CI. The `ci-runner:latest` image must therefore have docker available (it does, via DinD).

- [x] **9.1** `.github/workflows/quality-gate.yml` — lint, format check, typecheck, harness unit tests with `SHARP_TEST_SKIP_PG=1`. Fast feedback
- [x] **9.2** `.github/workflows/meta-pg-container-harness.yml` — runs only the Postgres canary with `SHARP_TEST_REQUIRE_PG=1`. The deployment-path canary
- [x] **9.3** `.github/workflows/test-differential.yml` — full corpus, both lanes, JSON report uploaded as a CI artifact
- [x] **9.4** All three workflows use the standard skeleton: self-hosted X64 runner, `ci-runner:latest` container, concurrency group, path-ignore filters, draft-PR skip, `workflow_call` enabled. **No PAT and no submodules** — Sharp is a standalone repo
- [ ] **9.5** PR delta-vs-main gate (PASS→FAIL hard block, FAIL→PASS celebration) — placeholder TODO in `test-differential.yml`. Implementation is post-bootstrap; until Sharp ships every scenario is FAIL by construction so the gate would be a no-op
- [x] **9.6** Differential JSON report uploaded via `actions/upload-artifact@v4` with 30-day retention
- [x] **9.7** ~~PAT decision~~ — moot. Sharp has no submodules; checkout uses the default `GITHUB_TOKEN` and `submodules:` is omitted

## Phase 10 — Harness Documentation

- [x] **10.1** `tests/README.md` — operational guide: how to run, layout, failure-artifact location, CI overview
- [x] **10.2** `tests/scenarios/README.md` — fixture authoring guide with categories table, meta.yaml schema, validator selector, recipe for `conflict` vs `clean_wrong`, oracle branches
- [x] **10.3** Worked examples cited in `scenarios/README.md`: `refactor/ts/rename_function_with_callsite_edit` and `reorder/ts/parallel_export_additions`

---

## Done = Ready for Sharp TDD

Bootstrap is complete when:

- `bun run test:differential` runs against the seed corpus, produces the contingency-table report, and exits non-zero iff any `expected_sharp_outcome` is missed
- All scenarios in the seed corpus have an empirically-verified `expected_git_outcome`
- The Sharp lane stub returns `error` on every scenario, and that's the only thing keeping the suite red
- CI runs the harness on every PR, with the meta-PG canary in place
- `tests/README.md` and `tests/scenarios/README.md` are written

At that point we begin Phase 1 of `docs/v1-plan.md` — Sharp's Postgres schema, Git-hash CAS (SHA-1 with SHA-1DC collision detection), and the object/ref/commit API — driving the work test-first against the corpus.

---

## Out of Bootstrap Scope

These are tracked in `docs/v1-plan.md` (engineering) or `docs/research.md` (research) and explicitly do **not** belong in bootstrap:

- Any Sharp client/server implementation beyond the stub
- Tree-sitter integration, semantic merge, verification gate
- `sharp git import` / `sharp git export`
- Episode schema, harness library, replay primitive
- Real-world conflict mining (Phase 4 of `test-plan.md`); use hand-authored fixtures only for the seed corpus
