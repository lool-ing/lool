// Authored for lool. Not ported from upstream.
//
// The public speaker demo (apps/web/src/demo) on its own Vite server, started
// here: it is not part of the SvelteKit app the other specs use. On a
// 1366×768 laptop its eight classes need more height than the window has; the
// board scrolls above the playback bar instead of covering it.

import { test, expect } from './helpers/test.ts';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/web');
type DevServer = {
  listen(): Promise<unknown>;
  close(): Promise<void>;
  resolvedUrls: { local: string[] } | null;
};
let server: DevServer | undefined;

test.beforeAll(async () => {
  const entry = pathToFileURL(path.join(WEB, 'node_modules/vite/dist/node/index.js')).href;
  const vite = (await import(entry)) as { createServer(config: object): Promise<DevServer> };
  server = await vite.createServer({
    configFile: path.join(WEB, 'vite.demo.config.ts'),
    root: path.join(WEB, 'src/demo'),
    // Its own dependency cache: the app's dev server keeps using the shared one.
    cacheDir: path.join(WEB, 'node_modules/.vite-demo-e2e'),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
});
test.afterAll(async () => server?.close());

test('on a 1366×768 laptop the board scrolls above the playback bar', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(server!.resolvedUrls!.local[0]!);
  const panels = page.getByTestId('spk-panel');
  await expect(panels).toHaveCount(8, { timeout: 20_000 });

  const playback = page.getByTestId('demo-bar');
  await expect(playback).toBeInViewport({ ratio: 1 });
  const before = (await playback.boundingBox())!.y;
  // Over the heading, not a panel: a panel with runners scrolls its own list.
  await page.getByRole('heading', { name: 'Speaker' }).hover();
  await page.mouse.wheel(0, 3000);
  // The stage scrolls, not the page: the playback bar stays where it was.
  await expect.poll(() => page.locator('.stage').evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await expect(playback).toBeInViewport({ ratio: 1 });
  const bar = (await playback.boundingBox())!;
  expect(bar.y).toBe(before);
  await expect
    .poll(() => panels.last().evaluate((e) => e.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(bar.y + 1);
  // Nothing of the board lies over the controls.
  await page.getByTestId('demo-play').click({ timeout: 5_000 });
});
