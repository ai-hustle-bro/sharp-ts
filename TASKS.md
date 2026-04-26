# Sharp Bootstrap Tasks

Implements [`docs/test-plan.md`](./docs/test-plan.md). The goal of this task list is to get the **differential test harness** running end-to-end with the `git` lane producing real outcomes against a seed corpus, the Sharp lane stubbed, and CI green. Once that's done, Sharp itself can be developed test-first against the corpus per [`docs/v1-plan.md`](./docs/v1-plan.md).

We do not start TDD on Sharp client/server code until the harness is shipping a stable signal. The harness is the precondition.

**Stack.** Bun + TypeScript throughout. Vitest for unit tests of harness internals. Postgres 16-alpine in a docker-compose, mirroring the pattern in `superfield/template`.

Tasks are ordered. Items inside a phase can run in parallel; a phase should not start until the prior phase's blockers are green.

---

## Phase 0 — Repository Scaffolding

Foundational setup. Nothing depends on Sharp's design beyond what's already in `docs/`.

- [ ] **0.1** `bun init`; `package.json` with workspaces (`apps/*`, `packages/*`), name `sharp`, private
- [ ] **0.2** `tsconfig.json` (strict mode, `moduleResolution: "bundler"`, `target: "esnext"`); shared `tsconfig.base.json` for workspaces
- [ ] **0.3** ESLint + Prettier configs aligned with `superfield/template` conventions
- [ ] **0.4** `.gitignore` for `node_modules/`, `dist/`, `tests/_failures/`, `*.log`, `.env`, `coverage/`
- [ ] **0.5** Directory skeleton: `tests/harness/`, `tests/scenarios/{refactor,reorder,format,move_edit,delete_edit,import_merge,cross_file_rename,whitespace_only}/{ts,rust}/`, `tests/validators/`
- [ ] **0.6** Pin core libraries: `yaml` (fixture parsing), `zod` (schema validation), `execa` or Bun's native `$` (subprocess), `fs-extra` (recursive copy / diff), `vitest` (harness internals tests)
- [ ] **0.7** `run-tests.sh` wrapper at project root that invokes the harness binary with sensible defaults
- [ ] **0.8** Top-level `scripts` in `package.json`: `test`, `test:harness` (vitest on harness internals), `test:differential` (the real corpus run), `lint`, `format`, `typecheck`

## Phase 1 — Postgres Provisioning

Adopts the superfield-wide pattern. Two distinct provisioning paths — local dev and CI — exposing the same connection contract to the harness.

- [ ] **1.1** `docker-compose.yml` for **local dev**, modeled on `superfield/template/docker-compose.yml`: `postgres:16-alpine`, healthcheck (`pg_isready`), named volume, env vars for user/password/db. Used when a developer runs `bun run test:differential` on their machine
- [ ] **1.2** `scripts/dev-postgres-init/` with role-creation SQL if Sharp needs separate roles (mirrors template)
- [ ] **1.3** Per-test schema lifecycle helper in TypeScript: `createScratchSchema(client) → name`, `dropScratchSchema(client, name)`. Reads connection from `SHARP_TEST_PG_DSN` (developer override) or falls back to the docker-compose default. Invoked by the Sharp lane setup/teardown
- [ ] **1.4** Meta sanity-check vitest suite (the canary): connects, creates and drops a scratch schema, runs migrations if any. This is the test that proves the deployment path is healthy before any other suite runs — same role as `template/.github/workflows/meta-pg-container-harness.yml`
- [ ] **1.5** Document Postgres provisioning in `tests/README.md` with the `SHARP_TEST_PG_DSN` override and a note on the local-dev vs CI split (CI uses a GitHub Actions service container per Phase 9; local dev uses docker-compose)

## Phase 2 — Harness Core Types and Fixture Loader

Defines the contracts every other harness component depends on. Nothing in Phase 3+ can land before this is stable.

