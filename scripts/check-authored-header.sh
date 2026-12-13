#!/usr/bin/env bash
# Authored for lool. Not ported from upstream.
#
# ADR-0001: a file written from scratch says so with exactly one header,
# '// Authored for lool. Not ported from upstream.' Fails on any other
# "Authored for ..." header. Part of `pnpm lint`.
set -euo pipefail

OTHER_HEADERS="$(git grep -n -E '^\s*(//|#|--|<!--)?\s*Authored for ' -- ':!*.md' | grep -v 'Authored for lool\. Not ported from upstream\.' || true)"
if [[ -n "$OTHER_HEADERS" ]]; then
  echo "Use the header '// Authored for lool. Not ported from upstream.':" >&2
  echo "$OTHER_HEADERS" >&2
  exit 1
fi
echo "Authored header: OK"
