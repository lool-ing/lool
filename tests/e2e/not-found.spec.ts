// Authored for lool. Not ported from upstream.
//
// An unknown path reaches the SPA's +error page, not a blank screen.

import { test, expect } from './helpers/test.ts';

// The unknown address this spec opens.
test.use({ expectedErrors: /^GET \S+\/finns-inte → 404$/ });

test('unknown route shows the 404 page and a way back', async ({ page }) => {
  await page.goto('/finns-inte');
  await expect(page.getByTestId('error-page')).toContainText('Bajamajorna');
  await page.getByTestId('error-back').click();
  await expect(page).toHaveURL(/\/$/);
});
