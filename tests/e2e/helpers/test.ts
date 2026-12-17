// tests/e2e/helpers/test.ts
// Authored for lool. Not ported from upstream.
//
// The suite's `test`: specs import from here, not from '@playwright/test'.
// A test fails on a console.error, an uncaught page error, or a request to
// the app's own origin that fails or that the app answers with 4xx/5xx, in
// any page of its browser context (popups too). An answer the test mocks
// itself (route.fulfill) is the test's intent and does not count. A spec
// that provokes a real error on purpose names it, and only it, in one
// RegExp (`|` between alternatives; an array would read as Playwright's
// [value, options] pair):
// `test.use({ expectedErrors: /^POST \S+\/api\/competitors → 409$/ })`.

import { test as base, expect } from '@playwright/test';

export * from '@playwright/test';

/** Noise any test may make; each entry says why it is not a fault. */
const NOISE: RegExp[] = [
  // Echoes of a failed request, which the network check below judges on its
  // own: the browser's line, and the line a screen logs for an API error it
  // handles (userMessage() and the like).
  /^console\.error: Failed to load resource/,
  /^console\.error: .*\bApiError: /,
  // A request cut off by a navigation, a reload or an AbortController.
  /failed: net::ERR_ABORTED$/,
  // Optional things a screen asks for and does without: the mascot image
  // beside the database, the prize-giving's music, a liveresultat link.
  /^GET \S+\/api\/maskot → 404$/,
  /^HEAD \S+\/prize\/\w+\.mp3 → 404$/,
  /^GET \S+\/liveresultat\/event → 404$/,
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
      const answers: Promise<void>[] = [];
      context.on('response', (r) => {
        if (!own(r.url()) || r.status() < 400) return;
        answers.push(
          r
            .serverAddr()
            .then(
              (addr) => addr && '',
              // Not known once the page has closed: count it, and say so.
              () => ' (page closed before its origin was known)'
            )
            .then((why) => {
              // No server address (null): the test's own route.fulfill answered.
              if (why !== null) note(`${r.request().method()} ${r.url()} → ${r.status()}${why}`);
            })
        );
      });
      await use();
      // An answer judged here may arrive while an earlier one is awaited.
      for (let i = 0; i < answers.length; i++) await answers[i];
      expect(errors, 'console errors, page errors and failed requests').toEqual([]);
    },
    { auto: true },
  ],
});
