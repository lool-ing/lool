// Authored for lool. Not ported from upstream.
//
// The start clock: counts down to the planned start by the server's
// clock, beeps at 10 s and 5 to 1 s and long at 0, and keeps counting
// without a network once loaded. The start official carries it 300 m
// out of coverage, so nothing here waits for the server.
//
// The device's wall clock is corrected by the measured offset. It is
// used rather than performance.now(), which stops while a phone sleeps.
// The digits turn exactly on the second; beeps go to the audio clock.

import {
  beepsAt,
  follow,
  formatCountdown,
  formatElapsed,
  measureOffset,
  msToNextChange,
  remainingMs,
  startWhen,
  timeOfDay,
} from '/clock.js';
import { dress } from '/site.js';

const $ = (id) => document.getElementById(id);
const OFFLINE = 'Ingen kontakt med servern. Klockan räknar vidare med den senaste starttiden.';

/** Server minus device clock; null until the first measurement. */
let offset = null;
let start = null;
let clockOffsetMin = null;
let audio = null;
/** Beeps handed to the audio clock, by their time, so they can be taken back. */
const scheduled = new Map();

let syncing = null;
/** One measurement at a time. */
const sync = () => (syncing ??= measure().finally(() => (syncing = null)));

async function measure() {
  try {
    offset = await measureOffset(async () => {
      const res = await fetch('/api/time', { cache: 'no-store' });
      return (await res.json()).server_time_ms;
    });
    $('net').textContent = 'Klockan går efter servern.';
    paint();
  } catch {
    $('net').textContent =
      offset === null
        ? 'Får ingen kontakt med servern. Ladda om sidan där det finns täckning.'
        : OFFLINE;
  }
}

function cancelBeeps() {
  for (const osc of scheduled.values()) {
    try {
      osc.stop();
    } catch {
      // Already played.
    }
  }
  scheduled.clear();
}

function apply(state) {
  const c = state.competition;
  $('competition').textContent = c?.name ?? 'Startklocka';
  dress(c);
  clockOffsetMin = c?.clock_offset_min ?? null;
  const next = c ? (c.race_started_at_ms ?? c.planned_start_ms) : null;
  if (next !== start) cancelBeeps();
  start = next;
  $('plan').textContent = state.stale
    ? 'Starttiden har inte uppdaterats på en stund. En ändring kan ha missats.'
    : '';
  paint();
}

function beep(at, long) {
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const length = long ? 1.0 : 0.15;
  osc.frequency.value = long ? 1320 : 880;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.6, at + 0.01);
  gain.gain.setValueAtTime(0.6, at + length);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length + 0.05);
  osc.connect(gain).connect(audio.destination);
  osc.start(at);
  osc.stop(at + length + 0.1);
  return osc;
}

function show(label, big) {
  if ($('label').textContent !== label) $('label').textContent = label;
  if ($('big').textContent !== big) $('big').textContent = big;
  $('big').classList.toggle('long', big.length > 5);
}

let painting = null;

/** Draws the clock and sets itself to run again exactly when the shown
 * second changes. Called again whenever the start or the offset moves. */
function paint() {
  clearTimeout(painting);
  const now = offset === null ? null : Date.now() + offset;
  $('now').textContent = (now !== null && timeOfDay(now, clockOffsetMin)) || '–';
  let left = null;
  if (now === null) show('Ställer klockan efter servern …', '–:––');
  else if (start === null) show('Starttiden är inte satt ännu', '–:––');
  else {
    left = start - now;
    const when = left > 3_600_000 ? startWhen(start, now, clockOffsetMin) : null;
    if (when) show(`Start ${when.day}`, when.time);
    else if (left > 0) show('Start om', formatCountdown(left));
    else show('Starten har gått', formatElapsed(-left));
  }
  document.body.classList.toggle('final', left !== null && left > 0 && left <= 10_000);
  // The time of day turns on its own second, which a start with
  // milliseconds does not share.
  const wall = now === null ? 250 : 1000 - (((now % 1000) + 1000) % 1000);
  painting = setTimeout(paint, left === null ? wall : Math.min(wall, msToNextChange(left)));
}

/** Hands each beep to the audio clock just before it is due. */
function tick() {
  if (offset === null || start === null || !audio) return;
  const left = remainingMs(Date.now(), offset, start);
  // Each beep goes to the audio clock just before it is due, so a timer
  // that runs late cannot make it late.
  for (const b of beepsAt(start)) {
    const ahead = b.at_ms - (start - left);
    if (ahead > -100 && ahead < 1500 && !scheduled.has(b.at_ms)) {
      scheduled.set(b.at_ms, beep(audio.currentTime + Math.max(0, ahead) / 1000, b.long));
    }
  }
}

async function keepAwake() {
  try {
    await navigator.wakeLock?.request('screen');
  } catch {
    // The screen may still sleep; the countdown does not depend on it.
  }
}

$('sound').addEventListener('click', async () => {
  // Full screen needs the tap itself, before anything is awaited. An
  // iPhone has none; the clock works the same with the address bar.
  try {
    document.documentElement.requestFullscreen?.()?.catch(() => {});
  } catch {
    // Not offered here.
  }
  audio ??= new AudioContext();
  await audio.resume();
  beep(audio.currentTime, false);
  $('sound').hidden = true;
  $('sound-on').hidden = false;
  await keepAwake();
});

follow(
  (state) => {
    apply(state);
    if ($('net').textContent !== 'Klockan går efter servern.') void sync();
  },
  () => ($('net').textContent = OFFLINE)
);
// The browser lets go of the wake lock when the page is hidden.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  void sync();
  if (audio) void keepAwake();
});

/** Light or dark, chosen for where the phone is and kept on it. */
function setMode(mode) {
  document.documentElement.dataset.mode = mode;
  $('mode').textContent = mode === 'light' ? 'Mörkt läge' : 'Ljust läge';
}
let saved = null;
try {
  saved = localStorage.getItem('start-mode');
} catch {
  // A private window keeps no settings; dark it is.
}
setMode(saved === 'light' ? 'light' : 'dark');
$('mode').addEventListener('click', () => {
  const mode = document.documentElement.dataset.mode === 'light' ? 'dark' : 'light';
  setMode(mode);
  try {
    localStorage.setItem('start-mode', mode);
  } catch {
    // Holds until the page reloads.
  }
});

void sync();
setInterval(sync, 60_000);
setInterval(tick, 100);
paint();
