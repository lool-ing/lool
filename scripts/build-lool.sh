#!/usr/bin/env bash
# Authored for lool. Not ported from upstream.
#
# Repo-root convenience wrapper for the LooL tarball build. Delegates to
# apps/edge/scripts/build-tarball.sh so the build chain lives next to the
# package being packed.
#

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
exec bash "$ROOT/apps/edge/scripts/build-tarball.sh" "$@"
