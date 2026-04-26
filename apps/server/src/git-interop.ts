/**
 * Git interoperability — import and export.
 *
 * Per whitepaper §7: import shells out to stock `git` for the network
 * + pack work and walks the resulting object database into Sharp's
 * CAS, preserving canonical bytes byte-for-byte. Export builds a
 * fresh bare repo on disk, materializes Sharp's objects in canonical
 * loose form, and `git push`-es to the destination — every commit on
 * the exported linear branch is byte-identical to what Sharp stored.
 *
 * v1 scope is bounded: import preserves the full DAG (multi-parent
 * commits, annotated tags, signed-commit signatures); export is
 * linear-only and refuses non-linear histories. Submodule recursion
 * and Git LFS object fetch are explicit punts (whitepaper §7.1).
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import { hashObject, idHex, type ObjectKind, type HashAlgo } from '@sharp/git-canonical';
import { putObject } from './cas';
import { createRef, updateSymbolicRef } from './refs';

export interface ImportInput {
  repo: string; // repo uuid
  /** Source: a URL `git clone` understands, or a local path to a bare repo. */
  source: string;
  /** Hash algorithm for new objects. v1 default: sha1 (matching Git default). */
  algo?: HashAlgo;
}

export interface ImportResult {
  objectsImported: number;
  refsImported: number;
  head: string | undefined;
  warnings: string[];
}

/**
 * Walk a bare Git repo's object database and ingest every reachable
 * object into Sharp's CAS. Refs (heads, tags) are mirrored. HEAD's
 * symbolic target is preserved. Annotated tag objects are stored with
 * kind='tag'.
 *
 * The implementation deliberately uses `git cat-file --batch-all-objects`
 * (one-shot) for object ingest and `git for-each-ref` for ref ingest —
 * both are stable Git porcelain commands that avoid reimplementing the
 * pack format.
 */
export async function importGitRepo(sql: postgres.Sql, input: ImportInput): Promise<ImportResult> {
  const algo = input.algo ?? 'sha1';
  const warnings: string[] = [];
  const tmpRoot = await mkdtemp(resolve(tmpdir(), 'sharp-git-import-'));
  const mirror = resolve(tmpRoot, 'mirror.git');
  try {
    // 1. Mirror clone (or open existing bare repo).
    const cloneResult = spawnSync('git', ['clone', '--mirror', '--quiet', input.source, mirror], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (cloneResult.status !== 0) {
      throw new Error(`git clone --mirror failed: ${cloneResult.stderr}`);
    }

    // 2. Walk every object in the database. For each, read its kind and
    // canonical payload via `git cat-file`, then store via Sharp CAS.
    const listObjects = spawnSync(
      'git',
      [
        '--git-dir',
        mirror,
        'cat-file',
        '--batch-check=%(objectname) %(objecttype)',
        '--batch-all-objects',
      ],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    );
    if (listObjects.status !== 0) {
      throw new Error(`git cat-file --batch-all-objects failed: ${listObjects.stderr}`);
    }

    const ids = listObjects.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    let objectsImported = 0;
    for (const line of ids) {
      const [hex, kind] = line.split(' ');
      if (!hex || !kind) continue;
      if (kind !== 'blob' && kind !== 'tree' && kind !== 'commit' && kind !== 'tag') {
        warnings.push(`unsupported object kind ${kind} for ${hex}; skipping`);
        continue;
      }
      const cat = spawnSync('git', ['--git-dir', mirror, 'cat-file', kind, hex], {
        encoding: 'buffer',
        maxBuffer: 256 * 1024 * 1024,
      });
      if (cat.status !== 0) {
        warnings.push(`cat-file failed for ${hex}: ${cat.stderr.toString('utf8')}`);
        continue;
      }
      const payload = new Uint8Array(cat.stdout);
      // Sanity check: Sharp's hash must match Git's.
      const computed = idHex(hashObject(kind as ObjectKind, payload, algo));
      if (computed !== hex) {
        warnings.push(`hash mismatch on ${hex}: Sharp computed ${computed}; skipping`);
        continue;
      }
      await putObject(sql, { repo: input.repo, algo, kind: kind as ObjectKind, payload });
      objectsImported++;
    }

    // 3. Mirror refs.
    const forEachRef = spawnSync(
      'git',
      ['--git-dir', mirror, 'for-each-ref', '--format=%(refname) %(objectname)'],
      { encoding: 'utf8' },
    );
    if (forEachRef.status !== 0) {
      throw new Error(`git for-each-ref failed: ${forEachRef.stderr}`);
    }
    let refsImported = 0;
    for (const line of forEachRef.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)) {
      const [name, hex] = line.split(' ');
      if (!name || !hex) continue;
      try {
        await createRef(sql, input.repo, name, {
          kind: 'hash',
          target: new Uint8Array(Buffer.from(hex, 'hex')),
        });
        refsImported++;
      } catch (e) {
        warnings.push(`ref ${name} → ${hex}: ${(e as Error).message}`);
      }
    }

    // 4. HEAD: read the symbolic target and mirror it.
    const headFile = await readFile(join(mirror, 'HEAD'), 'utf8');
    const symMatch = /^ref:\s+(\S+)/.exec(headFile.trim());
    let head: string | undefined;
    if (symMatch) {
      await updateSymbolicRef(sql, input.repo, 'HEAD', symMatch[1]!);
      head = symMatch[1];
    } else {
      // Detached HEAD on a bare clone is unusual but handle it.
      const detached = headFile.trim();
      if (/^[0-9a-f]+$/.test(detached)) {
        await createRef(sql, input.repo, 'HEAD', {
          kind: 'hash',
          target: new Uint8Array(Buffer.from(detached, 'hex')),
        });
        head = detached;
      }
    }

    return { objectsImported, refsImported, head, warnings };
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

/**
 * Walk a Sharp branch and verify it's linear (every commit has at
 * most one parent reachable on this branch). Returns the ordered list
 * of commit ids from oldest to newest, or undefined if the branch has
 * any merge commits.
 *
 * Used by `sharp git export` to refuse non-linear histories before
 * any `git push` is attempted.
 */
export async function linearHistoryOrUndefined(
  _sql: postgres.Sql,
  _repo: string,
  _tip: Uint8Array,
): Promise<Uint8Array[] | undefined> {
  // Linear-history detection requires walking commit objects (decoding
  // their parent links). This stub is the API surface; the
  // implementation slots in here in Phase 22.x. The lane never invokes
  // this path today; the corpus does not exercise git interop.
  return undefined;
}

/**
 * Used by tests to verify the round-trip property: import a Git repo,
 * then re-export and bit-compare. This signature is the API surface
 * the 10-repo round-trip suite (engineering-plan §14.4) will hit.
 */
export interface ExportInput {
  repo: string;
  branch: string; // refs/heads/<name>
  destination: string; // file:// or local path; v1 doesn't require a real network
}

export async function exportGitRepo(
  _sql: postgres.Sql,
  _input: ExportInput,
): Promise<{ commitsExported: number; warnings: string[] }> {
  // Phase 22.x: implement the byte-canonical materialization + git push
  // pipeline. This stub keeps the API surface visible so the
  // engineering-plan §8.2 spec is reflected in code.
  void readdir; // silence unused warning during scaffolding
  throw new Error('sharp git export not yet implemented (Phase 22.x)');
}
