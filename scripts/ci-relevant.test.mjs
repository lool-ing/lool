// Authored for lool. Not ported from upstream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const script = new URL('./ci-relevant.mjs', import.meta.url).pathname;
const run = (files) => execFileSync('node', [script], { input: files }).toString();
const out = (code, e2e) => `code=${code}\ne2e=${e2e}\n`;
const ALL = out(true, true);
const NONE = out(false, false);

test('docs and README only: nothing runs', () => {
  assert.equal(run('docs/x.md\nREADME.md\nAGENTS.md\n'), NONE);
});
test('lockfile: everything runs', () => assert.equal(run('pnpm-lock.yaml\n'), ALL));
test('workflow file: everything runs', () => assert.equal(run('.github/workflows/x.yml\n'), ALL));
test('root tsconfig variant: everything runs', () =>
  assert.equal(run('tsconfig.base.json\n'), ALL));
test('nested tsconfig is not root', () => assert.equal(run('docs/tsconfig.json\n'), NONE));
test('web source: code and e2e', () => assert.equal(run('apps/web/src/x.ts\n'), out(true, true)));
test('rule matrix: code only', () => assert.equal(run('docs/compliance/x.md\n'), out(true, false)));
test('ADR: code only', () => assert.equal(run('docs/decisions/0001-x.md\n'), out(true, false)));
test('draw source: code and e2e', () => assert.equal(run('apps/edge/src/draw/x.ts\n'), ALL));
test('verify/lean: nothing runs', () => assert.equal(run('verify/lean/x.lean\n'), NONE));
test('empty input: nothing runs', () => assert.equal(run(''), NONE));
test('unparseable names run everything', () => {
  assert.equal(run('docs/a\tb.md\n'), ALL);
  assert.equal(run('"docs/\\303\\245.md"\n'), ALL);
});
test('a root file not listed anywhere runs everything', () => assert.equal(run('.npmrc\n'), ALL));
test('a new top-level folder runs everything', () => assert.equal(run('tools/x.mjs\n'), ALL));
test('licence and hook config only: nothing runs', () =>
  assert.equal(run('LICENSE\nlefthook.yml\ncommitlint.config.cjs\n'), NONE));
test('one root hit among docs runs everything', () =>
  assert.equal(run('docs/x.md\npackage.json\n'), ALL));
