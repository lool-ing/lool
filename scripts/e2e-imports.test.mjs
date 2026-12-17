// Authored for lool. Not ported from upstream.
//
// Every e2e spec and helper takes `test` and `expect` from
// tests/e2e/helpers/test.ts, whose fixture fails a test on console errors
// and failed requests (VERIFICATION.md). One that imports them from
// '@playwright/test' skips those checks, and nothing else would notice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const E2E = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/e2e');
// The fixture itself, and the setup that runs before any test.
const OWN = new Set(['helpers/test.ts', 'global-setup.ts']);
// A value import; `import type` and inline type references are fine.
const DIRECT = /^import(?!\s+type\b)[^;]*from '@playwright\/test'/m;

test('e2e specs and helpers take test and expect from the shared fixture', () => {
  const direct = readdirSync(E2E, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !OWN.has(f))
    .filter((f) => DIRECT.test(readFileSync(path.join(E2E, f), 'utf8')));
  assert.deepEqual(direct, [], 'import from ./helpers/test.ts instead');
});
