// tests/e2e/layout.spec.ts
// Authored for lool. Not ported from upstream.
//
// X1/X2 (UI audit 2026-10-09): drawer at ≤1024 px, sidebar reachable at
// 1366×768, readout card not squeezed by the history rail.

import { test, expect, type Locator, type Page } from './helpers/test.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { seedCompetition, simulateRead, useDrawnStarts } from './helpers/seed.ts';
import { pinActive } from './helpers/settings.ts';
import { prepareLottningFull } from './helpers/lottning.ts';
import AxeBuilder from '@axe-core/playwright';

test.describe.configure({ mode: 'serial' });
// The lottning layout tests provoke the edge's refusal of a draw on purpose.
test.use({ expectedErrors: /^POST \S+\/api\/competitions\/[^/]+\/lottning\/[^/]+ → (409|422)$/ });

test('hamburger only at ≤1024 px', async ({ page }) => {
  // 683 px = 1366 px at 200 % zoom
  for (const [width, shown] of [
    [1366, false],
    [1280, false],
    [1025, false],
    [1024, true],
    [820, true],
    [683, true],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('topbar-menu')).toBeVisible({ visible: shown });
  }
});

test('closed drawer takes no Tab stops at 820 px', async ({ page, request }) => {
  // The page needs enough Tab stops of its own: wait for the competition
  // cards, not only the shell (a slow list load left focus on the body).
  await seedCompetition(request, { controls: 3 });
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  await expect(page.getByTestId('topbar-menu')).toBeVisible();
  await expect(page.getByTestId('comp-grid')).toBeVisible({ timeout: 20_000 });
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    const where = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return 'lost';
      if (a.closest('.sidebar-slot')) return 'sidebar';
      if (a.classList.contains('skip-link')) return 'skip-link';
      return a.closest('main') ? 'main' : 'elsewhere';
    });
    // First stop is the skip link, then the page itself; focus is never lost.
    expect(where).toBe(i === 0 ? 'skip-link' : 'main');
  }
});

test('Escape closes the drawer and returns focus to the menu button', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  await page.getByTestId('topbar-menu').click();
  await expect(page.getByTestId('drawer-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('drawer-close')).toHaveCount(0);
  await expect(page.getByTestId('topbar-menu')).toBeFocused();
});

test('choosing a competition in the drawer closes it on the new page', async ({
  page,
  request,
}) => {
  await seedCompetition(request, { controls: 3 });
  const { competitionId: current } = await seedCompetition(request, { controls: 3 });
  // Another worker's seed can change the server's active competition.
  await pinActive(page, current);
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  await page.getByTestId('topbar-menu').click();
  await expect(page.getByTestId('drawer-close')).toBeVisible();
  await page.getByTestId('active-comp-pill').click();
  await page
    .getByTestId('active-comp-panel')
    .getByRole('option')
    .and(page.locator(':not(.current)'))
    .first()
    .click();
  // vite dev compiles the readout route on first visit.
  await expect(page).toHaveURL(/\/competition\/[^/]+\/readout$/, { timeout: 20_000 });
  expect(page.url()).not.toContain(current);
  await expect(page.getByTestId('drawer-close')).toHaveCount(0);
  expect(await page.locator('main').evaluate((m) => (m as HTMLElement).inert)).toBe(false);
});

test('settings reachable in the sidebar at 1366×768', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  const settings = page.locator('.sidebar').getByText('Inställningar', { exact: true });
  await settings.scrollIntoViewIfNeeded();
  await expect(settings).toBeInViewport();
});

for (const width of [1366, 1280, 1180, 1025, 1024, 820, 683]) {
  test(`readout column ≥ 560 px at ${width}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    const { competitionId } = await seedCompetition(request, { controls: 12 });
    await page.goto(`/competition/${competitionId}/readout`);
    await simulateRead(
      request,
      competitionId,
      7_524_126,
      [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]
    );
    const box = await page.getByTestId('latest-read').boundingBox();
    // 683 px leaves 651 px after the 16 px page padding; still ≥ 560.
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(560);
  });
}

// A laptop gives the start list the room the form does not need, up to a
// width where a row still reads in one sweep.
for (const [width, minList] of [
  [1366, 600],
  [1920, 900],
] as const) {
  test(`lottning start list beside the form, ${minList}–960 px at ${width}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
    await useDrawnStarts(request, competitionId);
    await page.goto(`/competition/${competitionId}/lottning`);
    await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
    await expect(page.getByTestId('lottning-draw-btn')).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId('lottning-draw-btn').click();
    await expect(page.getByTestId('lottning-row').first()).toBeVisible();

    const form = (await page.locator('.lottning-form').boundingBox())!;
    const list = (await page.getByTestId('lottning-start-list').boundingBox())!;
    expect(list.x).toBeGreaterThanOrEqual(form.x + form.width);
    expect(list.width).toBeGreaterThanOrEqual(minList);
    expect(list.width).toBeLessThanOrEqual(960);
  });
}

