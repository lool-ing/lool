// Authored for lool. Not ported from upstream.
//
// Starts the public app demo, the whole app built with
// vite.app-demo.config.ts; hooks.client.ts calls this before the app
// starts. Loads the recording next to the page, puts the replay in place of
// the server, sets the screens' clock to the recorded day's, and mounts the
// demo bar.

import { mount } from 'svelte';
import { resolve } from '$app/paths';
import { installReplay, type DemoRecording } from './replay.ts';
import DemoBar from './DemoBar.svelte';

export async function startDemo(): Promise<void> {
  // A reload of a screen comes back from docs/404.html with the screen in
  // ?to=; put it back before the router reads the address.
  const to = new URLSearchParams(location.search).get('to');
  if (to?.startsWith('/')) history.replaceState(null, '', resolve('/') + to.slice(1));
  const rec = (await (await fetch(`${resolve('/')}recording.json`)).json()) as DemoRecording;
  const replay = installReplay(rec);
  // The zero-miss check reads this.
  (window as unknown as { demoReplay: typeof replay }).demoReplay = replay;
  installClock(() => replay.atMs);
  mount(DemoBar, { target: document.body, props: { replay, total: rec.steps.length - 1 } });
}

/** "Now" for the screens (running times, the clock in the header) is the
 * recorded day's: the shown step's time, running on from when it came. */
function installClock(stepMs: () => number): void {
  const Real = Date;
  let base = stepMs();
  let since = Real.now();
  const now = (): number => {
    if (stepMs() !== base) {
      base = stepMs();
      since = Real.now();
    }
    return base + Real.now() - since;
  };
  class DemoDate extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(now());
      else super(...(args as [number]));
    }
    static override now(): number {
      return now();
    }
  }
  globalThis.Date = DemoDate as DateConstructor;
}
