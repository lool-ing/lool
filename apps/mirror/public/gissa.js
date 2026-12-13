// Authored for lool. Not ported from upstream.
//
// The pre-guess page: pick your name, type a guess, send it. The server
// checks everything again; this page only explains its answers.

import { dress, mascotSrc } from '/site.js';

const $ = (id) => document.getElementById(id);

const MESSAGES = {
  closed: 'Förhandsgissningen är stängd. Lämna din gissning vid disken före start.',
  unknown_competitor: 'Vi hittar inte namnet i anmälningslistan. Lämna din gissning vid disken.',
  bad_guess:
    'Skriv tiden i hela minuter (32) eller minuter och sekunder (32,00 eller 32:00), mellan 1 minut och 4 timmar.',
  rate_limited: 'För många försök just nu. Vänta en minut och försök igen.',
  too_many_changes: 'Gissningen har ändrats för många gånger här. Ändra den vid disken i stället.',
};
const BAD_FIKA = 'Skriv ett heltal mellan 1 och 999.';
const UNREACHABLE =
  'Förhandsgissningen går inte att nå just nu. Försök igen om en stund, eller lämna gissningen vid disken.';

const picked = () => $('form').querySelector('input[name=competitor]:checked');

/** What is asked follows who is picked: a fika guest guesses a count. */
let askingFika = false;
function ask() {
  const fika = picked()?.dataset.fika === '1';
  if (fika === askingFika) return;
  askingFika = fika;
  $('guess').value = '';
  $('guess-label').textContent = fika ? 'Hur många fika hinner du äta?' : 'Din gissade tid';
  $('guess').inputMode = fika ? 'numeric' : 'decimal';
  $('guess').placeholder = fika ? 'till exempel 8' : 'till exempel 32,00';
  $('guess-hint').textContent = fika
    ? 'Du som fikar gissar hur många fika du hinner äta medan de andra springer: pepparkakor, lussebullar, gröt, glögg, mandlar och russin räknas. Fikalistan räknar med lite fantasi och lite auto-fika efter hur fort du brukar springa enligt Eventor. Närmast ditt antal vinner. Skriv ett heltal mellan 1 och 999.'
    : 'Hela minuter (32) eller minuter och sekunder (32,00 eller 32:00). Över en timme: 1,05,00.';
}

const byName = (a, b) => a.localeCompare(b, 'sv');
/** Guesses sent from this page, by competitor, so a family sees theirs. */
const sent = new Map();

function renderList(entrants) {
  const classes = new Map();
  const sorted = [...entrants].sort(
    (a, b) => byName(a.class_name, b.class_name) || byName(a.name, b.name)
  );
  for (const e of sorted) {
    if (!classes.has(e.class_name)) classes.set(e.class_name, []);
    classes.get(e.class_name).push(e);
  }
  const groups = [];
  for (const [className, people] of classes) {
    const group = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = className;
    group.append(legend);
    for (const e of people) {
      const label = document.createElement('label');
      label.className = 'entrant';
      label.dataset.search = `${e.name} ${e.club ?? ''}`.toLowerCase();
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'competitor';
      radio.value = e.competitor_id;
      if (e.fika) radio.dataset.fika = '1';
      const name = document.createElement('span');
      name.textContent = e.name;
      label.append(radio, name);
      if (e.club) {
        const club = document.createElement('small');
        club.textContent = e.club;
        label.append(club);
      }
      group.append(label);
    }
    groups.push(group);
  }
  $('list').replaceChildren(...groups);
}

function filter() {
  const q = $('search').value.trim().toLowerCase();
  for (const group of $('list').children) {
    let any = false;
    for (const label of group.querySelectorAll('label')) {
      label.hidden = !label.dataset.search.includes(q);
      // A name the search hides is never the one sent.
      if (label.hidden) label.querySelector('input').checked = false;
      any ||= !label.hidden;
    }
    group.hidden = !any;
  }
  ask();
}

async function load() {
  let state;
  try {
    state = await (await fetch('/api/state', { cache: 'no-store' })).json();
  } catch {
    dress(null, $('logo'));
    $('status').textContent = UNREACHABLE;
    return;
  }
  const c = state.competition;
  dress(c, $('logo'), () => jul && ($('art').src = mascotSrc()));
  jul = c?.theme === 'jul';
  if (jul) {
    $('art').src = mascotSrc();
    $('art').hidden = false;
  }
  if (!c || !state.entrants || state.stale) {
    $('status').textContent = UNREACHABLE;
    return;
  }
  $('competition').textContent = c.name;
  if (
    c.race_started_at_ms !== null ||
    (c.planned_start_ms !== null && state.server_time_ms >= c.planned_start_ms)
  ) {
    $('status').textContent = MESSAGES.closed;
    return;
  }
  if (state.entrants.length === 0) {
    $('status').textContent =
      'Det finns inga anmälda att välja bland ännu. Lämna din gissning vid disken före start.';
    return;
  }
  renderList(state.entrants);
  $('status').textContent = '';
  $('form').hidden = false;
}

let jul = false;

/** Shows the answer where the thumb is: below the button, scrolled to.
 * A saved guess gets the marzipan pig at Christmas. */
function answer(text, kind = '') {
  const result = $('result');
  result.replaceChildren(text);
  if (kind === 'ok' && jul) {
    const pig = new Image();
    pig.src = '/img/julgris.webp';
    pig.alt = '';
    pig.className = 'pig';
    result.prepend(pig);
  }
  result.className = kind;
  result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function send(ev) {
  ev.preventDefault();
  const who = picked();
  if (!who) return answer('Välj ditt namn i listan först.', 'err');
  const guess = $('guess').value;
  const fika = askingFika;
  // Locked while sending, so the receipt and the reset match what was sent.
  const controls = [...$('form').querySelectorAll('input, button')];
  for (const c of controls) c.disabled = true;
  answer('Skickar …');
  try {
    const res = await fetch('/api/pre-guess', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ competitor_id: who.value, guess }),
    });
    if (res.status === 204) {
      const name = who.parentElement.querySelector('span').textContent;
      // The server took it, so it is m, m:ss or h:mm:ss, with , or . for :.
      const typed = guess.trim().replace(/[.,]/g, ':');
      const time = typed.includes(':') ? typed : `${typed}:00`;
      sent.set(who.value, `${name}: ${askingFika ? `${Number(typed)} fika` : time}`);
      $('sent').replaceChildren(
        ...[...sent.values()].map((line) => {
          const li = document.createElement('li');
          li.textContent = line;
          return li;
        })
      );
      $('sent-box').hidden = false;
      // Ready for the next one in the family.
      who.checked = false;
      $('guess').value = '';
      ask();
      // A fika guest has no card: the desk finds them by name.
      const confirm = fika ? 'Bekräfta den' : 'Bekräfta den med din pinne';
      answer(`Tack, ${name}! Gissningen är sparad. ${confirm} vid disken före start.`, 'ok');
    } else {
      const body = await res.json().catch(() => ({}));
      const message = askingFika && body.error === 'bad_guess' ? BAD_FIKA : MESSAGES[body.error];
      answer(message ?? UNREACHABLE, 'err');
    }
  } catch {
    answer(UNREACHABLE, 'err');
  } finally {
    for (const c of controls) c.disabled = false;
  }
}

$('search').addEventListener('input', filter);
$('list').addEventListener('change', ask);
$('form').addEventListener('submit', send);
load();
