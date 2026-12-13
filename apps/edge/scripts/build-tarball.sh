#!/usr/bin/env bash
# Authored for lool. Not ported from upstream.
#
# Build the publishable `lool` tarball: chains `pnpm build` on
# @lool-ing/web (SvelteKit adapter-static → apps/web/build/) and
# @lool-ing/edge (tsup → apps/edge/dist/), copies the web build + the
# IOF.xsd into the edge dist/ tree, then `pnpm pack`s the edge package. The
# resulting tarball is self-contained: `npm install -g <tarball>` lands the
# `lool` bin on PATH (tsup noExternals @lool-ing/sportident, the built npm
# package, and @lool-ing/shared-types into the bundle; see the noExternal
# comment in apps/edge/tsup.config.ts).
#
# Exits non-zero on any step failure; tail-2 output names the failing step.

set -euo pipefail

# Resolve repo root from this script's location (apps/edge/scripts/).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EDGE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ROOT="$(cd "$EDGE_DIR/../.." && pwd)"

DIST_DIR="$ROOT/dist"

echo "[1/5] Building apps/web (SvelteKit adapter-static)..."
pnpm --filter @lool-ing/web build

echo "[2/5] Building apps/edge (tsup esm+cjs+dts)..."
pnpm --filter @lool-ing/edge build

echo "[3/5] Copying apps/web/build → apps/edge/dist/web..."
rm -rf "$EDGE_DIR/dist/web"
cp -r "$ROOT/apps/web/build" "$EDGE_DIR/dist/web"

echo "[4/5] Verifying packaged assets..."
# IOF.xsd is copied by the edge build script already; double-check it landed
# (the install-smoke test asserts the migrator + xsd validator both work
# off the tarball without source-tree fallbacks).
test -f "$EDGE_DIR/dist/xml/IOF.xsd" || {
  echo "FAIL: dist/xml/IOF.xsd missing — edge build did not copy the XSD"
  exit 1
}
# A receipt prints without a missing picture, so check the guess art landed.
test -f "$EDGE_DIR/dist/print/guess-art/lool-ordmarke.png" || {
  echo "FAIL: dist/print/guess-art missing — edge build did not copy the receipt pictures"
  exit 1
}
test -d "$EDGE_DIR/dist/web/_app" || {
  echo "FAIL: dist/web/_app missing — SvelteKit adapter-static build incomplete"
  exit 1
}
test -f "$EDGE_DIR/dist/web/200.html" || {
  echo "FAIL: dist/web/200.html missing — SPA fallback target absent"
  exit 1
}
test -f "$EDGE_DIR/dist/bin/lool.cjs" || {
  echo "FAIL: dist/bin/lool.cjs missing — tsup did not emit the CJS bin"
  exit 1
}
test -d "$EDGE_DIR/drizzle" || {
  echo "FAIL: drizzle/ missing — migrations directory must ship in the tarball"
  exit 1
}

echo "[5/5] Packing tarball into $DIST_DIR/ ..."
mkdir -p "$DIST_DIR"
# pnpm pack writes to the package directory by default; --pack-destination
# routes the .tgz to the repo-root dist/.
cd "$EDGE_DIR"
pnpm pack --pack-destination "$DIST_DIR"

# pnpm pack names the file `<scope>-<name>-<version>.tgz` for scoped packages,
# i.e. `lool-ing-edge-0.1.0.tgz` for @lool-ing/edge. Re-alias as `lool-<version>.tgz`
# so the install-smoke + README references stay stable.
SOURCE_TGZ="$(ls "$DIST_DIR"/lool-ing-edge-*.tgz 2>/dev/null | sort | tail -n1 || true)"
if [ -z "$SOURCE_TGZ" ]; then
  SOURCE_TGZ="$(ls "$DIST_DIR"/*.tgz 2>/dev/null | sort | tail -n1 || true)"
fi
if [ -z "$SOURCE_TGZ" ] || [ ! -f "$SOURCE_TGZ" ]; then
  echo "FAIL: no .tgz produced under $DIST_DIR"
  exit 1
fi

VERSION="$(node -p "require('$EDGE_DIR/package.json').version")"
ALIAS_TGZ="$DIST_DIR/lool-${VERSION}.tgz"
if [ "$SOURCE_TGZ" != "$ALIAS_TGZ" ]; then
  cp -f "$SOURCE_TGZ" "$ALIAS_TGZ"
fi

echo "Done. Tarball at: $ALIAS_TGZ"
ls -lh "$ALIAS_TGZ"