// ADR-0011 rule 1 on a laptop: what Lotta will do, and what it did, show
// beside the button; a focused field never hides under the button row.
test('lottning preview and result beside the button, focus above it at 1366×768', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
  await useDrawnStarts(request, competitionId);
  await page.goto(`/competition/${competitionId}/lottning`);
  await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
  await expect(page.getByTestId('lottning-draw-btn')).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId('lottning-draw-btn').click();
  await expect(page.getByTestId('lottning-row').first()).toBeVisible();
  await page.locator('.content').evaluate((c) => (c.scrollTop = 0));

  await expect(page.getByTestId('lottning-done')).toBeInViewport();
  await expect(page.getByTestId('lottning-preview')).toBeInViewport();

  // Reach the select by keyboard, as a keyboard user does.
  const select = page.getByTestId('lottning-mode-select');
  await select.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(select).toBeFocused();
  const bar = (await page.locator('.draw-btn-row').boundingBox())!;
  const box = (await select.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);

  // A mouse press on a field half under the row leaves it under the pointer.
  const content = page.locator('.content');
  const interval = page.getByTestId('lottning-interval');
  const at = (await interval.boundingBox())!;
  await content.evaluate((c, by) => (c.scrollTop += by), at.y - (bar.y - 12));
  const top = await content.evaluate((c) => c.scrollTop);
  const half = (await interval.boundingBox())!;
  expect(half.y).toBeLessThan(bar.y);
  await page.mouse.click(half.x + 20, half.y + 6);
  await expect(interval).toBeFocused();
  expect(await content.evaluate((c) => c.scrollTop)).toBe(top);
});

