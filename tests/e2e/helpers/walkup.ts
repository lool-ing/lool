// tests/e2e/helpers/walkup.ts
// Authored for lool. Not ported from upstream.
//
// States of the walk-up modal (Direktanmälan) that show its conditional
// parts. Each reloads the readout with ?walkup=<card>, so routes set
// here are in place before the modal mounts.
import { expect, type Page } from '@playwright/test';

const CARD = 7_500_123;

const candidate = (person_id: number, family_name: string, given_name: string) => ({
  person_id,
  family_name,
  given_name,
  club_id: null,
  club_name: 'Provklubben',
  birth_year: 1990,
});

/** An Eventor hit with another candidate for the same card. */
export async function mockAlternatives(page: Page): Promise<void> {
  await page.route(/\/api\/eventor\/lookup\?.*si_card/, (r) =>
    r.fulfill({
      json: {
        hit: true,
        ...candidate(1, 'Provsson', 'Pia'),
        alternatives: 1,
        allCandidates: [candidate(1, 'Provsson', 'Pia'), candidate(2, 'Provsson', 'Per')],
      },
    })
  );
}

/** The name search finds nobody. */
async function mockNoMatch(page: Page): Promise<void> {
  await page.route(/\/api\/eventor\/lookup\?.*\bq=/, (r) =>
    r.fulfill({ json: { suggestions: [] } })
  );
}

/** Open the modal for CARD on the form step. */
export async function openWalkup(page: Page, id: string, card = CARD): Promise<void> {
  await page.goto(`/competition/${id}/readout?walkup=${card}`);
  // A full page load on the vite dev server: 2-3 s with six workers, over
  // 5 s on a busy machine.
  await expect(page.getByTestId('walkup-modal')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('walkup-not-entered').click();
  await expect(page.getByTestId('walkup-name')).toBeVisible();
}

async function fillValid(page: Page): Promise<void> {
  await mockNoMatch(page);
  await page.getByTestId('walkup-name').fill('Provlöpare Två');
  await page.getByTestId('walkup-class').selectOption({ index: 1 });
  await page.getByTestId('walkup-consent').check();
}

/** Description, consent rows, info note, alternatives chip and picker and field error. */
export async function prepareWalkupAlternatives(page: Page, id: string): Promise<void> {
  await mockAlternatives(page);
  await openWalkup(page, id);
  await expect(page.getByTestId('walkup-name')).toHaveValue('Pia Provsson');
  await expect(page.getByTestId('walkup-eventor-fill')).toBeVisible();
  await expect(page.locator('.desc')).toBeVisible();
  await expect(page.locator('.info')).toBeVisible();
  await page.getByTestId('walkup-alternatives-chip').click();
  await expect(page.getByTestId('walkup-alternatives-picker')).toBeVisible();
  await expect(page.locator('.alt-name').first()).toBeVisible();
  await expect(page.locator('.alt-club').first()).toBeVisible();
  // No class yet: the error.
  await page.getByTestId('walkup-save').click();
  await expect(page.getByTestId('walkup-error')).toBeVisible();
}

/** The card is already used: the banner. */
export async function prepareWalkupCardTaken(page: Page, id: string): Promise<void> {
  await page.route('**/api/competitors', (r) =>
    r.request().method() === 'POST'
      ? r.fulfill({
          status: 409,
          json: { error: 'card_taken', existing_competitor_id: crypto.randomUUID() },
        })
      : r.continue()
  );
  await openWalkup(page, id);
  await fillValid(page);
  await page.getByTestId('walkup-save').click();
  await expect(page.getByTestId('walkup-card-taken')).toBeVisible();
}

/** The save never reached the server: the network banner. */
export async function prepareWalkupNetworkError(page: Page, id: string): Promise<void> {
  await page.route('**/api/competitors', (r) =>
    r.request().method() === 'POST' ? r.abort() : r.continue()
  );
  await openWalkup(page, id);
  await fillValid(page);
  await page.getByTestId('walkup-save').click();
  await expect(page.getByTestId('walkup-network-error')).toBeVisible();
}

/** A name nobody matches: the search's open "Inga träffar" row. */
export async function prepareWalkupNoMatch(page: Page, id: string): Promise<void> {
  await mockNoMatch(page);
  await openWalkup(page, id);
  await page.getByTestId('walkup-name').fill('Zzzz');
  await expect(page.getByText('Inga träffar')).toBeVisible();
}
