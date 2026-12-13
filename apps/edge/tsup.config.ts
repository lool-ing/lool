// Authored for lool. Not ported from upstream.
//
// tsup build config for @lool-ing/edge. Mirrors the @lool-ing/sportident tsup config
// with three entry points: src/server.ts (the Fastify factory),
// src/bin/lool.ts (the binary) and src/eventor/importWorker.ts (a worker
// thread loads it by path, from dist/eventor/).
//
// outExtension is load-bearing: package.json `bin` resolves to
// ./dist/bin/lool.cjs, which only exists when format===cjs emits .cjs.
//
// `noExternal` bundles the workspace packages into the edge dist
// so the published tarball is self-contained: users running
// `npm install -g lool-*.tgz` don't need @lool-ing/sportident from npm
// or a publish of @lool-ing/shared-types. Everything else (fastify,
// better-sqlite3 with its prebuilt native binding, drizzle-orm, ...) stays
// external and is resolved by npm from the tarball's dependencies block.

import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts', 'src/bin/lool.ts', 'src/eventor/importWorker.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'node26',
  splitting: false,
  outDir: 'dist',
  // bundle workspace deps so the published tarball is self-contained.
  // better-sqlite3 / fastify / drizzle stay external (resolved at npm install).
  noExternal: ['@lool-ing/sportident', '@lool-ing/shared-types'],
  // Shim `import.meta.url` for the CJS build so xml/validate.ts and
  // server.ts (defaultStaticRoot) resolve their __dirname-equivalents under
  // the bin path `dist/bin/lool.cjs`. Without this, esbuild leaves
  // `import_meta.url` undefined in CJS output and the bin crashes at startup
  // with `ERR_INVALID_ARG_TYPE` from `fileURLToPath(undefined)`.
  shims: true,
  outExtension({ format }) {
    return { js: format === 'esm' ? '.mjs' : '.cjs' };
  },
  esbuildOptions(options) {
    options.logOverride = {
      ...options.logOverride,
      'empty-import-meta': 'silent',
    };
  },
});
