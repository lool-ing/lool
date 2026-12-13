// Authored for lool. Not ported from upstream.
//
// Every public page says what drives it, once, and links nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

for (const page of ['index', 'gissa', 'start'])
  test(`${page}.html says "Powered by" and shows the logo without a link`, () => {
    const html = readFileSync(new URL(`../public/${page}.html`, import.meta.url), 'utf8');
    assert.equal(
      html.match(/<p class="powered">\s*Powered by\s*<svg[^>]*aria-label="⅃ooL"/g)?.length,
      1
    );
    for (const link of html.match(/<a\b[\s\S]*?<\/a>/g) ?? []) assert.doesNotMatch(link, /ooL/);
  });
