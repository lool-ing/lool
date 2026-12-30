#!/usr/bin/env node
// Authored for lool. Not ported from upstream.
//
// The project site lists the ADRs that exist in docs/decisions, so the list
// and the counts follow main. Writes the list between the adr-list markers
// in docs/under-huven/index.html and every <span data-adr-count> on the
// site. Fails when an ADR has no Swedish title here, a Swedish title has no
// ADR, or a page links to an ADR that does not exist.
// Run: node scripts/build-site-decisions.mjs   (the pages workflow runs it).

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOB = 'https://github.com/lool-ing/lool/blob/main/docs/decisions/';
const PAGES = ['docs/index.html', 'docs/under-huven/index.html'];
const LIST_PAGE = 'docs/under-huven/index.html';

/** The site is Swedish and the ADRs are English: one line per ADR, in Swedish. */
export const SV = {
  '0000': 'Besluten skrivs ner som ADR:er i repot',
  '0001': 'Licenser och kod från andra: AGPL för appen, MIT för paketen, portad kod med källa',
  '0002': 'Lokalt först: servern vid målet äger läsaren och loggen, webbläsarna är gränssnittet',
  '0003': 'Händelseloggen är sanningen',
  '0004': 'Teknikval och hur versioner hålls aktuella',
  '0005': 'Data byts i öppna format och de protokoll klubbarna redan använder',
  '0006':
    'Personuppgifter: rensas efter tävlingen, Eventors löparlista stannar lokalt, ingen brickinnehavare i händelserna',
  '0007': 'Åtkomst i det lokala nätet: operatörsdatorn, inloggningskoder och MeOS-lösenordet',
  '0008': 'Regelboken avgör, och följs i en regelmatris som stoppar bygget',
  '0009': 'En fast tävlingsklocka per tävling',
  '0010': 'Riktiga tävlingsdagar spelas upp som acceptanstest, och deras data stannar privat',
  '0011': 'Enkla, tydliga skärmar: du ser alltid vad som ska hända och vad som hände',
  '0012': 'Ett startval per klass, med tre svar',
  '0013':
    'Vilken start- och måltid som räknas: första giltiga stämpling, alla kandidater sparas, besluten blir händelser',
  '0014':
    'AI-assistenter via MCP: först bara läsa, sedan bara skriva samma händelser som skärmarna',
  '0015': 'Varumärket LooL och organisationen lool-ing',
  '0016': 'Nystart med ren historik',
  '0017': 'Repon: appen i ett repo, SportIdent-biblioteket för sig',
  '0018': 'Var arbetet finns: ärenden för det som ska göras, beslut och regler i repot',
  '0019':
    '"Gissa din tid": en tävlingsform där löparna rankas efter hur nära de kommer sin egen gissning',
  '0020': 'Versioner och releaser: en version för appen, släppt från en tagg',
};

/** ADRs in a directory: number, file name and whether it is still a proposal. */
export function readDecisions(dir) {
  return readdirSync(dir)
    .filter((f) => /^\d{4}-.+\.md$/.test(f))
    .sort()
    .map((file) => {
      const text = readFileSync(path.join(dir, file), 'utf8');
      if (!/^# .+/m.test(text)) throw new Error(`${file}: no title`);
      return { n: file.slice(0, 4), file, proposed: /^status:\s*proposed\s*$/m.test(text) };
    });
}

export function listHtml(decisions, sv = SV) {
  const missing = decisions.filter((d) => !sv[d.n]).map((d) => d.file);
  if (missing.length) throw new Error(`no Swedish title in SV for ${missing.join(', ')}`);
  const orphans = Object.keys(sv).filter((n) => !decisions.some((d) => d.n === n));
  if (orphans.length)
    throw new Error(`Swedish title for ADR ${orphans.join(', ')}, which is not in docs/decisions`);
  const items = decisions.map(
    (d) =>
      `          <li id="adr-${d.n}"><span class="mono">${d.n}</span><span><a hreflang="en" href="${BLOB}${d.file}">${sv[d.n]}</a>${d.proposed ? ' <span class="tag tag-coming">förslag</span>' : ''}</span></li>\n`
  );
  return `        <ol class="adrs">\n${items.join('')}        </ol>\n`;
}

/** The page with the list and counts filled in; throws on a link to an ADR that is not there. */
export function fillPage(html, decisions, list) {
  const files = new Set(decisions.map((d) => d.file));
  const dead = [...html.matchAll(/docs\/decisions\/(\d{4}-[^"#]+\.md)/g)]
    .map((m) => m[1])
    .filter((f) => !files.has(f));
  if (dead.length)
    throw new Error(`links to ADRs that are not in docs/decisions: ${dead.join(', ')}`);
  let out = html.replace(
    /<span data-adr-count>\d*<\/span>/g,
    `<span data-adr-count>${decisions.length}</span>`
  );
  if (list !== undefined) {
    const re = /(<!-- adr-list:[^>]*-->\n)[\s\S]*?(\s*<!-- \/adr-list -->)/;
    if (!re.test(out)) throw new Error('no adr-list markers');
    out = out.replace(re, (_, open, close) => open + list + close.replace(/^\n/, ''));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const decisions = readDecisions(path.join(ROOT, 'docs/decisions'));
    const list = listHtml(decisions);
    for (const page of PAGES) {
      const file = path.join(ROOT, page);
      const html = readFileSync(file, 'utf8');
      const out = fillPage(html, decisions, page === LIST_PAGE ? list : undefined);
      if (out !== html) writeFileSync(file, out);
    }
    console.log(`Site decisions: ${decisions.length} ADRs`);
  } catch (e) {
    console.error(`Site decisions: ${e.message}`);
    process.exit(1);
  }
}