// A refusal says why Lotta did nothing and holds the fix "nedan" (below its
// text): it sits at the end of a long form, so the press brings it into view.
async function expectAboveDrawButton(page: Page, el: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const top = await page.locator('.content').evaluate((c) => c.getBoundingClientRect().top);
      const e = (await el.boundingBox())!;
      const bar = (await page.locator('.draw-btn-row').boundingBox())!;
      return e.y >= top && e.y + e.height <= bar.y;
    }, 'whole text between the top bar and the button row')
    .toBe(true);
}
for (const [width, height] of [
  [1366, 768],
  [1117, 625],
  [390, 844],
] as const) {
  test(`lottning refusal shows above the button after the press at ${width}×${height}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height });
    const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
    await useDrawnStarts(request, competitionId);
    await page.goto(`/competition/${competitionId}/lottning`);
    await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
    await expect(page.getByTestId('lottning-class-kind')).toContainText('inte bekräftad', {
      timeout: 20_000,
    });
    // A pursuit needs a confirmed class kind: the edge refuses it.
    await page.getByTestId('lottning-mode-select').selectOption('Pursuit');
    await page.locator('.content').evaluate((c) => (c.scrollTop = 0));
    await page.getByTestId('lottning-draw-btn').click();

    const refusal = page.getByTestId('lottning-refusal');
    await expect(refusal).toContainText('Bekräfta eller ändra den nedan');
    await expectAboveDrawButton(page, refusal.locator('.err'));
    // Its class-kind panel loads after it shows, and text and button both stay
    // clear. (At 390 px the panel's table scrolls sideways to reach the button.)
    await expectAboveDrawButton(page, page.getByTestId('class-kind-confirm'));
    await expectAboveDrawButton(page, refusal.locator('.err'));
  });
}

test('lottning invalid seeding group shows above the button at 1117×625', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1117, height: 625 });
  const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
  await useDrawnStarts(request, competitionId);
  await page.goto(`/competition/${competitionId}/lottning`);
  await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
  await page.getByTestId('lottning-mode-select').selectOption('Seeded');
  await page.getByTestId('lottning-seed-input').first().fill('0');
  await page.locator('.content').evaluate((c) => (c.scrollTop = 0));
  await page.getByTestId('lottning-draw-btn').click();
  const err = page.getByText('Seedningsgruppen ska vara ett heltal');
  await expectAboveDrawButton(page, err);
  // A second press with the same fault puts up a new alert, so it is announced again.
  await err.evaluate((e) => e.setAttribute('data-seen', ''));
  await page.getByTestId('lottning-draw-btn').click();
  await expect(err).not.toHaveAttribute('data-seen');
  // The error stays above the row when the row grows.
  await page.locator('.draw-status').evaluate((e) => {
    const tall = document.createElement('div');
    tall.style.height = '160px';
    e.append(tall);
  });
  await expectAboveDrawButton(page, err);
});

test('lottning shows a failed reload after a draw, even scrolled down', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1117, height: 625 });
  const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
  await useDrawnStarts(request, competitionId);
  await page.goto(`/competition/${competitionId}/lottning`);
  await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
  await expect(page.getByTestId('lottning-draw-btn')).toBeEnabled({ timeout: 20_000 });
  // A numbered class: a redraw renumbers it, and that fails too.
  await page.getByTestId('lottning-draw-btn').click();
  await page.getByText('Fler val').click();
  await page.getByTestId('lottning-bib-base').fill('101');
  await page.getByTestId('lottning-bibs-assign').click();
  await expect(page.getByTestId('lottning-bib')).toHaveText(['101', '102']);
  await page.route('**/lottning/*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, body: '{}' })
      : route.continue()
  );
  await page.route('**/bibs', (route) => route.fulfill({ status: 500, body: '{}' }));
  await page.locator('.content').evaluate((c) => (c.scrollTop = c.scrollHeight));
  await page.getByTestId('lottning-draw-btn').click();
  await expect(page.locator('.load-error').getByRole('button')).toBeInViewport({ ratio: 1 });
});

test('lottning refusal is not followed when the user scrolled while it was on its way', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1117, height: 625 });
  const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
  await useDrawnStarts(request, competitionId);
  await page.goto(`/competition/${competitionId}/lottning`);
  await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
  await expect(page.getByTestId('lottning-class-kind')).toContainText('inte bekräftad', {
    timeout: 20_000,
  });
  await page.getByTestId('lottning-mode-select').selectOption('Pursuit');
  const gate = (url: string) => {
    let open = (): void => {};
    const opened = new Promise<void>((r) => (open = r));
    void page.route(url, async (route) => {
      if (route.request().method() === 'POST' || url.endsWith('kinds')) await opened;
      await route.continue();
    });
    return open;
  };
  const answer = gate('**/lottning/*');
  const panel = gate('**/classes/kinds');
  await page.getByTestId('lottning-draw-btn').click();
  await page.mouse.wheel(0, -100);
  answer();
  const content = page.locator('.content');
  // Shown once when it comes …
  await expectAboveDrawButton(page, page.getByTestId('lottning-refusal').locator('.err'));
  await content.evaluate((c) => (c.scrollTop = 0));
  // … but not followed as its panel grows.
  panel();
  await expect(page.getByTestId('class-kind-confirm')).toBeAttached();
  await page.waitForTimeout(300);
  expect(await content.evaluate((c) => c.scrollTop)).toBe(0);
});

test('axe checks the contrast of the lottning button row', async ({ page, request }) => {
  await prepareLottningFull(page, request);
  const r = await new AxeBuilder({ page })
    .include('.draw-btn-row')
    .withRules(['color-contrast'])
    .analyze();
  const nodes = (l: typeof r.passes) => l.flatMap((x) => x.nodes.map((n) => n.target.join(' ')));
  expect(nodes(r.incomplete), 'not judged').toEqual([]);
  expect(nodes(r.passes).length).toBeGreaterThan(0);
});

test('lottning refusal does not pull the page back once the user scrolls on', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1117, height: 625 });
  const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
  await useDrawnStarts(request, competitionId);
  await page.goto(`/competition/${competitionId}/lottning`);
  await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
  await expect(page.getByTestId('lottning-class-kind')).toContainText('inte bekräftad', {
    timeout: 20_000,
  });
  await page.getByTestId('lottning-mode-select').selectOption('Pursuit');
  // The panel in the refusal waits for its data until the user has moved on.
  let release = (): void => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/classes/kinds', async (route) => {
    await gate;
    await route.continue();
  });
  await page.getByTestId('lottning-draw-btn').click();
  const content = page.locator('.content');
  await expectAboveDrawButton(page, page.getByTestId('lottning-refusal').locator('.err'));
  await content.hover();
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => content.evaluate((c) => c.scrollTop)).toBe(0);
  release();
  await expect(page.getByTestId('class-kind-confirm')).toBeAttached();
  await page.waitForTimeout(300);
  expect(await content.evaluate((c) => c.scrollTop)).toBe(0);
});

for (const width of [375, 390]) {
  test(`lottning pursuit fields stay inside the form at ${width}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 667 });
    const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
    await useDrawnStarts(request, competitionId);
    await page.goto(`/competition/${competitionId}/lottning`);
    await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
    await page.getByTestId('lottning-mode-select').selectOption('Pursuit');
    await expect(page.getByTestId('pursuit-results-file')).toBeAttached();
    const outsideForm = () =>
      page.locator('.lottning-form').evaluate((form) => {
        const edge = form.getBoundingClientRect().right;
        return [...form.querySelectorAll('*')]
          .filter(
            (e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > edge + 1
          )
          .map(
            (e) =>
              e.tagName + (e.getAttribute('data-testid') ? `#${e.getAttribute('data-testid')}` : '')
          );
      });
    expect(await outsideForm()).toEqual([]);
    // A long file name in the confirmation wraps too.
    await page.getByTestId('pursuit-results-file').setInputFiles({
      name: 'Resultatlista_Sommarorienteringen_Etapp_1_2026_slutgiltig.xml',
      mimeType: 'application/xml',
      buffer: readFileSync(
        fileURLToPath(
          new URL('../../apps/edge/test/fixtures/iof30-resultlist-expected.xml', import.meta.url)
        )
      ),
    });
    await page.getByTestId('pursuit-results-upload').click();
    const done = page.getByTestId('pursuit-results-done').locator('.done');
    await expect(done).toContainText('Sommarorienteringen');
    expect(await done.evaluate((e) => e.scrollWidth - e.clientWidth), 'text inside its box').toBe(
      0
    );
    expect(await outsideForm()).toEqual([]);
  });
}

