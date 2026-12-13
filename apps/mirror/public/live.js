// Authored for lool. Not ported from upstream.
//
// The live page: a tab per class with runners by deviation from their
// guess, those still out, a tab for the organisers list (the furthest in
// each class that counts it, under the competition's label), and a fika tab. It follows /api/stream; the
// tab is kept in the address so reload and back return to it.

import { HIDDEN_NOTE, organiserList, organisersProvisional, podium, revealed } from '/board.js';
import {
  follow,
  formatCountdown,
  formatDeviation,
  formatElapsed,
  measureOffset,
  startWhen,
} from '/clock.js';
import { dress, mascotSrc } from '/site.js';

const $ = (id) => document.getElementById(id);

// Published lists use SOFT's status names (ADR-0008), as softStatus() and
// SOFT_STATUS_SV in packages/shared-types/src/resultStatus.ts.
const STATUS = {
  OK: 'Godkänd',
  MP: 'Ej godkänd',
  DNF: 'Ej godkänd',
  MAX: 'Ej godkänd',
  DQ: 'Diskad',
  DNS: 'Ej start',
  PEND: 'Ej utläst',
  CANCEL: 'Återbud',
};
const FIKA = {
  pepparkaka: 'Pepparkakor',
  grot: 'Gröt',
  glogg: 'Glögg',
  mandlar_russin: 'Mandlar och russin',
  lussebulle: 'Lussebulle',
};

let state = null;
let connected = true;
let offset = 0;
const serverNow = () => Date.now() + offset;

/** `el('li', { class: 'row' }, 'text', child)`: text always goes in as text. */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}

const who = (r) =>
  el('span', { class: 'who' }, el('b', {}, r.name), r.club ? el('small', {}, r.club) : null);
const guess = (r) => (r.guess_ms === null ? null : `gissade ${formatElapsed(r.guess_ms)}`);

function finishedRow(r, worstLabel) {
  const badges = [];
  if (r.winner) badges.push(el('span', { class: 'badge win' }, 'Närmast'));
  if (r.worst) badges.push(el('span', { class: 'badge worst' }, worstLabel));
  const facts = [guess(r), r.time_ms === null ? null : `sprang ${formatElapsed(r.time_ms)}`]
    .filter(Boolean)
    .join(' · ');
  return el(
    'li',
    { class: `row${r.winner ? ' winner' : ''}${r.worst ? ' worst' : ''}` },
    el('span', { class: 'place' }, r.place === null ? '–' : String(r.place)),
    el('span', { class: 'main' }, who(r), el('span', { class: 'facts' }, facts), ...badges),
    el('span', { class: 'dev' }, r.deviation_s === null ? '' : formatDeviation(r.deviation_s))
  );
}

function outRow(r) {
  let when = '';
  let due = false;
  if (r.expected_finish_ms !== null) {
    const left = r.expected_finish_ms - serverNow();
    due = left <= 0;
    when = due ? 'Borde vara i mål' : `i mål om ca ${Math.ceil(left / 60_000)} min`;
  }
  return el(
    'li',
    { class: 'row' },
    el('span', { class: 'place' }, ''),
    el('span', { class: 'main' }, who(r), el('span', { class: 'facts' }, guess(r))),
    el('span', { class: due ? 'when due' : 'when' }, when)
  );
}

/** Before the prize-giving: a name, nothing else. */
const nameRow = (r) =>
  el(
    'li',
    { class: 'row' },
    el('span', { class: 'place' }, ''),
    el('span', { class: 'main' }, who(r))
  );

/** Before the prize-giving: a plain result list, place and time. */
const timeRow = (r) =>
  el(
    'li',
    { class: 'row' },
    el('span', { class: 'place' }, r.time_place == null ? '' : String(r.time_place)),
    el(
      'span',
      { class: 'main' },
      who(r),
      el('span', { class: 'facts' }, r.time_ms === null ? '' : `sprang ${formatElapsed(r.time_ms)}`)
    )
  );

/** A Christmas picture; the words next to it say what it shows. */
const art = (name, cls) => el('img', { class: cls, src: `/img/${name}.webp`, alt: '' });
const mascot = (cls) => el('img', { class: cls, src: mascotSrc(), alt: '' });

/** The closest and the furthest guess, large, above the list. */
function podiumBlock(c, worstLabel, jul) {
  const p = podium(c);
  if (!p) return null;
  // Both depend on this class alone.
  const now = p.provisional ? ' just nu' : '';
  // A tie names everyone in it.
  const pod = (kind, what, rows) =>
    el(
      'p',
      { class: `pod ${kind}` },
      jul ? art(kind === 'win' ? 'vinnare' : 'vilse', 'pod-art') : null,
      el('span', { class: 'pod-what' }, what),
      el('b', { class: 'pod-name' }, rows.map((r) => r.name).join(' och ')),
      el(
        'span',
        { class: 'pod-dev' },
        `${[...new Set(rows.map((r) => formatDeviation(r.deviation_s)))].join(' / ')} från gissningen`
      )
    );
  return el(
    'div',
    { class: 'podium' },
    p.winners.length > 0 ? pod('win', `Närmast${now}`, p.winners) : null,
    p.worst.length > 0 ? pod('worst', `${worstLabel}${now}`, p.worst) : null
  );
}

