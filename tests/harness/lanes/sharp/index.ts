/**
 * Sharp lane.
 *
 * Phase 13.13 deliverable: the lane runs each scenario through a real
 * Sharp client/server end-to-end. Materializes base/branch_a/branch_b
 * trees, snapshots each into Sharp, creates commits via the HTTP API,
 * then performs the merge by shelling out to stock `git` and recording
 * the result back into Sharp. No semantic merge yet (Phase 19+ replaces
 * the `git merge` shim with the real engine).
 *
 * The lane runner receives a pre-started SharpClient via the context so
 * it doesn't have to manage server/Postgres lifecycle per scenario.
 */
import { mkdir, cp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { snapshotAndCommit, materializeTree, type SharpClient } from '../../../../apps/client/src';
import { run } from '../../isolation/proc';
import { hasConflictMarkers } from '../../classify/conflictMarkers';
import type { LaneResult, Scenario } from '../../types';

export interface SharpLaneContext {
  /** Pre-started Sharp client; the runner is responsible for setup/teardown. */
  client?: SharpClient;
  /** Reason the lane is unavailable (no docker, no server). Set by the runner. */
  unavailableReason?: string;
}

const PINNED_AUTHOR = {
  nameAndEmail: 'Sharp Test Harness <harness@sharp.test>',
  timestamp: 1735689600,
  timezone: '+0000',
};

async function git(args: readonly string[], cwd: string) {
  return run('git', args, { cwd });
}

async function clearAndCopy(src: string, dst: string): Promise<void> {
  // Empty dst (preserving .git/.sharp), then copy src in.
  const { rm, readdir } = await import('node:fs/promises');
  for (const entry of await readdir(dst, { withFileTypes: true }).catch(() => [])) {
    if (entry.name === '.git' || entry.name === '.sharp') continue;
    await rm(resolve(dst, entry.name), { recursive: true, force: true });
  }
  await cp(src, dst, { recursive: true });
}

export async function runSharpLane(
  scenario: Scenario,
  workdir: string,
  ctx: SharpLaneContext,
): Promise<LaneResult> {
  const start = performance.now();
  if (!ctx.client) {
    return {
      outcome: 'error',
      reason: ctx.unavailableReason ?? 'sharp client unavailable',
      durationMs: performance.now() - start,
    };
  }

  const repoRoot = resolve(workdir, 'sharp-tree');
  await mkdir(repoRoot, { recursive: true });
  const client = ctx.client;

  try {
    // Stage base/ → snapshot → commit as root.
    await clearAndCopy(scenario.basePath, repoRoot);
    const baseId = await snapshotAndCommit(client, {
      root: repoRoot,
      parents: [],
      refName: refNameFor(scenario, 'main'),
      author: PINNED_AUTHOR,
      committer: PINNED_AUTHOR,
      message: 'base\n',
    });

    // Stage branch_a → snapshot → commit on top.
    await clearAndCopy(scenario.branchAPath, repoRoot);
    const aId = await snapshotAndCommit(client, {
      root: repoRoot,
      parents: [baseId],
      refName: refNameFor(scenario, 'branch_a'),
      author: PINNED_AUTHOR,
      committer: PINNED_AUTHOR,
      message: 'branch_a\n',
    });

    // Stage branch_b → snapshot → commit (parent = base, NOT a).
    await clearAndCopy(scenario.branchBPath, repoRoot);
    const bId = await snapshotAndCommit(client, {
      root: repoRoot,
      parents: [baseId],
      refName: refNameFor(scenario, 'branch_b'),
      author: PINNED_AUTHOR,
      committer: PINNED_AUTHOR,
      message: 'branch_b\n',
    });

    // Merge: stock git for now (Phase 13.13 plumbing milestone). Materialize
    // base/a/b into an ephemeral git repo, run `git merge --no-ff`, capture
    // outcome.
    const gitWorkdir = resolve(workdir, 'sharp-merge');
    await mkdir(gitWorkdir, { recursive: true });
    const mergeOutcome = await runMergeShim(client, baseId, aId, bId, gitWorkdir);

    if (mergeOutcome.outcome === 'clean_ok' || mergeOutcome.outcome === 'clean_wrong') {
      // Snapshot the merged tree back into Sharp and create a merge commit
      // that ties the two parents together. This proves the round-trip
      // through Sharp (the lane's whole point) even though we delegated
      // the merge brains to git.
      await snapshotAndCommit(client, {
        root: gitWorkdir,
        parents: [aId, bId],
        refName: refNameFor(scenario, 'merge'),
        author: PINNED_AUTHOR,
        committer: PINNED_AUTHOR,
        message: 'merge of branch_b into branch_a\n',
      });
    }

    return {
      outcome: mergeOutcome.outcome,
      reason: mergeOutcome.reason,
      stdout: mergeOutcome.stdout,
      stderr: mergeOutcome.stderr,
      exitCode: mergeOutcome.exitCode,
      mergedTreePath: gitWorkdir,
      durationMs: performance.now() - start,
    };
  } catch (e) {
    return {
      outcome: 'error',
      reason: `sharp lane crashed: ${(e as Error).message}`,
      durationMs: performance.now() - start,
    };
  }
}

function refNameFor(scenario: Scenario, kind: string): string {
  // Per-scenario ref namespace so concurrent runs against the same Sharp
  // server don't collide. The `id` already has slashes — escape them.
  const safe = scenario.id.replaceAll('/', '__');
  return `refs/heads/${safe}/${kind}`;
}

async function runMergeShim(
  client: SharpClient,
  baseId: string,
  aId: string,
  bId: string,
  gitWorkdir: string,
): Promise<LaneResult & { outcome: LaneResult['outcome'] }> {
  // Initialize a fresh local git repo.
  await git(['init', '--quiet', '--initial-branch=main'], gitWorkdir);

  // Materialize base from Sharp, commit it as root.
  await materializeTreeFromCommit(client, baseId, gitWorkdir);
  await git(['add', '-A'], gitWorkdir);
  await git(['commit', '--allow-empty', '-q', '-m', 'base'], gitWorkdir);

  await git(['checkout', '-q', '-b', 'branch_a'], gitWorkdir);
  await materializeTreeFromCommit(client, aId, gitWorkdir);
  await git(['add', '-A'], gitWorkdir);
  await git(['commit', '--allow-empty', '-q', '-m', 'branch_a'], gitWorkdir);

  await git(['checkout', '-q', 'main'], gitWorkdir);
  await git(['checkout', '-q', '-b', 'branch_b'], gitWorkdir);
  await materializeTreeFromCommit(client, bId, gitWorkdir);
  await git(['add', '-A'], gitWorkdir);
  await git(['commit', '--allow-empty', '-q', '-m', 'branch_b'], gitWorkdir);

  await git(['checkout', '-q', 'branch_a'], gitWorkdir);
  const merge = await run('git', ['merge', '--no-edit', '--no-ff', 'branch_b'], {
    cwd: gitWorkdir,
  });

  if (merge.timedOut) {
    return {
      outcome: 'error',
      reason: 'merge timed out',
      stdout: merge.stdout,
      stderr: merge.stderr,
      exitCode: merge.exitCode,
    };
  }
  if (merge.exitCode === 0) {
    if (await hasConflictMarkers(gitWorkdir)) {
      return {
        outcome: 'conflict',
        reason: 'conflict markers present despite clean exit',
        stdout: merge.stdout,
        stderr: merge.stderr,
        exitCode: merge.exitCode,
      };
    }
    // Provisional clean_ok; classifier (called by the runner) decides
    // clean_ok vs clean_wrong based on validator + expected/.
    return {
      outcome: 'clean_ok',
      stdout: merge.stdout,
      stderr: merge.stderr,
      exitCode: merge.exitCode,
    };
  }

  const isConflict =
    /^CONFLICT/m.test(merge.stdout) || /Automatic merge failed/i.test(merge.stdout + merge.stderr);
  return {
    outcome: isConflict ? 'conflict' : 'error',
    reason: isConflict ? undefined : 'git merge exited non-zero without CONFLICT marker',
    stdout: merge.stdout,
    stderr: merge.stderr,
    exitCode: merge.exitCode,
  };
}

async function materializeTreeFromCommit(
  client: SharpClient,
  commitId: string,
  dest: string,
): Promise<void> {
  const c = await client.getCommit(commitId);
  await materializeTree(client, c.tree, dest);
}

export async function teardownSharpLane(): Promise<void> {
  // The runner owns the Sharp server / Postgres lifecycle now; nothing
  // for the lane itself to tear down.
}
