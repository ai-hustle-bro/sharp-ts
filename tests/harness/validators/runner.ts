/**
 * Validator runner.
 *
 * A scenario's `validator.sh` is the behavioral oracle: it runs in the
 * merged tree's working directory and exits 0 iff the merge is correct.
 * Wall-clock timeout is 60s per docs/test-plan.md §5.
 */
import { run } from '../isolation/proc';

export interface ValidatorResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export async function runValidator(
  validatorPath: string,
  treeDir: string,
  timeoutMs = 60_000,
): Promise<ValidatorResult> {
  // Validators are TypeScript scripts run with bun. The validator's stdout
  // and stderr are captured (not inherited) so failure artifacts can dump
  // them to disk. The pinned env from isolation/env.ts is applied so the
  // validator can't reach the developer's git config.
  const r = await run('bun', ['--bun', validatorPath], {
    cwd: treeDir,
    timeoutMs,
  });
  return {
    ok: !r.timedOut && r.exitCode === 0,
    exitCode: r.exitCode,
    stdout: r.stdout,
    stderr: r.stderr,
    timedOut: r.timedOut,
  };
}