function classPanel(c, results) {
  const started = results.race_started_at_ms !== null;
  const jul = results.theme === 'jul';
  const parts = [el('h2', {}, c.name)];
  const open = revealed(results);
  if (!started && jul) parts.push(mascot('warmup'));
  if (!started && open)
    parts.push(el('p', { class: 'note' }, 'Gissningarna visas när starten har gått.'));
  if (!open) parts.push(el('p', { class: 'note' }, HIDDEN_NOTE));
  const top = open ? podiumBlock(c, results.worst_label, jul) : null;
  if (top) parts.push(top);
  if (c.finished.length > 0) {
    parts.push(
      el('h3', {}, open ? 'I mål' : 'Snabbast hittills'),
      el(
        'ol',
        { class: 'rows' },
        ...c.finished.map((r) => (open ? finishedRow(r, results.worst_label) : timeRow(r)))
      )
    );
  }
  if (c.out.length > 0) {
    parts.push(
      el('h3', {}, started ? 'Kvar i skogen' : 'Anmälda'),
      el('ul', { class: 'rows' }, ...c.out.map(open ? outRow : nameRow))
    );
  }
  if (c.other.length > 0) {
    parts.push(
      el('h3', {}, 'Utan placering'),
      el(
        'ul',
        { class: 'rows' },
        ...c.other.map((r) =>
          el(
            'li',
            { class: 'row' },
            el('span', { class: 'place' }, ''),
            el('span', { class: 'main' }, who(r)),
            el('span', { class: 'when' }, STATUS[r.status] ?? r.status)
          )
        )
      )
    );
  }
  return parts;
}

/** Furthest from their guess over every class that counts it: the marked
 * ones large, then the whole list. Provisional while runners are out. */
function organiserPanel(results) {
  const list = organiserList(results.organisers);
  const now = organisersProvisional(results.classes) ? ' just nu' : '';
  const row = (o) =>
    el(
      'li',
      { class: `row${o.marked ? ' worst' : ''}` },
      el('span', { class: 'place' }, ''),
      el(
        'span',
        { class: 'main' },
        who(o),
        el(
          'span',
          { class: 'facts' },
          `${o.class_name} · gissade ${formatElapsed(o.guess_ms)} · sprang ${formatElapsed(o.time_ms)}`
        ),
        // Said in words too, not by colour alone.
        o.marked ? el('span', { class: 'badge worst' }, results.worst_label) : null
      ),
      el('span', { class: 'dev' }, formatDeviation(o.deviation_s))
    );
  return [
    el('h2', {}, results.worst_label),
    el('p', { class: 'note' }, 'Längst ifrån sin gissning i varje klass som räknas.'),
    el(
      'div',
      { class: 'podium' },
      el(
        'p',
        { class: 'pod worst' },
        results.theme === 'jul' ? art('vilse', 'pod-art') : null,
        el('span', { class: 'pod-what' }, `${results.worst_label}${now}`),
        el(
          'b',
          { class: 'pod-name' },
          list.marked.map((o) => `${o.name} (${o.class_name})`).join(' och ')
        ),
        el(
          'span',
          { class: 'pod-dev' },
          `${[...new Set(list.marked.map((o) => formatDeviation(o.deviation_s)))].join(' / ')} från gissningen`
        )
      )
    ),
    el('ol', { class: 'rows' }, ...[...list.marked, ...list.rest].map(row)),
  ];
}

function fikaPanel(fika, jul) {
  const max = Math.max(1, ...fika.guests.map((g) => g.total));
  const rows = fika.guests.map((g) => {
    // Sizes go through the CSSOM: the content policy refuses style attributes.
    const bar = el('span', { class: 'bar' });
    bar.style.width = `${(100 * g.total) / max}%`;
    for (const item of fika.items) {
      if (g.counts[item] === 0) continue;
      const seg = el('span', { class: `seg ${item}` });
      seg.style.flexGrow = String(g.counts[item]);
      bar.append(seg);
    }
    const had = fika.items.filter((i) => g.counts[i] > 0);
    const detail = had.length
      ? el(
          'span',
          { class: 'items' },
          ...had.map((i) =>
            el(
              'span',
              { class: `item ${i}` },
              el('img', { src: `/img/${i}.webp`, alt: FIKA[i] }),
              String(g.counts[i])
            )
          )
        )
      : el('small', {}, 'Inget än');
    return el(
      'li',
      { class: 'fika-row' },
      el('span', { class: 'who' }, el('b', {}, g.name), detail),
      el('span', { class: 'track' }, bar),
      el('span', { class: 'total' }, String(g.total))
    );
  });
  const legend = el(
    'p',
    { class: 'legend' },
    ...fika.items.map((i) =>
      el('span', { class: `key ${i}` }, el('img', { src: `/img/${i}.webp`, alt: '' }), FIKA[i])
    )
  );
  return [
    el(
      'div',
      { class: 'fika-head' },
      el('h2', {}, 'Fikatavlan'),
      jul ? art('julbock', 'fika-art') : null
    ),
    el(
      'p',
      { class: 'note' },
      'Fikat räknas med lite fantasi och lite auto-fika efter hur fort du brukar springa enligt Eventor.'
    ),
    legend,
    el('ol', { class: 'fika' }, ...rows),
  ];
}

