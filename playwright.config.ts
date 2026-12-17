// Authored for lool. Not ported from upstream.
//
// Playwright config for the repo-root e2e suite. The webServer entries boot
// the edge bridge with LOOL_DEV=1 + LOOL_NODE_ID=test-node-1 + a tmp DB path.
//
// webServer entries spawn the bridge + the SvelteKit dev server in
// parallel so any spec can hit http://localhost:5173 with /api proxied
// to :3000. reuseExistingServer keeps Playwright from churning servers
// on every spec.

import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// A tmp DB in tests/e2e/.tmp.db avoids polluting
// the repo root. The path is deterministic so a developer can `rm -f
// tests/e2e/.tmp.db*` between runs if the WAL leaves cruft.
const TMP_DB = path.resolve(__dirname, 'tests/e2e/.tmp.db');

// E2E sandbox ports — distinct from the production-tarball defaults
// (3000 edge, 5173 web). Why: 2026-05-18 we hit a pollution bug where
// `reuseExistingServer: true` made Playwright silently piggyback on a
// developer's locally-installed lool on :3000, so every test POSTed
// `Walkup E2E …` rows against ~/.local/share/lool/lool.db. Moving
// the test edges off the prod ports guarantees the sandbox is the only
// service the spec ever talks to. `reuseExistingServer` stays true for
// dev ergonomics — re-using ON :3001 is still safe because nothing
// else listens there. CI sets CI=1 which forces fresh spawns.
const TEST_EDGE_PORT = 3001;
const TEST_WEB_PORT = 5174;

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${TEST_WEB_PORT}`,
    trace: 'on-first-retry',
    // CI keeps the end of every test to look at (VERIFICATION.md).
    screenshot: process.env['CI'] ? 'on' : 'off',
  },
  // Widths per area: VERIFICATION.md. desktop stays first: global-setup
  // reads its baseURL.
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 720 } } },
    // Flows a helper uses on a phone; tag a test `@phone` to run it here too.
    {
      name: 'phone',
      grep: /@phone/,
      use: { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true },
    },
  ],
  webServer: [
    {
      // Bypass the `pnpm run dev` script wrapper here on purpose: pnpm 10
      // forwards the `--` separator INTO the script's argv instead of
      // consuming it (caught in CI 2026-05-19), so
      //   `pnpm --filter @lool-ing/edge dev -- --port=3001`
      // ends up as
      //   `tsx watch src/bin/lool.ts -- --port=3001`
      // and similarly the web's vite invocation gets two competing --port
      // flags (vite binds 5173, playwright waits on 5174 → timeout). Using
      // `pnpm exec` invokes the tool directly with the exact argv we want.
      // A path that never exists, so a station plugged into the developer's
      // machine is never opened; CI sees the same "no reader" state.
      command: `pnpm --filter @lool-ing/edge exec tsx watch src/bin/lool.ts --port=${TEST_EDGE_PORT} --serial=/dev/lool-e2e-no-reader`,
      port: TEST_EDGE_PORT,
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
      env: {
        LOOL_DEV: '1',
        LOOL_NODE_ID: 'test-node-1',
        LOOL_DB_PATH: TMP_DB,
        // Pin the printer sink to stdout so dev simulate-read
        // doesn't try to render a thermal receipt via CUPS (the default
        // production sink). The stdout sink writes a JSON envelope to
        // stdout instead, which matches the walking-skeleton
        // contract the rest of the e2e suite was authored against.
        LOOL_PRINTER: 'stdout',
      },
    },
    {
      // Custom Vite port + LOOL_EDGE_PORT env so the web proxy routes
      // /api and /ws to the sandbox edge instead of whatever happens to
      // be on :3000. vite.config.ts reads LOOL_EDGE_PORT. Direct
      // `pnpm exec vite` for the same reason as the edge entry above.
      command: `pnpm --filter @lool-ing/web exec vite dev --port ${TEST_WEB_PORT}`,
      port: TEST_WEB_PORT,
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
      env: {
        LOOL_EDGE_PORT: String(TEST_EDGE_PORT),
      },
    },
  ],
});
