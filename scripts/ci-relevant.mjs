// Authored for lool. Not ported from upstream.
//
// Reads changed file names from stdin (one per line) and prints which CI
// jobs they need: code=true|false, e2e=true|false.
// A file in no list below (lockfile, root config, workflows, scripts, a
// new folder) or a name we cannot interpret turns everything on, so a gap
// runs too much, never too little.
import { readFileSync } from 'node:fs';

const code = [/^(apps|packages|tests)\//, /^docs\/(decisions|compliance)\//];
const e2e = [/^(apps\/web|apps\/edge|packages)\//, /^tests\/e2e\//];
// Files no CI job reads (the Lean proofs run in Docker, not in CI).
const none = [
  /^docs\//,
  /^verify\/lean\//,
  /^(README|AGENTS|CLAUDE)\.md$/,
  /^(LICENSE|lefthook\.yml|commitlint\.config\.cjs)$/,
];
const known = (f) => [code, e2e, none].some((ps) => ps.some((p) => p.test(f)));

const files = readFileSync(0, 'utf8')
  .split('\n')
  .filter((l) => l !== '');
// Control characters and git's quoting (a leading ") mean a name we cannot judge.
const odd = files.some((f) => /[\p{Cc}"]/u.test(f));
const all = odd || files.some((f) => !known(f));
const hit = (patterns) => all || files.some((f) => patterns.some((p) => p.test(f)));

console.log(`code=${hit(code)}\ne2e=${hit(e2e)}`);
