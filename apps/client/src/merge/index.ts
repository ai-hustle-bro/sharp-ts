/**
 * Tier 1 deterministic merge with AST-aware rename propagation.
 *
 * Per docs/whitepaper.md §6.1 + §6.5 and engineering-plan §7.1: walks
 * the per-path triclass between base/A/B and emits a candidate merged
 * tree. v1's strategies:
 *
 *   1. Trivial-merge: only-one-side-modified, both-modified-identical →
 *      take the modified content (or either side).
 *   2. Rename propagation: a top-level symbol renamed in A's tree gets
 *      its references rewritten in B-only files. Closes the canonical
 *      "cross-file rename + new caller using old name" failure mode.
 *   3. Delete-edit dilemma: file deleted in A, edited in B → emit a
 *      Tier 3 dilemma rather than auto-resolve.
 *
 * Out of v1 scope (returns `unhandled` and the lane falls back to the
 * git-merge shim for now): both-sides-modified non-identical content,
 * format vs edit, whitespace vs edit, reorder additions to the same
 * region. These slot into Phase 19 follow-ups.
 */
import {
  detectLanguage,
  detectRenames,
  extractSymbols,
  replaceIdentifierAst,
  type DetectedRename,
} from '../semantic/symbols';

export interface FileEntry {
  path: string;
  content: string;
}

export interface FileSet {
  /** path → content. Symlinks excluded for v1 (rare in the corpus). */
  files: Map<string, string>;
}

export interface MergeResult {
  outcome: 'clean_ok' | 'dilemma' | 'unhandled';
  files?: Map<string, string>;
  /** Set when outcome === 'dilemma'. Stable shape per whitepaper §6.5. */
  dilemma?: DilemmaPayload;
  /** Why the merge engine fell through (when outcome === 'unhandled'). */
  reason?: string;
  /** Any renames the engine detected and propagated; useful for logs. */
  renamesApplied?: DetectedRename[];
}

export interface DilemmaPayload {
  sharp_dilemma: 1;
  kind: 'dilemma';
  reason: string;
  candidates: { id: string; summary: string }[];
  involved_paths: string[];
}

export function setOf(entries: readonly FileEntry[]): FileSet {
  const map = new Map<string, string>();
  for (const e of entries) map.set(e.path, e.content);
  return { files: map };
}

/**
 * Three-way classification per path. Returns the union of paths in any
 * tree, partitioned by which side(s) modified them.
 */
type Classification =
  | { kind: 'unchanged'; content: string }
  | { kind: 'a_only'; content: string }
  | { kind: 'b_only'; content: string }
  | { kind: 'both_same'; content: string }
  | { kind: 'both_different'; a: string; b: string }
  | { kind: 'a_added'; content: string }
  | { kind: 'b_added'; content: string }
  | { kind: 'a_deleted_b_edited'; b: string }
  | { kind: 'b_deleted_a_edited'; a: string }
  | { kind: 'both_deleted' }
  | { kind: 'a_added_b_added_same'; content: string }
  | { kind: 'a_added_b_added_diff'; a: string; b: string };

function classifyPath(path: string, base: FileSet, a: FileSet, b: FileSet): Classification {
  const inB = base.files.has(path);
  const inA = a.files.has(path);
  const inAfter = b.files.has(path);
  const baseC = base.files.get(path);
  const aC = a.files.get(path);
  const bC = b.files.get(path);

  if (inB && inA && inAfter) {
    if (aC === baseC && bC === baseC) return { kind: 'unchanged', content: baseC! };
    if (aC === baseC) return { kind: 'b_only', content: bC! };
    if (bC === baseC) return { kind: 'a_only', content: aC! };
    if (aC === bC) return { kind: 'both_same', content: aC! };
    return { kind: 'both_different', a: aC!, b: bC! };
  }
  if (!inB && inA && inAfter) {
    if (aC === bC) return { kind: 'a_added_b_added_same', content: aC! };
    return { kind: 'a_added_b_added_diff', a: aC!, b: bC! };
  }
  if (!inB && inA) return { kind: 'a_added', content: aC! };
  if (!inB && inAfter) return { kind: 'b_added', content: bC! };
  if (inB && !inA && inAfter) {
    if (bC === baseC) return { kind: 'a_only', content: bC! }; // a deleted, b unchanged → take a's deletion
    return { kind: 'a_deleted_b_edited', b: bC! };
  }
  if (inB && inA && !inAfter) {
    if (aC === baseC) return { kind: 'b_only', content: aC! }; // b deleted, a unchanged → take b's deletion
    return { kind: 'b_deleted_a_edited', a: aC! };
  }
  if (inB && !inA && !inAfter) return { kind: 'both_deleted' };
  // unreachable
  throw new Error(`unreachable classify for ${path}`);
}

