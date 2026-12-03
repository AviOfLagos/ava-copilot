import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// The evals (docs/twin/evaluation.md): one file that scores every part and compares with baseline.json
export default defineConfig({
  root: resolve(import.meta.dirname, '..'),
  test: {
    include: ['evals/**/*.eval.ts'],
    testTimeout: 120_000,
  },
});
