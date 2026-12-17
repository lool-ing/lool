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
const OWN = new Set([path.join('helpers', 'test.ts'), 'global-setup.ts']);
// A value import or re-export, a require, or any dynamic import but a type
// reference: `import type` and `import('@playwright/test').Page` (a type is
// capitalised, a method such as then or catch is not) are fine.
const PW = String.raw`\s*['"]@playwright\/test['"]\s*`;
const DIRECT = new RegExp(
  [
    String.raw`^(import|export)(?!\s+type\b)[^;]*?\bfrom${PW}`,
    String.raw`\brequire\(${PW}\)`,
    String.raw`\bimport\(${PW}\)(?!\.[A-Z])`,
  ].join('|'),
  'm'
);
// Comments go first, as a `;` in one would end an import early; strings
// stay, as '**/api/**' in one is not a comment.
const code = (text) =>
  text.replace(
    /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    (m, string) => string ?? ''
  );
// What Playwright loads as a spec or a module of one.
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

test('the check sees every way to take test from @playwright/test', () => {
  for (const direct of [
    "import { test } from '@playwright/test';",
    'import { test, expect } from "@playwright/test";',
    "import {\n  test,\n  type Page,\n} from\n  '@playwright/test';",
    "export { test, expect } from '@playwright/test';",
    "const { test } = require('@playwright/test');",
    "const { test } = await import('@playwright/test');",
    "import('@playwright/test').then(({ test }) => test('x', () => {}));",
    "const [{ test }] = await Promise.all([import('@playwright/test'), import('./a.js')]);",
    "const { test } = await import('@playwright/test').catch(report);",
    "const { test } = await import('@playwright/test').finally(done);",
    'import {\n  test, // the fixture; not ours\n  expect,\n} from "@playwright/test";',
    "const p = '**/api/eventor/events/**';\nconst { test } = require('@playwright/test');\n/** A doc. */",
  ])
    assert.match(code(direct), DIRECT);
  for (const fine of [
    "import type { Page } from '@playwright/test';",
    "import { test } from './helpers/test.ts';\nconst r: import('@playwright/test').Request = x;",
  ])
    assert.doesNotMatch(code(fine), DIRECT);
});

test('e2e specs and helpers take test and expect from the shared fixture', () => {
  const direct = readdirSync(E2E, { recursive: true, encoding: 'utf8' })
    .filter((f) => SOURCE.test(f) && !OWN.has(f))
    .filter((f) => DIRECT.test(code(readFileSync(path.join(E2E, f), 'utf8'))));
  assert.deepEqual(direct, [], 'import from ./helpers/test.ts instead');
});
