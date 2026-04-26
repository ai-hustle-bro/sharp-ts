/**
 * Sharp lane — STUB.
 *
 * Returns `error` for every scenario. The schema-lifecycle hooks are wired
 * up so the Postgres provisioning path is exercised even before Sharp
 * itself exists; a broken DB layer fails fast and visibly here, rather
 * than silently corrupting differential results.
 *
 * Postgres is opt-in for the lane: the runner starts a container and
 * passes its DSN; without one, the lane returns `error` with a clear
 * reason. CI always provides a DSN; local-dev runs without docker get
 * the explanatory error.
 *
 * Replace this stub with the real lane once the Sharp client/server are
 * implemented per docs/v1-plan.md. The runner contract (the export below)
 * is what stays; everything inside the function is fair game.
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { closeSql, createScratchSchema, dropScratchSchema, getSql } from '../../postgres';
import type { LaneResult, Scenario } from '../../types';

export interface SharpLaneContext {
  /** DSN of a running Postgres. Undefined means the lane skips DB work. */
  pgUrl?: string;
}

export async function runSharpLane(
  scenario: Scenario,
  workdir: string,
  ctx: SharpLaneContext,
): Promise<LaneResult> {
  const start = performance.now();
  const _laneRoot = resolve(workdir, 'sharp');
  await mkdir(_laneRoot, { recursive: true });

  // Exercise the Postgres schema lifecycle even though the lane has no
  // Sharp implementation to populate it. This proves the deployment path
  // is healthy on every scenario, not just when the canary suite runs.
  if (ctx.pgUrl) {
    let schema: string | undefined;
    try {
      const sql = getSql(ctx.pgUrl);
      schema = await createScratchSchema(sql);
    } catch (e) {
      return {
        outcome: 'error',
        reason: `sharp lane: postgres unavailable (${(e as Error).message})`,
        durationMs: performance.now() - start,
      };
    } finally {
      if (schema) {
        try {
          await dropScratchSchema(getSql(ctx.pgUrl), schema);
        } catch {
          /* best-effort */
        }
      }
    }
  }

  void scenario;
  return {
    outcome: 'error',
    reason: ctx.pgUrl
      ? 'sharp not implemented yet (stub)'
      : 'sharp not implemented yet (stub; postgres lane skipped — no SHARP_TEST_PG_DSN and no container started by the runner)',
    durationMs: performance.now() - start,
  };
}

export async function teardownSharpLane(): Promise<void> {
  await closeSql();
}