/** Enumerate top-level renames in A relative to base, joined across files. */
async function detectRenamesAcrossTrees(base: FileSet, a: FileSet): Promise<DetectedRename[]> {
  const all: DetectedRename[] = [];
  const seen = new Set<string>();
  for (const [path, baseContent] of base.files) {
    if (!detectLanguage(path)) continue;
    if (!a.files.has(path)) continue;
    const aContent = a.files.get(path)!;
    if (aContent === baseContent) continue;
    const beforeSyms = await extractSymbols(path, baseContent);
    const afterSyms = await extractSymbols(path, aContent);
    for (const r of detectRenames(beforeSyms, afterSyms)) {
      const key = `${r.kind}:${r.oldName}->${r.newName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(r);
    }
  }
  return all;
}

export async function tier1Merge(base: FileSet, a: FileSet, b: FileSet): Promise<MergeResult> {
  const result = new Map<string, string>();
  const allPaths = new Set<string>([...base.files.keys(), ...a.files.keys(), ...b.files.keys()]);

  // Detect renames in A vs base; these will drive propagation into B-only files.
  const renames = await detectRenamesAcrossTrees(base, a);
  const renamesApplied: DetectedRename[] = [];
  const dilemmaPaths: string[] = [];
  let unhandled: string | undefined;

  for (const path of allPaths) {
    const c = classifyPath(path, base, a, b);
    switch (c.kind) {
      case 'unchanged':
      case 'a_only':
      case 'b_only':
      case 'both_same':
        result.set(path, c.content);
        break;
      case 'a_added':
        // File A introduced; rename propagation already happened on A's
        // own files, so we take A's content as-is.
        result.set(path, c.content);
        break;
      case 'b_added': {
        // File B introduced. Apply A's rename(s) to it.
        let content = c.content;
        for (const r of renames) {
          const replaced = await replaceIdentifierAst(path, content, r.oldName, r.newName);
          if (replaced.changed) {
            content = replaced.content;
            if (!renamesApplied.some((x) => x.oldName === r.oldName && x.newName === r.newName)) {
              renamesApplied.push(r);
            }
          }
        }
        result.set(path, content);
        break;
      }
      case 'a_added_b_added_same':
        result.set(path, c.content);
        break;
      case 'a_added_b_added_diff':
        unhandled = unhandled ?? `both branches added ${path} with different content`;
        break;
      case 'both_different':
        unhandled = unhandled ?? `both branches modified ${path}`;
        break;
      case 'a_deleted_b_edited':
      case 'b_deleted_a_edited':
        dilemmaPaths.push(path);
        break;
      case 'both_deleted':
        // Both sides agreed to delete; honor it (no entry).
        break;
    }
  }

  if (dilemmaPaths.length > 0) {
    return {
      outcome: 'dilemma',
      dilemma: {
        sharp_dilemma: 1,
        kind: 'dilemma',
        reason: 'delete-then-edit on the same path; correct policy is intent-dependent',
        candidates: [
          { id: 'keep_b_edited', summary: 'keep the edited file from B; ignore A’s deletion' },
          { id: 'apply_a_deletion', summary: 'apply A’s deletion; discard B’s edits' },
        ],
        involved_paths: dilemmaPaths,
      },
      renamesApplied,
    };
  }

  if (unhandled) {
    return { outcome: 'unhandled', reason: unhandled, renamesApplied };
  }

  return { outcome: 'clean_ok', files: result, renamesApplied };
}