// Form text scrolling under the stuck button row never shows in the strip
// between the row and the window's lower edge.
test('lottning button row covers the strip below it at 1366×768', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
  await useDrawnStarts(request, competitionId);
  await page.goto(`/competition/${competitionId}/lottning`);
  await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
  await expect(page.getByTestId('lottning-draw-btn')).toBeEnabled({ timeout: 20_000 });
  const content = page.locator('.content');
  const bar = page.locator('.draw-btn-row');
  for (const top of [0, 200, 400]) {
    await content.evaluate((c, t) => (c.scrollTop = t), top);
    const b = (await bar.boundingBox())!;
    const edge = await content.evaluate((c) => c.getBoundingClientRect().bottom);
    expect(edge - (b.y + b.height), 'the row is stuck').toBeGreaterThan(0);
    for (const y of [b.y + b.height + 1, edge - 1]) {
      const under = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x!, y!)?.closest('.draw-btn-row') !== null,
        [b.x + b.width / 2, y]
      );
      expect(under, `at y ${y}`).toBe(true);
    }
  }
});

// A 1440×900 laptop at 125 % scaling leaves a browser window of about 1117×625 CSS px.
test.describe('at 125 % scaling', () => {
  test.use({ viewport: { width: 1117, height: 625 }, deviceScaleFactor: 1.25 });
  test('lottning button row lets nothing through at its lower edge', async ({ page, request }) => {
    await prepareLottningFull(page, request);
    const content = page.locator('.content');
    await content.evaluate((c) => (c.scrollTop = 0));
    // Red behind the row, so a gap anywhere in the strip shows.
    await page.addStyleTag({ content: '.lottning-form { background: #f00 !important; }' });
    const bar = (await page.locator('.draw-btn-row').boundingBox())!;
    const edge = await content.evaluate((c) => c.getBoundingClientRect().bottom);
    const y = bar.y + bar.height - 4;
    const png = await page.screenshot({
      clip: { x: bar.x + 4, y, width: bar.width - 8, height: edge - 1 - y },
    });
    // One plain colour: any other pixel is form text showing through a seam.
    const odd = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
      c.drawImage(img, 0, 0);
      const px = c.getImageData(0, 0, img.width, img.height).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4)
        if ([0, 1, 2].some((k) => Math.abs(px[i + k]! - px[k]!) > 8)) n++;
      return n;
    }, png.toString('base64'));
    expect(odd, 'pixels of another colour').toBe(0);
  });
});