- [ ] **2.1** `tests/harness/types.ts` — `Outcome` enum (`clean_ok`, `clean_wrong`, `conflict`, `dilemma`, `error`); `LaneResult`; `ScenarioResult`; `LaneId` (`'git' | 'sharp'`)
- [ ] **2.2** `tests/harness/fixture/schema.ts` — Zod schema for `meta.yaml` (name, category, language: `'ts' | 'rust'`, summary, expected_git_outcome, expected_sharp_outcome, validator?, notes?). No scoring fields, per [`docs/test-plan.md`](./docs/test-plan.md) §6.1
- [ ] **2.3** `tests/harness/fixture/loader.ts` — walks `tests/scenarios/`, reads each fixture directory, parses+validates `meta.yaml`, materializes `base/`, `branch_a/`, `branch_b/`, optional `expected/`, optional `branch_c/…branch_n/` for Tier 2 oracle, optional `validator.sh`. Returns typed `Scenario[]`
- [ ] **2.4** Vitest unit tests for the fixture loader: malformed yaml, missing required fields, missing `base/`, branch directories with non-overlapping paths, presence of `branch_c+`
- [ ] **2.5** A single hand-authored toy fixture under `tests/scenarios/refactor/ts/_smoke/` exercising the loader end-to-end (deleted or moved once real fixtures exist)

## Phase 3 — Isolation Primitives

The lane runners need this; without it determinism is impossible.

