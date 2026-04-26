#!/usr/bin/env bun
/**
 * Stock TypeScript validator. Runs `tsc --noEmit` against the merged tree
 * in cwd. Exits 0 iff the tree typechecks.
 *
 * Used by fixtures that set `validator: ts` in meta.yaml. Custom fixtures
 * can write their own `validator.ts` and reference it via a relative path.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

if (!existsSync('tsconfig.json')) {
  writeFileSync(
    'tsconfig.json',
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ESNext',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ['**/*.ts', '**/*.tsx'],
        exclude: ['node_modules', 'dist'],
      },
      null,
      2,
    ),
  );
}

const result = spawnSync('bun', ['--bun', 'tsc', '--noEmit'], {
  stdio: 'inherit',
  env: { ...process.env, NO_COLOR: '1' },
});

process.exit(result.status ?? 1);