function tabs() {
  const list = [];
  for (const c of state?.results?.classes ?? [])
    if (c.guesses) list.push({ id: `klass-${c.id}`, name: c.name, c });
  if (revealed(state?.results) && organiserList(state?.results?.organisers))
    list.push({ id: 'arrangorer', name: state.results.worst_label });
  if (state?.fika && state.fika.guests.length > 0) list.push({ id: 'fika', name: 'Fika' });
  return list;
}

let shownTabs = '';
let shownPanel = '';

/** Replaces the panel only when it changed, so a reader keeps their place. */
function showPanel(...nodes) {
  const box = el('div', {}, ...nodes);
  if (box.innerHTML === shownPanel) return;
  shownPanel = box.innerHTML;
  $('panel').replaceChildren(...box.childNodes);
}

function render() {
  const all = tabs();
  const want = location.hash.slice(1);
  const current = all.find((t) => t.id === want) ?? all[0];
  // Rebuilt only when they change, so a focused tab keeps its focus.
  const key = JSON.stringify([all.map((t) => [t.id, t.name]), current?.id]);
  if (key !== shownTabs) {
    shownTabs = key;
    $('tabs').replaceChildren(
      ...all.map((t) =>
        el(
          'a',
          t === current ? { href: `#${t.id}`, 'aria-current': 'page' } : { href: `#${t.id}` },
          t.name
        )
      )
    );
  }
  if (current?.id === 'fika') {
    showPanel(...fikaPanel(state.fika, state.competition?.theme === 'jul'));
  } else if (current?.id === 'arrangorer') {
    showPanel(...organiserPanel(state.results));
  } else if (!state?.results) {
    showPanel(el('p', { class: 'note' }, 'Resultaten visas här när tävlingen har kommit igång.'));
  } else if (current) {
    showPanel(...classPanel(current.c, state.results));
  } else {
    showPanel(el('p', { class: 'note' }, 'Inga klasser att visa ännu.'));
  }
  $('stale').textContent = !connected
    ? 'Ingen kontakt med servern just nu. Sidan försöker igen.'
    : state?.stale
      ? 'Sidan har inte fått nya resultat på en stund. Den uppdateras när kontakten är tillbaka.'
      : '';
}

/** Race time once started; before that the day and time of the start,
 * and a countdown in the last hour. */
function tickClock() {
  const c = state?.competition;
  const started = c?.race_started_at_ms ?? null;
  const planned = c?.planned_start_ms ?? null;
  const now = serverNow();
  let label = '';
  let value = '';
  if (started !== null) {
    label = 'Tävlingstid';
    value = formatElapsed(now - started);
  } else if (planned !== null) {
    const when = planned - now > 3_600_000 ? startWhen(planned, now, c.clock_offset_min) : null;
    label = when ? 'Start' : 'Start om';
    value = when ? `${when.day} ${when.time}` : formatCountdown(planned - now);
  }
  $('clock-label').textContent = label;
  $('clock').textContent = value;
  // Shown only when /gissa would show its form: as gissa.js decides.
  $('cta').hidden =
    !c ||
    state.stale ||
    !state.entrants?.length ||
    started !== null ||
    (planned !== null && now >= planned);
}

follow(
  (next) => {
    state = next;
    connected = true;
    $('competition').textContent = state.competition?.name ?? 'Gissa din tid';
    dress(state.competition, $('logo'), render);
    render();
    tickClock();
  },
  () => {
    connected = false;
    render();
  }
);
addEventListener('hashchange', render);

async function sync() {
  try {
    offset = await measureOffset(
      async () => (await (await fetch('/api/time', { cache: 'no-store' })).json()).server_time_ms
    );
  } catch {
    // Keep the last offset; the clock goes on.
  }
}
void sync();
setInterval(sync, 60_000);
setInterval(tickClock, 1_000);
// "Borde vara i mål" turns on by the clock, not by new data.
setInterval(() => state && render(), 15_000);
