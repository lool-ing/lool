// Authored for lool. Not ported from upstream.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fillPage, listHtml, readDecisions } from './build-site-decisions.mjs';

function decisionsDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'adr-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return dir;
}

const dir = decisionsDir({
  '0001-a.md': '---\nstatus: accepted\n---\n\n# A\n',
  '0002-b.md': '---\nstatus: proposed\n---\n\n# B\n',
  'README.md': '# Index\n',
});
const sv = { '0001': 'Ett', '0002': 'Två' };

test('every ADR in docs/decisions has a Swedish title for the site', () => {
  const real = fileURLToPath(new URL('../docs/decisions', import.meta.url));
  assert.doesNotThrow(() => listHtml(readDecisions(real)));
});

test('lists only the ADRs in the directory, proposals tagged', () => {
  const list = listHtml(readDecisions(dir), sv);
  assert.match(list, /<li id="adr-0001">.*0001-a\.md">Ett<\/a><\/span><\/li>/);
  assert.match(
    list,
    /<li id="adr-0002">.*0002-b\.md">Två<\/a> <span class="tag tag-coming">förslag<\/span>/
  );
  assert.equal((list.match(/<li /g) ?? []).length, 2);
});

test('fails when an ADR has no Swedish title, or a Swedish title no ADR', () => {
  assert.throws(() => listHtml(readDecisions(dir), { '0001': 'Ett' }), /0002-b\.md/);
  assert.throws(() => listHtml(readDecisions(dir), { ...sv, '0003': 'Tre' }), /0003/);
});

test('fills the list and every count, and refuses a link to a missing ADR', () => {
  const decisions = readDecisions(dir);
  const page =
    '<p><span data-adr-count>19</span> beslut</p>\n<!-- adr-list: x -->\nold\n        <!-- /adr-list -->\n';
  const out = fillPage(page, decisions, listHtml(decisions, sv));
  assert.match(out, /<span data-adr-count>2<\/span>/);
  assert.match(
    out,
    /<!-- adr-list: x -->\n {8}<ol class="adrs">[\s\S]*<\/ol>\n {8}<!-- \/adr-list -->/
  );
  assert.doesNotMatch(out, /old/);
  assert.equal(fillPage(out, decisions, listHtml(decisions, sv)), out);
  assert.throws(
    () => fillPage('<a href="x/docs/decisions/0009-gone.md">', decisions),
    /0009-gone\.md/
  );
});
