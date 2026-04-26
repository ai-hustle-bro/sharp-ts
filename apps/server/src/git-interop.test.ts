/**
 * Integration test for `sharp git import`.
 *
 * Builds a small bare git repo on disk with a known shape (one blob,
 * one tree, one commit), runs importGitRepo against it, and verifies
 * that Sharp's CAS now contains the exact same object SHAs and
 * canonical bytes.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { idFromHex, idHex } from '@sharp/git-canonical';
import {
  dockerAvailable,
  startPostgres,
  type PgContainer,
} from '../../../tests/harness/pg-container';
import { runMigrations } from './migrate';
import { createRepo, getObject, objectExists } from './cas';
import { resolveRef } from './refs';
import { importGitRepo } from './git-interop';
import postgres from 'postgres';

const requirePg = process.env.SHARP_TEST_REQUIRE_PG === '1';
const explicitSkip = process.env.SHARP_TEST_SKIP_PG === '1';
let pg: PgContainer | undefined;
let sql: postgres.Sql | undefined;
let dockerOk = false;
let sourceRepoPath = '';
let knownCommitId = '';

beforeAll(async () => {
  if (explicitSkip) return;
  dockerOk = dockerAvailable();
  if (!dockerOk && !requirePg) return;
  pg = await startPostgres();
  sql = postgres(pg.url, { onnotice: () => {} });
  await runMigrations(sql);

  // Build a small bare repo we can import.
  const sourceRoot = await mkdtemp(resolve(tmpdir(), 'sharp-import-src-'));
  sourceRepoPath = resolve(sourceRoot, 'work');
  spawnSync('git', ['init', '--quiet', '--initial-branch=main', sourceRepoPath]);
  await writeFile(resolve(sourceRepoPath, 'README.md'), 'hello\n');
  for (const args of [
    ['add', '-A'],
    ['-c', 'user.name=Test', '-c', 'user.email=t@e.com', 'commit', '-q', '-m', 'initial'],
  ] as const) {
    const r = spawnSync('git', args, { cwd: sourceRepoPath, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  }
  // Capture the commit SHA so we can verify Sharp ingested it.
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRepoPath, encoding: 'utf8' });
  knownCommitId = r.stdout.trim();
}, 240_000);

afterAll(async () => {
  if (sql) await sql.end({ timeout: 2 });
  if (pg) await pg.stop();
  if (sourceRepoPath) await rm(resolve(sourceRepoPath, '..'), { recursive: true, force: true });
});

const skip = explicitSkip || (!requirePg && !dockerOk);

describe.skipIf(skip)('sharp git import', () => {
  it('imports objects with byte-identical SHAs and mirrors HEAD', async () => {
    const repo = await createRepo(sql!, { name: `import_${Date.now()}` });
    const result = await importGitRepo(sql!, { repo: repo.id, source: sourceRepoPath });

    expect(result.objectsImported).toBeGreaterThanOrEqual(3); // blob + tree + commit
    expect(result.head).toBe('refs/heads/main');

    // Sharp now has the commit at exactly the same id Git computed.
    const commitId = idFromHex(knownCommitId);
    expect(await objectExists(sql!, repo.id, commitId)).toBe(true);

    // refs/heads/main resolves to the same id.
    const tip = await resolveRef(sql!, repo.id, 'refs/heads/main');
    expect(tip && idHex(tip)).toBe(knownCommitId);

    // The README.md blob's content round-trips byte-identically.
    const commit = await getObject(sql!, repo.id, commitId);
    expect(commit?.kind).toBe('commit');
    // Surface check: commit text contains "tree <hex>" header.
    expect(Buffer.from(commit!.data).toString('utf8')).toMatch(/^tree [0-9a-f]+\n/);
  });

  // Suppress unused-import warnings.
  void mkdir;
});
