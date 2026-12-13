# ⅃ooL — Cumulative third-party attribution

The `lool` binary distributed by this package bundles several open-source
projects. The package as a whole is **AGPL-3.0-or-later** licensed
(see `LICENSE` at the repo root); the bundled components retain their
original licenses below.

## ⅃ooL packages bundled into this binary

The build packages the ⅃ooL edge bridge as a single tarball
by bundling `@lool-ing/sportident` (from npm) and the workspace sibling
`@lool-ing/shared-types` via tsup's `noExternal`. Their licenses still
apply to the bundled code:

### @lool-ing/sportident — MIT

- **Repository:** <https://github.com/lool-ing/sportident>
- **License:** MIT (see `LICENSE` in that repository and the npm package)
- **Provenance:** Ported from `allestuetsmerweh/sportident.js` (MIT). Per-file
  attribution headers in its `src/` carry line-level credit; its
  `NOTICE.md` is the package-level summary that also
  lists `per-magnusson/sportident-python` (GPL — reference only, no code
  copied) and `sdenier/GecoSI` (reference only, no code copied; licence: see
  upstream).

### @lool-ing/shared-types — MIT

- **Repository:** <https://github.com/lool-ing/lool> (this monorepo,
  `packages/shared-types/`)
- **License:** MIT (see `packages/shared-types/LICENSE`). Authored for
  ⅃ooL; it contains no code ported from MeOS or other copyleft sources
  (ADR-0001: ported MeOS code stays in the AGPL apps).

## MeOS — ported code (GPL-3.0-or-later)

Selected algorithms are translated from MeOS to TypeScript (ADR-0001,
2026-10-06). Each such file starts with a `Ported from MeOS code/<file>`
header and is listed here; `scripts/check-meos-attribution.sh` (in
`pnpm lint`) fails when one is missing or when ported code appears in
`packages/shared-types`.

- **Repository:** <https://github.com/melinsoftware/meos>
- **Copyright:** (C) 2009-2026 Melin Software HB and contributors.
- **License:** GPL-3.0-or-later (the MeOS source headers; the repository's
  `LICENSE` file is AGPL-3.0). Combined with this AGPL-3.0-or-later program
  under GPLv3 §13 / AGPLv3 §13.

Ported files:

- `apps/edge/src/draw/pursuit.ts` — pursuit and reverse pursuit, from `oEvent::drawPersuitList` (`code/oEventDraw.cpp:3063-3167`).
- `apps/edge/src/draw/seeded.ts` — seeded draw, from `oClass::drawSeeded` (`code/oClass.cpp:4737-4880`).
- `apps/edge/src/draw/remaining.ts` — late entrants before/after the class, from `oEvent::drawList` (`code/oEventDraw.cpp:2498-2550`).

## IOF Data Standard v3.0 — XSD bundled in `dist/xml/IOF.xsd`

- **Publisher:** International Orienteering Federation (IOF)
- **Source:** <https://github.com/international-orienteering-federation/datastandard-v3>
  pinned at commit `24eb108e4c6b5e2904e5f8f0e49142e45e2c5230` (master HEAD on
  2020-04-22). See `apps/edge/src/xml/NOTICE-iof-xsd.md` for the full
  provenance + bundling rationale.
- **License:** Published by the IOF without an explicit OSI license header;
  the standard is openly published for interoperability of orienteering
  software (per ADR-0005 standards-first interop).

## Production dependencies (resolved by `npm install -g` from the tarball)

The published `dependencies` block in `package.json` lists these; npm
resolves them when the operator installs the tarball. License notes:

- **fastify** (MIT) — HTTP server framework.
- **@fastify/static, @fastify/cors, @fastify/sensible, @fastify/websocket,
  @fastify/multipart, fastify-plugin** (MIT) — Fastify ecosystem plugins.
- **better-sqlite3** (MIT) — synchronous SQLite driver. Ships prebuilt
  native binaries via the WiseLibs/better-sqlite3 release pipeline so
  `npm install -g` resolves without a C++ toolchain.
- **drizzle-orm** (Apache-2.0) — type-safe SQL builder. (`drizzle-kit` is
  in devDependencies — not shipped to runtime.)
- **zod** (MIT) — schema validation.
- **fast-xml-parser** (MIT) — XML parse + emit for IOF XML import / export.
- **xmllint-wasm** (MIT) — WASM-compiled libxml2 XSD validator (chosen over libxmljs2-xsd to avoid a
  native build).
- **node-thermal-printer** (MIT) — ESC/POS templating for the direct USB
  thermal-print path.
- **sharp** (Apache-2.0) — image preprocessing for the Kids receipt
  template's Skogis bitmap conversion.
- **serialport** (MIT, via `@lool-ing/sportident`) — SerialPort native binding
  for the BSM7/8-USB reader.

## Web (`apps/web/build/`) bundled into `dist/web/`

The SvelteKit SPA is built once during `scripts/build-tarball.sh` and
shipped as static files in `dist/web/`. The SvelteKit runtime + Svelte 5
authored client code is AGPL-3.0-or-later as part of this application.
Web-side third parties (i18next MIT, Svelte MIT, Vite MIT) ship as
minified bundles inside `dist/web/_app/`.

## Fonts bundled in `dist/web/`

The web app bundles WOFF2 font files from the `@fontsource/*` packages
(`apps/web/src/lib/styles/fonts.css`). Every font is licensed under the
SIL Open Font License, Version 1.1 (full text below). The copyright
lines are those in each package's `LICENSE`:

- **IBM Plex Sans** (`@fontsource/ibm-plex-sans`) — Copyright 2019 IBM
  Corp. All rights reserved.
- **IBM Plex Mono** (`@fontsource/ibm-plex-mono`) — Copyright 2017 IBM
  Corp. All rights reserved.
- **Geist Sans** (`@fontsource/geist-sans`) — (C) 2023 Vercel, made in
  collaboration with basement.studio.
- **Geist Mono** (`@fontsource/geist-mono`) — Copyright 2024 The Geist
  Project Authors (https://github.com/vercel/geist-font.git).
- **Source Sans 3** (`@fontsource/source-sans-3`) — Google Inc. (as
  stated in the package `LICENSE`).
- **JetBrains Mono** (`@fontsource/jetbrains-mono`) — Copyright 2020 The
  JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono).
- **Atkinson Hyperlegible** (`@fontsource/atkinson-hyperlegible`) —
  Copyright 2020 Braille Institute of America, Inc.

```text
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

## License compliance summary

The ⅃ooL binary is **AGPL-3.0-or-later** as a whole. The bundled MIT
components retain MIT compatibility (AGPL accepts MIT-derived code).
Operators distributing modified versions of this binary must release the
source under AGPL-3.0-or-later and offer network-service recipients access
to the corresponding source per AGPL §13. Re-distribution of unmodified
tarballs requires preserving this NOTICE.md alongside the LICENSE.
