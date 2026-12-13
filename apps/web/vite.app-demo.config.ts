// Authored for lool. Not ported from upstream.
//
// Builds the whole app as the public demo, into docs/app/ on the project
// site:
//
//   LOOL_DEMO_BASE=/app vite build --config vite.app-demo.config.ts --mode demo
//
// The same app as vite.config.ts builds, with two differences. It is served
// under LOOL_DEMO_BASE, the path of docs/app/ on the host (pages.yml sets
// it from the site's own path). And mode "demo" makes hooks.client.ts put
// the recording (recording.json, written next to the page by build:demo)
// in place of the server. docs/404.html sends a reload of a screen back to
// docs/app/index.html. The hash router would need neither, but it reads
// no query string, and screens take ?walkup= and ?import=.

import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({
        pages: '../../docs/app',
        assets: '../../docs/app',
        fallback: 'index.html',
        strict: false,
      }),
      paths: { base: (process.env['LOOL_DEMO_BASE'] ?? '/app') as `/${string}` },
      prerender: { entries: [] },
    }),
  ],
});