- [ ] **3.1** `tests/harness/isolation/tmpdir.ts` — `withScenarioTmpdir(scenarioId, fn)` creates `$TMPDIR/sharp-test-<id>-<rand>/`, runs `fn`, deletes on exit (incl. failure)
- [ ] **3.2** `tests/harness/isolation/env.ts` — pinned env builder: `GIT_AUTHOR_NAME`/`EMAIL`/`DATE`, `GIT_COMMITTER_*` (fixed values), `LANG=C`, `LC_ALL=C`, `TZ=UTC`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_SYSTEM=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`
- [ ] **3.3** `tests/harness/isolation/proc.ts` — subprocess helper that always passes the pinned env; never inherits the developer's git config
- [ ] **3.4** Vitest tests confirming an inner `git` invocation cannot read the developer's `~/.gitconfig`, cannot reach the network (no `GIT_PROXY`), and produces deterministic SHAs across two runs of the same fixture

## Phase 4 — Git Lane

The first lane to ship real signal. Useful immediately even with no Sharp implementation: it produces a curated catalogue of what `git` cannot do.

- [ ] **4.1** `tests/harness/lanes/git/setup.ts` — initializes the per-scenario git repo: `git init`, materializes `base/`, commits as root with pinned identity
- [ ] **4.2** `tests/harness/lanes/git/branches.ts` — creates `branch_a` and `branch_b` from root, replaces working tree with `branch_a/` resp. `branch_b/`, commits each
- [ ] **4.3** `tests/harness/lanes/git/remote.ts` — sibling bare repo at `<tmpdir>/remote.git` for any push/pull-shaped scenarios; never reaches the network
- [ ] **4.4** `tests/harness/lanes/git/merge.ts` — runs `git merge` (or merge-into-branch_a-from-branch_b semantics) and captures stdout, stderr, exit code, and the resulting tree (or the unresolved working tree on conflict)
- [ ] **4.5** Vitest tests for the lane components in isolation, using small scratch fixtures
- [ ] **4.6** Smoke test: full lane run on the Phase 2 toy fixture from end to end produces a `LaneResult`

## Phase 5 — Validators and Outcome Classification

Turns lane output into a typed `Outcome`.

- [ ] **5.1** `tests/harness/classify/treeCompare.ts` — recursive tree compare against an `expected/` directory. Returns either `equal` or a structured diff with first-differing path
- [ ] **5.2** `tests/harness/classify/conflictMarkers.ts` — detects `<<<<<<<`/`=======`/`>>>>>>>` in any merged file
- [ ] **5.3** `tests/harness/validators/runner.ts` — runs `validator.sh` with a 60-second timeout, in the merged-tree's working dir, with the pinned env. Returns `{exit_code, stdout, stderr, timed_out}`
- [ ] **5.4** `tests/validators/ts.sh` — stock TypeScript validator wrapper: `bun install --no-save` in tmpdir, then `bun tsc --noEmit` and (if a test command is configured) `bun test`. Exits 0 iff all pass
- [ ] **5.5** `tests/validators/rust.sh` — stock Rust validator wrapper: `cargo check` and (optional) `cargo test`. Exits 0 iff all pass
- [ ] **5.6** `tests/harness/classify/index.ts` — composes the above into a single `classifyLaneResult(scenario, laneResult): Outcome`. Decision tree: error → conflict → run validator/tree compare → clean_ok or clean_wrong
- [ ] **5.7** Vitest tests covering each classification branch, including the timeout path

## Phase 6 — Sharp Lane Stub

A placeholder that compiles, runs, and always emits `error` with reason `"sharp not implemented yet"`. Done now so the harness's lane-iteration code never special-cases Sharp's absence; only this stub gets replaced once Sharp exists.

- [ ] **6.1** `tests/harness/lanes/sharp/index.ts` — exports `runSharpLane(scenario): Promise<LaneResult>` that always resolves to `{ outcome: 'error', reason: 'sharp not implemented' }`
- [ ] **6.2** Schema-lifecycle hooks wired up but no-ops: `setupSharpEnv` calls `createScratchSchema` from Phase 1.3 and immediately drops it. Confirms the Postgres path is healthy even when Sharp is absent
- [ ] **6.3** A failing-by-design vitest test that records: "Sharp lane stub returns `error` on every scenario." Marked as an expected-state assertion, not a regression

## Phase 7 — Reporter and Runner Entrypoint

Turns per-scenario results into something a developer can read and CI can gate on.

- [ ] **7.1** `tests/harness/report/console.ts` — one line per scenario: `category/name git=<outcome> sharp=<outcome> [PASS|FAIL]`. Color when stdout is a TTY
- [ ] **7.2** `tests/harness/report/contingency.ts` — aggregates the run into a 4×5 contingency table (`git_outcome × sharp_outcome`, including `dilemma` on the Sharp axis). Highlights the (`git=conflict`, `sharp=clean_ok`) and (`git=clean_wrong`, `sharp=clean_ok`) cells
- [ ] **7.3** `tests/harness/report/failures.ts` — for any scenario where `sharp_outcome ≠ expected_sharp_outcome`, writes the merged tree, the expected tree, and a structured diff to `tests/_failures/<scenario-id>/`
- [ ] **7.4** `tests/harness/report/json.ts` — machine-readable JSON output suitable for CI dashboards
- [ ] **7.5** `tests/harness/run.ts` — entrypoint. Loads fixtures, applies CLI filters, runs both lanes per scenario inside its own tmpdir, classifies, reports. Exits non-zero iff any scenario's `sharp_outcome ≠ expected_sharp_outcome`
- [ ] **7.6** CLI flags: `--filter <glob>`, `--only-git`, `--only-sharp`, `--json <path>`, `--keep-failures` (don't auto-clean tmpdirs on failure for debugging)
- [ ] **7.7** `run-tests.sh` (from 0.7) wired up to invoke 7.5 with project defaults

## Phase 8 — Seed Corpus (TypeScript and Rust)

Can begin once Phase 2's fixture schema is settled. Parallelizes with Phases 3–7. Not blocking on Sharp.

- [ ] **8.1** `tests/scenarios/refactor/ts/` — minimum 5 scenarios. At least one each: rename function with parallel call-site edit; signature change with caller adjustment on the other branch; export rename with an import edit on the other branch
- [ ] **8.2** `tests/scenarios/refactor/rust/` — minimum 5 scenarios. At least one each: trait method rename, struct-field rename touching `impl` blocks on both branches, `use` path change
- [ ] **8.3** `tests/scenarios/reorder/{ts,rust}/` — both branches add functions/imports/trait impls in the same region (≥3 each)
- [ ] **8.4** `tests/scenarios/format/{ts,rust}/` — one branch reformats (Prettier / `cargo fmt`), the other edits inside the reformatted region (≥3 each)
- [ ] **8.5** `tests/scenarios/move_edit/{ts,rust}/` — file moved on one branch, edited on the other (≥3 each)
- [ ] **8.6** `tests/scenarios/delete_edit/{ts,rust}/` — file deleted on one branch, edited on the other (≥3 each)
- [ ] **8.7** `tests/scenarios/import_merge/{ts,rust}/` — both branches add imports/`use` lines (≥3 each)
- [ ] **8.8** `tests/scenarios/cross_file_rename/{ts,rust}/` — symbol renamed across many files on one branch; new use of old name on the other (≥3 each)
- [ ] **8.9** `tests/scenarios/whitespace_only/{ts,rust}/` — whitespace-only changes vs. semantic edits on the same lines (≥3 each)
- [ ] **8.10** Each scenario's `expected_git_outcome` is **verified empirically** by running the harness, not asserted. The seed corpus is correct only if the git-lane outcomes match what the fixture authors documented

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
    services:                     # only for jobs that need Postgres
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

The Postgres service container is reachable as hostname `postgres` from inside the job container; the harness's `SHARP_TEST_PG_DSN` should be set to `postgres://superfield:superfield@postgres:5432/superfield` for those jobs.

