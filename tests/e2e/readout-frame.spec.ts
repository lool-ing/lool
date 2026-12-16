// tests/e2e/readout-frame.spec.ts
// Authored for lool. Not ported from upstream.
//
// Design lab: readout toasts stack without overlap, a card
// read twice is one history row, the missing-starts panel recovers from a
// failed load and counts what it sets, the reader status names its subject.
import { test, expect, type Page } from '@playwright/test';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';
import { prepareReadoutFrame, readoutSubscribed } from './helpers/readout.ts';
import { mockMissingStarts, mockMissingStartsLoadError } from './helpers/missing-starts.ts';

const ANNA = 7_524_126;
const CIA = 1_083_339;
const CODES = [31, 32, 33, 34];

test('the consent and hire-card toasts stack without overlapping', async ({ page, request }) => {
  await prepareReadoutFrame(page, request);
  const a = (await page.getByTestId('consent-confirmation-toast').boundingBox())!;
  const b = (await page.getByTestId('hyrbricka-toast').boundingBox())!;
  const apart = a.y + a.height <= b.y || b.y + b.height <= a.y;
  expect(apart, `consent ${JSON.stringify(a)} hire ${JSON.stringify(b)}`).toBe(true);
  for (const box of [a, b]) {
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  }
  await expect(page.getByRole('button', { name: 'Senare' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Markera återlämnad' })).toBeVisible();
});

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// A laptop shows the history beside the read: the two prompts cover neither.
// A phone stacks everything, and the prompts stay in view at the bottom.
for (const [width, height] of [
  [1366, 768],
  [390, 844],
] as const) {
  test(`the consent and hire-card prompts leave the read and its history clear at ${width}×${height}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height });
    await prepareReadoutFrame(page, request);
    const prompts = [
      page.getByTestId('consent-confirmation-toast'),
      page.getByTestId('hyrbricka-toast'),
    ];
    for (const p of prompts) await expect(p).toBeInViewport({ ratio: 1 });
    if (width < 1024) return;
    const covered = [page.getByTestId('history-list'), page.getByTestId('latest-read')];
    for (const p of prompts) {
      const pb = (await p.boundingBox())!;
      for (const c of covered) expect(overlaps(pb, (await c.boundingBox())!)).toBe(false);
    }
  });
}

// Stacked on a laptop or tablet the prompts dock at the bottom edge, a line
// each: they cover nothing of the read, and the read never moves.
for (const [width, height, scale] of [
  [1117, 625, 1.25],
  [683, 490, 1],
  [683, 384, 1],
] as const) {
  test.describe(`docked prompts at ${width}×${height}`, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor: scale });

    /** Card, name and the meta line (class, club, start, card) wholly in view, none under the dock. */
    async function readIsClear(page: Page): Promise<void> {
      const content = page.locator('.content');
      const at = await content.evaluate((c) => c.scrollTop);
      await content.evaluate((c) => (c.scrollTop = 0));
      const read = page.getByTestId('latest-read');
      const d = (await page.getByTestId('prompt-dock').boundingBox())!;
      for (const p of [
        read.getByTestId('card-number'),
        read.getByTestId('runner-name'),
        read.locator('.runner-meta'),
      ]) {
        await expect(p).toBeInViewport({ ratio: 1 });
        const b = (await p.boundingBox())!;
        expect(overlaps(b, d), `${JSON.stringify(b)} under the dock`).toBe(false);
      }
      await content.evaluate((c, top) => (c.scrollTop = top), at);
    }

    test('cover nothing of the read, and nothing moves as they come and go', async ({
      page,
      request,
    }) => {
      await prepareReadoutFrame(page, request);
      const dock = page.getByTestId('prompt-dock');
      await expect(dock.getByTestId('hyrbricka-toast')).toBeVisible();
      await expect(dock.getByTestId('consent-confirmation-toast')).toBeVisible();
      await readIsClear(page);
      // The page as prepare left it, scrolled down to the history.
      const read = page.getByTestId('latest-read');
      const parts = [read.getByTestId('card-number'), read.locator('.runner-meta')];
      const before: Box[] = [];
      for (const p of parts) before.push((await p.boundingBox())!);
      // The answered line keeps the hire line's place for 4 s: Senare stays under the mouse.
      const later = page.getByTestId('consent-toast-dismiss');
      const at = (await later.boundingBox())!;
      await page.getByTestId('hyrbricka-dismiss').click();
      const answered = page.getByTestId('prompt-answered');
      await expect(answered).toHaveText(/Ignorerad/);
      await expect(answered.locator('svg'), 'a check only for what was done').toHaveCount(0);
      const shown = await page.evaluate(() => performance.now());
      expect((await later.boundingBox())!.y).toBeCloseTo(at.y, 0);
      await expect(answered).toHaveCount(0, { timeout: 6000 });
      expect((await page.evaluate(() => performance.now())) - shown).toBeGreaterThan(3000);
      expect((await later.boundingBox())!.y).toBeCloseTo(at.y, 0);
      await later.click();
      await expect(dock).toHaveCount(0);
      for (const [i, p] of parts.entries()) {
        expect((await p.boundingBox())!.y, 'the read did not move').toBeCloseTo(before[i]!.y, 0);
      }
    });

    test('a long note and contact still leave the read clear', async ({ page, request }) => {
      await prepareReadoutFrame(page, request, {
        contact_name: 'Hyr Hyrsson-Långnamnsdotter af Skogsbrynet',
        note: 'Lämnas i kassan efter loppet. '.repeat(20),
      });
      await expect(page.getByTestId('prompt-dock').getByTestId('hyrbricka-toast')).toBeVisible();
      await readIsClear(page);
    });

    test('a control reached with Tab is not under the dock', async ({ page, request }) => {
      await prepareReadoutFrame(page, request);
      await expect(page.getByTestId('prompt-dock')).toBeVisible();
      await page.getByTestId('latest-read').locator('button').first().focus();
      for (let i = 0; i < 15; i++) {
        const under = await page.evaluate(() => {
          const f = document.activeElement;
          if (!f || f.closest('[data-testid=prompt-dock]')) return null;
          const r = f.getBoundingClientRect();
          const on = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return on?.closest('[data-testid=prompt-dock]') ? (f.textContent ?? '').trim() : null;
        });
        expect(under, 'a focused control under the dock').toBeNull();
        await page.keyboard.press('Tab');
      }
      // A control already in the window but under the dock is lifted clear too.
      const print = page.getByTestId('history-group-toggle').first();
      const content = page.locator('.content');
      const dockTop = (await page.getByTestId('prompt-dock').boundingBox())!.y;
      const p = (await print.boundingBox())!;
      await content.evaluate((c, by) => (c.scrollTop += by), p.y - dockTop - 8);
      expect(
        overlaps(
          (await print.boundingBox())!,
          (await page.getByTestId('prompt-dock').boundingBox())!
        )
      ).toBe(true);
      await print.focus();
      expect(
        overlaps(
          (await print.boundingBox())!,
          (await page.getByTestId('prompt-dock').boundingBox())!
        )
      ).toBe(false);
      // Focus in the dock itself leaves the page where it is.
      const top = await content.evaluate((c) => c.scrollTop);
      await page.getByTestId('hyrbricka-dismiss').focus();
      expect(await content.evaluate((c) => c.scrollTop)).toBe(top);
    });
  });
}

const competitionOf = (page: Page): string => new URL(page.url()).pathname.split('/')[2]!;

test.describe('docked prompts as answers and reads come', () => {
  test.use({ viewport: { width: 1117, height: 625 } });

  test("a new prompt takes an answered line's place: the other prompt stays still", async ({
    page,
    request,
  }) => {
    await prepareReadoutFrame(page, request);
    const ignore = page.getByTestId('hyrbricka-dismiss');
    const at = (await ignore.boundingBox())!.y;
    // Consent answered first: the hire line above does not drop into its place.
    await page.getByTestId('consent-toast-dismiss').click();
    await expect(page.getByTestId('prompt-answered')).toBeVisible();
    expect((await ignore.boundingBox())!.y).toBeCloseTo(at, 0);
    // Anna's consent prompt waited behind Cia's; her next read raises it.
    await simulateRead(request, competitionOf(page), ANNA, [31, 32, 33, 34], { start: 12 * 3600 });
    await expect(page.getByTestId('consent-confirmation-toast')).toContainText('Anna');
    // At once, well inside the answered line's 4 s.
    expect(await page.getByTestId('prompt-answered').count()).toBe(0);
    expect((await ignore.boundingBox())!.y).toBeCloseTo(at, 0);
  });

  test('a late answer to a return leaves the next hired card open', async ({ page, request }) => {
    const { competitionId: id } = await seedCompetition(request, { controls: 4 });
    const classes = (await (
      await request.get(`${BASE}/api/competitions/${id}/classes`)
    ).json()) as {
      classes: Array<{ id: string }>;
    };
    for (const card of [88_001, 88_002]) {
      const made = await request.post(`${BASE}/api/competitors`, {
        data: {
          competition_id: id,
          name: `Hyr ${card}`,
          class_id: classes.classes[0]!.id,
          card_number: card,
          consent: true,
          hired_card: true,
          hired_contact: { name: null, phone: '0701234567', email: null, note: null },
        },
      });
      expect(made.status(), await made.text()).toBe(201);
    }
    // The server sends its readout event before it answers the return.
    await page.route('**/hired-cards/88001/return', async (route) => {
      const res = await route.fetch();
      await new Promise((r) => setTimeout(r, 1500));
      await route.fulfill({ response: res });
    });
    const subscribed = readoutSubscribed(page);
    await page.goto(`/competition/${id}/readout`);
    await subscribed;
    const card = page.getByTestId('hyrbricka-toast').getByTestId('hyrbricka-card');
    await simulateRead(request, id, 88_001, [31, 32, 33, 34]);
    await expect(card).toContainText('88001');
    await page.getByTestId('hyrbricka-return').click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('toast'), 'closed by the event, not the answer').toHaveCount(0);
    await simulateRead(request, id, 88_002, [31, 32, 33, 34]);
    await expect(card).toContainText('88002');
    await expect(page.getByTestId('toast')).toContainText('Brickan markerad som återlämnad');
    await expect(card).toContainText('88002');
  });

  test('Tab reaches the dock right after the read', async ({ page, request }) => {
    await prepareReadoutFrame(page, request);
    await page.getByTestId('print-btn').focus();
    let after = '';
    for (let i = 0; i < 10 && !after; i++) {
      await page.keyboard.press('Tab');
      after = await page.evaluate(() => {
        const f = document.activeElement;
        if (!f || f.closest('[data-testid=latest-read]')) return '';
        return f.closest('[data-testid=prompt-dock]') ? 'dock' : (f.textContent ?? '?').trim();
      });
    }
    expect(after).toBe('dock');
  });

  test('contact details in the bar are text, not small links', async ({ page, request }) => {
    await prepareReadoutFrame(page, request, { contact_phone: '' });
    const dock = page.getByTestId('prompt-dock');
    await expect(dock.getByTestId('hyrbricka-contact-email')).toHaveText('hyr@example.test');
    await expect(dock.locator('a')).toHaveCount(0);
  });
});

test.describe('docked prompts at 683×384, focus and errors', () => {
  test.use({ viewport: { width: 683, height: 384 } });

  test('a control focused from the keyboard stays clear when a prompt comes', async ({
    page,
    request,
  }) => {
    await prepareReadoutFrame(page, request);
    await page.getByTestId('hyrbricka-dismiss').click();
    await page.getByTestId('consent-toast-dismiss').click();
    await expect(page.getByTestId('prompt-dock')).toHaveCount(0);
    // The print button stays the same element and in the same place when Anna is read again.
    const toggle = page.getByTestId('print-btn');
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await toggle.evaluate((e) => e.matches(':focus-visible'))).toBe(true);
    // Its bottom edge at 380 of 384: where the dock will be.
    const b = (await toggle.boundingBox())!;
    await page.locator('.content').evaluate((c, by) => (c.scrollTop += by), b.y + b.height - 380);
    await simulateRead(request, competitionOf(page), ANNA, [31, 32, 33, 34], { start: 12 * 3600 });
    const dock = page.getByTestId('prompt-dock');
    await expect(dock.getByTestId('consent-confirmation-toast')).toBeVisible();
    expect(await toggle.evaluate((e) => e === document.activeElement)).toBe(true);
    await expect
      .poll(async () => overlaps((await toggle.boundingBox())!, (await dock.boundingBox())!))
      .toBe(false);
  });

  test('a failed consent answer shows its error, also under three lines of text', async ({
    page,
    request,
  }) => {
    await page.route('**/api/competitions/*/competitors', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { competitors: Array<{ name: string }> };
      for (const c of body.competitors) {
        if (c.name === 'Cia Carlsson')
          c.name = 'Cia Carlsson-Långnamnsdotter af Skogsbrynet och Ängen';
      }
      await route.fulfill({ response: res, json: body });
    });
    await prepareReadoutFrame(page, request);
    await page.route('**/api/competitors/*', (route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill({ status: 500, json: { error: 'boom' } })
        : route.fallback()
    );
    await page.getByTestId('consent-toast-confirm').click();
    const err = page.getByTestId('consent-toast-error');
    await expect(err).toHaveRole('alert');
    const seen = await err.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + 4, r.top + r.height / 2);
      return at !== null && e.contains(at);
    });
    expect(seen, 'the error is on screen, not clipped').toBe(true);
  });
});

// The operator may have scrolled down to the receipt when a prompt arrives.
test('a history row reached with Tab is not under the prompts in the rail', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await prepareReadoutFrame(page, request);
  const content = page.locator('.content');
  await content.evaluate((c) => (c.scrollTop = c.scrollHeight));
  await page.getByTestId('hyrbricka-return').focus();
  const rail = page.locator('.rail-prompts');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    const f = page.locator(':focus');
    if (await f.evaluate((e) => !!e.closest('.ro-side') && !e.closest('.rail-prompts'))) {
      const b = (await f.boundingBox())!;
      expect(
        overlaps(b, (await rail.boundingBox())!),
        `${JSON.stringify(b)} under the prompts`
      ).toBe(false);
    }
  }
});

test('a prompt that arrives while the page is scrolled down is in view at 1366×768', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { competitionId: id } = await seedCompetition(request, { controls: 4 });
  const subscribed = readoutSubscribed(page);
  await page.goto(`/competition/${id}/readout`);
  await expect(page.getByTestId('readout-view')).toBeVisible();
  await subscribed;
  await simulateRead(request, id, ANNA, CODES);
  await expect(page.getByTestId('card-number').first()).toHaveText(String(ANNA));
  const content = page.locator('.content');
  await content.evaluate((c) => (c.scrollTop = c.scrollHeight));
  expect(await content.evaluate((c) => c.scrollTop)).toBeGreaterThan(200);
  await simulateRead(request, id, CIA, CODES);
  await expect(page.getByTestId('consent-confirmation-toast')).toBeInViewport({ ratio: 1 });
});

test('two notices and the consent toast show at once, without overlapping', async ({
  page,
  request,
}) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 4 });
  await simulateRead(request, id, ANNA, CODES);
  await simulateRead(request, id, CIA, CODES);
  await page.goto(`/competition/${id}/readout`);
  await expect(page.getByTestId('card-number').first()).toHaveText(String(CIA));
  const pinAnna = async () => {
    await page
      .getByTestId('history-row')
      .filter({ hasText: String(ANNA) })
      .click();
    await expect(page.getByText('Du tittar på en äldre avläsning.')).toBeVisible();
  };
  const notices = page.getByTestId('toast').filter({ hasText: 'Ny avläsning' });
  await pinAnna();
  await simulateRead(request, id, CIA, CODES, { start: 11 * 3600 });
  await expect(notices).toHaveCount(1);
  await expect(page.getByTestId('consent-confirmation-toast')).toBeVisible();
  // A second pinned-replaced notice while the first is still up: both stay.
  await pinAnna();
  await simulateRead(request, id, CIA, CODES, { start: 12 * 3600 });
  await expect(notices).toHaveCount(2);
  const boxes = [...(await notices.all()), page.getByTestId('consent-confirmation-toast')];
  const rects = await Promise.all(boxes.map((b) => b.boundingBox()));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]!;
      const b = rects[j]!;
      expect(
        a.y + a.height <= b.y || b.y + b.height <= a.y,
        `${JSON.stringify(a)} overlaps ${JSON.stringify(b)}`
      ).toBe(true);
    }
  }
});

test('a card read twice is one history row, expanding shows both', async ({ page, request }) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 4 });
  await simulateRead(request, id, CIA, CODES);
  await simulateRead(request, id, ANNA, CODES);
  await simulateRead(request, id, ANNA, CODES, { start: 11 * 3600 });
  await page.goto(`/competition/${id}/readout`);
  await expect(page.getByTestId('card-number').first()).toHaveText(String(ANNA));
  const rows = page.getByTestId('history-row');
  await expect(rows).toHaveCount(2);
  const toggle = page.getByTestId('history-group-toggle');
  await expect(toggle).toHaveText(/2 avläsningar/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const anna = rows.filter({ hasText: String(ANNA) });
  await expect(anna).toHaveCount(2);
  const cue = page.getByText('Du tittar på en äldre avläsning.');
  await expect(cue).toHaveCount(0);
  // The earlier read pins (the cue shows); the group stays open around it.
  await anna.nth(1).click();
  await expect(cue).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(anna).toHaveCount(2);
  // The newest read clears the pin.
  await anna.nth(0).click();
  await expect(cue).toHaveCount(0);
});

for (const [what, patch] of [
  ['status', { status: 'MP' }],
  ['runner', { competitor_name: 'Någon Annan' }],
] as const) {
  test(`a re-read with another ${what} for the same card is its own row`, async ({
    page,
    request,
  }) => {
    const { competitionId: id } = await seedCompetition(request, { controls: 4 });
    await simulateRead(request, id, ANNA, CODES);
    await simulateRead(request, id, ANNA, CODES, { start: 11 * 3600 });
    // The newest of the two reads carries another result.
    await page.route('**/api/competitions/*/readout', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { history: Array<Record<string, unknown>> };
      Object.assign(body.history[0]!, patch);
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(`/competition/${id}/readout`);
    await expect(page.getByTestId('history-row')).toHaveCount(2);
    await expect(page.getByTestId('history-group')).toHaveCount(0);
    // A refetch still in flight when the test ends must not fail it.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
}

test('reader status names its subject', async ({ page, request }) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 4 });
  await page.goto(`/competition/${id}/readout`);
  await expect(page.getByTestId('ws-status')).toContainText(
    /Läsare: (Ansluten|Frånkopplad|Söker…)/
  );
  const side = page.locator('.station-card');
  await expect(side).toContainText(/Läsare: (Ansluten|Frånkopplad|Söker…)/);
  await expect(side).not.toContainText('BSM7-USB');
  await expect(side).not.toContainText('/dev/ttyUSB0');
  await expect(side).not.toContainText('38400');
});

test('the clock has no TID caption and the version is not in the sidebar', async ({
  page,
  request,
}) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 4 });
  await page.goto(`/competition/${id}/readout`);
  await expect(page.getByLabel('Klocka', { exact: true })).toBeVisible();
  await expect(page.locator('.topbar')).not.toContainText('TID');
  await expect(page.locator('.sidebar')).not.toContainText('v0.1.0');
});

test.describe('missing starts', () => {
  test('a failed first load shows the error with a retry', async ({ page, request }) => {
    const { competitionId: id } = await seedCompetition(request, { controls: 4 });
    const recover = await mockMissingStartsLoadError(page);
    // The panel loads again when the results arrive: from the page's own
    // load, then from the server's answer to the WebSocket hello. Recover
    // only after that last load, so it is the retry that brings the list.
    let answered = false;
    page.on('websocket', (ws) => {
      if (new URL(ws.url()).pathname !== '/ws') return;
      ws.on('framereceived', (f) => {
        if (String(f.payload).includes('"results_full"')) answered = true;
      });
    });
    const lastLoad = page.waitForRequest((r) => answered && r.url().endsWith('/missing-starts'));
    await page.goto(`/competition/${id}/results`);
    const err = page.getByTestId('missing-starts-error');
    await expect(err).toBeVisible();
    await (await lastLoad).response();
    await expect(err).toBeVisible();
    recover();
    await err.getByRole('button', { name: 'Försök igen' }).click();
    await expect(page.getByTestId('missing-start-row')).toHaveCount(2);
    await expect(err).toHaveCount(0);
  });

  test('Sätt alla carries the count, says Sätter… while busy, then a result line', async ({
    page,
    request,
  }) => {
    const { competitionId: id } = await seedCompetition(request, { controls: 4 });
    const release = await mockMissingStarts(page, true);
    await page.goto(`/competition/${id}/results`);
    const all = page.getByTestId('missing-starts-set-all');
    await expect(all).toHaveText('Sätt alla (2)');
    await expect(page.getByTestId('missing-starts-stats')).toHaveText(
      'median 1:54, medel 2:07 (12 löpare)'
    );
    await all.click();
    await expect(all).toHaveText('Sätter…');
    release();
    await expect(page.getByTestId('missing-starts-done')).toHaveText('2 starttider satta.');
  });
});