// A numbered row in edit is wider than a phone or than the list beside the
// form: the table scrolls, never the whole page.
for (const width of [390, 1024]) {
  test(`lottning row edit with bibs keeps the page from scrolling sideways at ${width}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const { competitionId } = await seedCompetition(request, { controls: 8, start: false });
    await useDrawnStarts(request, competitionId);
    await page.goto(`/competition/${competitionId}/lottning`);
    await page.getByTestId('lottning-class-select').selectOption({ label: 'H21' });
    await expect(page.getByTestId('lottning-draw-btn')).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId('lottning-draw-btn').click();
    await expect(page.getByTestId('lottning-row')).toHaveCount(2);
    await page.getByText('Fler val').click();
    await page.getByTestId('lottning-bib-base').fill('101');
    await page.getByTestId('lottning-bibs-assign').click();
    await expect(page.getByTestId('lottning-bib')).toHaveText(['101', '102']);
    await page.getByTestId('lottning-edit-time-btn').first().click();
    await expect(page.getByTestId('lottning-edit-bib-input')).toBeVisible();

    const overflow = await page.locator('.content').evaluate((c) => c.scrollWidth - c.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // A user pans the list itself to reach Spara.
    const list = page.getByTestId('lottning-start-list');
    await list.hover();
    await page.mouse.wheel(1000, 0);
    await expect.poll(() => list.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
    await expect(page.getByTestId('lottning-save-time')).toBeInViewport();
  });
}

test('walk-up overlay covers the whole viewport, not just the readout area', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { competitionId } = await seedCompetition(request, { controls: 4 });
  await page.goto(`/competition/${competitionId}/readout?walkup=9999999`);
  await expect(page.getByTestId('walkup-modal')).toBeVisible();
  const overlay = page.getByTestId('walkup-overlay');
  expect(await overlay.boundingBox()).toEqual({ x: 0, y: 0, width: 1366, height: 768 });
  // Outside the size container, so no engine can make it the containing
  // block of the fixed overlay (Chromium does not, others may).
  expect(await overlay.evaluate((e) => e.closest('.readout-wrap') === null)).toBe(true);
});

for (const viewport of [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
]) {
  test(`stacked readout at ${viewport.width}×${viewport.height}: rail right below the card`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(viewport);
    const { competitionId } = await seedCompetition(request, { controls: 4 });
    await page.goto(`/competition/${competitionId}/readout`);
    await simulateRead(request, competitionId, 7_500_123, [31, 32, 33, 34]);
    await simulateRead(request, competitionId, 7_524_126, [31, 32, 33, 34]);
    await expect(page.getByTestId('runner-name')).toBeVisible();

    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const card = await box('[data-testid="latest-read"]');
    const history = await box('[data-testid="history-list"]');
    const unknown = await box('[data-testid="pending-unknown-row"]');
    const receipt = await box('.receipt-mirror');
    expect(history.y).toBeGreaterThanOrEqual(card.y + card.height);
    expect(history.y + history.height).toBeLessThanOrEqual(receipt.y);
    expect(unknown.y + unknown.height).toBeLessThanOrEqual(receipt.y);
    // Tab follows what is seen: the rail's controls come before auto-print.
    const railFirst = await page.evaluate(() => {
      const rail = document.querySelector('[data-testid="history-list"]')!;
      const toggle = document.querySelector('[data-testid="auto-print-toggle"]')!;
      return Boolean(rail.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(railFirst).toBe(true);
  });
}

test('the reset confirm fits the sidebar at 1366×768', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { competitionId } = await seedCompetition(request, { controls: 3 });
  await pinActive(page, competitionId);
  await page.goto(`/competition/${competitionId}/kontroll`);
  await page.getByTestId('reset-race-btn').click({ timeout: 20_000 });
  const go = page.getByTestId('reset-race-confirm');
  await expect(go).toBeVisible();
  const sidebar = page.locator('aside.sidebar');
  expect(await sidebar.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  const side = (await sidebar.boundingBox())!;
  const b = (await go.boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(side.x + side.width);
});

// The shell pads the page once; a screen that pads itself again starts
// further in than the others.
const OWN_PADDING = [
  { name: 'kontroll', path: (id: string) => `/competition/${id}/kontroll`, view: 'prerace-view' },
  { name: 'anmälda', path: (id: string) => `/competition/${id}/runners`, view: 'runners-view' },
  {
    name: 'tävlingsinfo',
    path: (id: string) => `/competition/${id}/info`,
    view: 'competition-info',
  },
  { name: 'inställningar', path: () => '/installningar', view: 'settings-view' },
];
for (const screen of OWN_PADDING) {
  for (const [width, height] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`${screen.name} starts at the page padding, not inside a second one, at ${width}×${height}`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ width, height });
      const { competitionId } = await seedCompetition(request, { controls: 3 });
      await pinActive(page, competitionId);
      await page.goto(screen.path(competitionId));
      const title = page.getByTestId(screen.view).locator('h1');
      await expect(title).toBeVisible({ timeout: 20_000 });
      const inset = await page
        .locator('.content')
        .evaluate((e) => e.getBoundingClientRect().x + parseFloat(getComputedStyle(e).paddingLeft));
      expect((await title.boundingBox())!.x).toBeCloseTo(inset, 0);
    });
  }
}

// The ROC fields look like the Liveresultat fields above them, and a label
// that wraps does not push its field out of line with the others.
test('settings ROC fields match the Liveresultat field at 1366×768', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { competitionId } = await seedCompetition(request, { controls: 3 });
  await pinActive(page, competitionId);
  await page.goto('/installningar');
  const look = (e: Element) => {
    const s = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return {
      h: Math.round(r.height),
      border: s.border,
      radius: s.borderRadius,
      bg: s.backgroundColor,
      pad: s.paddingLeft,
      font: s.fontSize,
    };
  };
  const live = await page.getByTestId('liveresultat-email').evaluate(look);
  expect(live.h).toBeGreaterThanOrEqual(44);
  const ids = ['radio-id', 'radio-start-id', 'radio-controls'];
  for (const id of [...ids, 'radio-start-codes', 'radio-check-codes', 'radio-finish-codes'])
    expect(await page.getByTestId(id).evaluate(look), id).toEqual(live);
  const tops = await Promise.all(
    ids.map(async (id) => (await page.getByTestId(id).boundingBox())!.y)
  );
  expect(new Set(tops).size, `one row: ${tops.join(', ')}`).toBe(1);
  // The checkbox keeps its text beside it.
  const box = (await page.getByTestId('radio-enabled').boundingBox())!;
  const lines = await page.locator('.radio-toggle span').evaluate((e) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return [...r.getClientRects()].map(({ x, y, height }) => ({ x, y, height }));
  });
  expect(lines, 'one line of text').toHaveLength(1);
  const text = lines[0]!;
  const gap = text.x - (box.x + box.width);
  expect(gap, 'text right of the box').toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(24);
  expect(text.y < box.y + box.height && box.y < text.y + text.height, 'beside the box').toBe(true);
  // Only the descriptions lose their paragraph margin, not every paragraph in a card.
  const margin = (id: string) =>
    page.getByTestId(id).evaluate((e) => parseFloat(getComputedStyle(e).marginTop));
  expect(await margin('radio-settings-baseline')).toBeGreaterThan(0);
});

// Two buttons side by side read as two, and the text under them belongs to them.
for (const [width, height] of [
  [1366, 768],
  [390, 844],
] as const) {
  test(`settings helper-code buttons stand apart at ${width}×${height}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height });
    const { competitionId } = await seedCompetition(request, { controls: 3 });
    await pinActive(page, competitionId);
    await page.goto('/installningar');
    const card = page.getByTestId('helper-codes-section');
    await expect(page.getByTestId('helper-codes-empty')).toBeVisible({ timeout: 20_000 });
    const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
    const a = await box('helper-codes-generate-registration');
    const b = await box('helper-codes-generate-secretariat');
    const empty = await box('helper-codes-empty');
    // Beside each other on a laptop; on a phone they may wrap under each other.
    const row = (await card.locator('.generate-row').boundingBox())!;
    for (const x of [a, b]) {
      expect(x.x >= row.x && x.x + x.width <= row.x + row.width, 'inside the row').toBe(true);
    }
    if (width >= 1024 || Math.abs(a.y - b.y) < 1) {
      expect(Math.abs(a.y - b.y), 'one line').toBeLessThan(1);
      expect(b.x - (a.x + a.width)).toBeGreaterThanOrEqual(8);
    } else {
      expect(b.y - (a.y + a.height)).toBeGreaterThanOrEqual(8);
    }
    const below = empty.y - Math.max(a.y + a.height, b.y + b.height);
    expect(below, 'the empty text right below the buttons').toBeGreaterThanOrEqual(0);
    expect(below).toBeLessThanOrEqual(20);
    expect(await card.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  });
}