- [ ] **9.1** `.github/workflows/quality-gate.yml` — lint, format check, typecheck, unit tests (`bun --bun vitest run tests/harness/**/*.test.ts`). No Postgres service. Fast feedback, runs on every push/PR. Models on `template/.github/workflows/quality-gate.yml` and `test-unit.yml`
- [ ] **9.2** `.github/workflows/meta-pg-container-harness.yml` — runs only the Phase 1.4 canary suite. Postgres service container. Fails fast and visibly if the deployment path is broken before the differential suite reads the failure as a Sharp regression. Direct port of `template/.github/workflows/meta-pg-container-harness.yml`
- [ ] **9.3** `.github/workflows/test-differential.yml` — runs `bun run test:differential` against the full corpus. Postgres service container. Job depends on `meta-pg-container-harness` succeeding (or runs a dependency check inline) so a broken DB layer doesn't masquerade as merge-correctness regressions
- [ ] **9.4** Workflow concurrency, path-ignore filters, and `if: github.event.pull_request.draft != true` job guard match the standard skeleton above. `workflow_call` enabled on `test-differential.yml` so it can be invoked from other workflows
- [ ] **9.5** PR check policy: a scenario flipping from PASS → FAIL is a hard block; FAIL → PASS is highlighted in the workflow summary. Use the JSON report from 7.4 + a small action step to compute deltas vs. `main` and post them to the workflow summary
- [ ] **9.6** JSON report from 7.4 archived via `actions/upload-artifact@v4` for trend tracking; retention 30 days
- [ ] **9.7** PAT secret name decision: confirm whether Sharp uses `GH_SUBMODULE_PAT` (the template convention) or `BLUEPRINT_SYNC_TOKEN` (the cli convention). Default to `GH_SUBMODULE_PAT` unless infrastructure says otherwise

## Phase 10 — Harness Documentation

- [ ] **10.1** `tests/README.md` — how to run locally (`bun run test:differential`, `--filter`, etc.), how to read failure artifacts, common gotchas
- [ ] **10.2** `tests/scenarios/README.md` — how to author a fixture from scratch: layout, `meta.yaml` fields, when to provide `expected/` vs `validator.sh`, when to add `branch_c/` for the Tier 2 oracle
- [ ] **10.3** A worked example walked through end to end (one TS scenario, one Rust scenario), including a diff of what `git` produced vs. the expected resolution

---

## Done = Ready for Sharp TDD

Bootstrap is complete when:

* `bun run test:differential` runs against the seed corpus, produces the contingency-table report, and exits non-zero iff any `expected_sharp_outcome` is missed
* All scenarios in the seed corpus have an empirically-verified `expected_git_outcome`
* The Sharp lane stub returns `error` on every scenario, and that's the only thing keeping the suite red
* CI runs the harness on every PR, with the meta-PG canary in place
* `tests/README.md` and `tests/scenarios/README.md` are written

At that point we begin Phase 1 of `docs/v1-plan.md` — Sharp's Postgres schema, Git-hash CAS (SHA-1 with SHA-1DC collision detection), and the object/ref/commit API — driving the work test-first against the corpus.

---

## Out of Bootstrap Scope

These are tracked in `docs/v1-plan.md` (engineering) or `docs/research.md` (research) and explicitly do **not** belong in bootstrap:

* Any Sharp client/server implementation beyond the stub
* Tree-sitter integration, semantic merge, verification gate
* `sharp git import` / `sharp git export`
* Episode schema, harness library, replay primitive
* Real-world conflict mining (Phase 4 of `test-plan.md`); use hand-authored fixtures only for the seed corpus
