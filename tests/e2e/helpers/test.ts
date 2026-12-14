// tests/e2e/helpers/test.ts
// Authored for lool. Not ported from upstream.
//
// The suite's `test`: specs import from here, not from '@playwright/test'.
// A test fails on a console.error, an uncaught page error, or a request to
// the app's own origin that fails or answers 4xx/5xx, in any page of its
// browser context (popups too). A test that provokes an error on purpose
// names it, and only it, in one RegExp (`|` between alternatives; an
// array would read as Playwright's [value, options] pair):
// `test.use({ expectedErrors: /^GET \S+\/api\/competitions → 503$/ })`.

import { test as base, expect } from '@playwright/test';

export * from '@playwright/test';

/** Noise any test may make; each entry says why it is not a fault. */
const NOISE: RegExp[] = [
  // The browser's echo of a failed request: the network check below judges
  // those, for the app's own origin only.
  /^console\.error: Failed to load resource/,
  // A request cut off by a navigation, a reload or an AbortController.
  /failed: net::ERR_ABORTED$/,
  // Optional things a screen asks for and does without: the mascot image
  // beside the database, the prize-giving's music, a liveresultat link.
  /^GET \S+\/api\/maskot → 404$/,
  /^HEAD \S+\/prize\/\w+\.mp3 → 404$/,
  /^GET \S+\/liveresultat\/event → 404$/,
  // shortcut: opening the wizard (/competition/_new) makes the layout post
  // `_new` as the active competition, and its 404 goes unhandled (issue
  // #18); remove these two when that is fixed.
  /^POST \S+\/api\/sessions\/active-competition → 404$/,
  /^pageerror: HTTP 404 on POST \/api\/sessions\/active-competition$/,
];

export const test = base.extend<{ expectedErrors: RegExp | undefined; failOnErrors: void }>({
  expectedErrors: [undefined, { option: true }],
  failOnErrors: [
    async ({ context, baseURL, expectedErrors }, use) => {
      const origin = new URL(baseURL!).origin;
      const own = (url: string): boolean => url.startsWith(`${origin}/`);
      const errors: string[] = [];
      const note = (e: string): void => {
        if (![...NOISE, expectedErrors].some((p) => p?.test(e))) errors.push(e);
      };
      context.on('console', (m) => {
        if (m.type() === 'error') note(`console.error: ${m.text()}`);
      });
      context.on('weberror', (e) => note(`pageerror: ${e.error().message}`));
      context.on('requestfailed', (r) => {
        if (own(r.url())) note(`${r.method()} ${r.url()} failed: ${r.failure()?.errorText}`);
      });
      context.on('response', (r) => {
        if (own(r.url()) && r.status() >= 400)
          note(`${r.request().method()} ${r.url()} → ${r.status()}`);
      });
      await use();
      expect(errors, 'console errors, page errors and failed requests').toEqual([]);
    },
    { auto: true },
  ],
});
