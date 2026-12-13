<img src="apps/web/static/brand/lool-wordmark-forest.svg" alt="LooL" height="64" />

**Tävlingssystem för orientering, med öppen källkod.** En dator vid målet
läser SI-brickorna och klarar sig utan internet. Sekretariat, speaker och
start arbetar i webbläsaren, på vilken dator, platta eller mobil som helst
i nätet.

[Read in English](README.en.md)

> **Status:** ännu inte huvudsystem på någon tävling. Två riktiga
> tävlingsdagar har spelats upp genom LooL: samma resultat som de
> officiella listorna för alla löpare dag 1 och alla utom en dag 2, som
> saknade starttid och varnades för. LooL kan köras
> bredvid klubbens nuvarande system under en övergång.

**Prova själv:** [Kom igång](#kom-igång) med simulerade brickor, ingen
läsare behövs. **Vad fungerar och vad saknas:**
[projektets webbplats](https://lool-ing.github.io/lool) och
[ärendena på GitHub](https://github.com/lool-ing/lool/issues). **Bara SI-avläsning?**
[@lool-ing/sportident](https://github.com/lool-ing/sportident)

## Varför en ny grund?

- **Allt som händer sparas, inget skrivs över.** Varje stämpling,
  avläsning, rättelse och beslut är en händelse i en logg som aldrig
  ändras, och resultatlistan räknas fram ur loggen. Du ser när något
  ändrades och från vilken dator eller inloggningskod. En rättelse ångras med en ny händelse, inte genom
  att radera.
- **Ett fel går att rätta i efterhand.** Hittar vi ett fel i
  resultaträkningen rättar vi koden och räknar om hela tävlingen ur
  loggen. Det finns inget trasigt resultatregister att laga för hand mitt
  under en tävling.
- **Reglerna är kod som testas.** SOFT:s regelverk följs regel för regel i
  en [regelmatris](docs/compliance/soft-regelverk-2026.md), och varje
  regel som är byggd har tester. Avgjorda tävlingar spelas upp igen och ska
  ge samma resultat som den officiella listan.
- **En dator räcker, alla skärmar är webbläsare.** Servern körs på en
  dator vid målet. Inget behöver installeras på plattor, mobiler eller
  andra datorer.
- **Öppet och byggt för att hålla.** All kod är öppen (AGPL),
  SI-biblioteket får alla använda (MIT), och över 2 400 automatiska tester
  körs vid varje ändringsförslag.
- **Byt i din takt.** LooL kan köras bredvid klubbens nuvarande system, så
  ingen behöver satsa allt på en gång.

## Kom igång

Du behöver Node.js (versionen i `.nvmrc`) och pnpm.

```bash
pnpm install
pnpm dev          # edge och webb i bevakningsläge
```

Ingen SI-läsare? Starta edge med `LOOL_DEV=1` (som `pnpm dev:tabs` gör;
`LOOL_DEV=1 bash scripts/run-local.sh` för den byggda stacken), så kan
avläsningsskärmen simulera brickor. Med en BSM7/8-USB-läsare och en
kvittoskrivare: se [apps/edge/README.md](apps/edge/README.md) för hårdvaran
och hur du kör den byggda `lool`-binären.

## Vad finns i repot

| Sökväg                  | Vad                                                  |
| ----------------------- | ---------------------------------------------------- |
| `apps/edge`             | Servern: Fastify, SQLite, händelseloggen, SI-läsaren |
| `apps/web`              | Webbappen: SvelteKit, en statisk SPA som edge visar  |
| `packages/shared-types` | API-kontraktet mellan edge och webb (MIT)            |
| `docs/decisions`        | Arkitekturbeslut (ADR)                               |
| `docs/compliance`       | SOFT:s regelmatris                                   |
| `docs/index.html`       | Projektets webbplats                                 |

## Kontroller

```bash
pnpm lint         # eslint, MIT-attribution, regelmatrisen
pnpm typecheck
pnpm test
pnpm e2e          # Playwright
```

Prettier körs i pre-commit-kroken.

## Bidra

Läs [AGENTS.md](AGENTS.md) först: den är guiden för både människor och
AI-kodagenter (commits, kontroller, vad som inte får committas). Idéer och
felrapporter tas gärna emot som
[ärenden på GitHub](https://github.com/lool-ing/lool/issues).

## Licens

Appen är [AGPL-3.0-or-later](LICENSE). `packages/shared-types` är MIT.
SportIdent-protokollet och avkodningen av brickor är ett eget MIT-bibliotek,
[lool-ing/sportident](https://github.com/lool-ing/sportident)
(`@lool-ing/sportident` på npm). Tredjepartsnotiser finns i
[apps/edge/NOTICE.md](apps/edge/NOTICE.md).

Bilderna är CC BY 4.0, se [NOTICE.md](NOTICE.md). Namnet LooL och
logotyperna är undantagna.

SPORTident är ett varumärke som tillhör SPORTident GmbH. LooL är ett
fristående projekt och är inte knutet till eller godkänt av SPORTident.

## Om namnet

⅃ooL heter som skogens tystaste löpare: Lo, lodjuret, Sveriges enda vilda katt. Med lodjursögon ser den varje stämpling, första som sista, och inget slipper förbi vid målet. Läs namnet baklänges: det är fortfarande ⅃ooL. ⅃ och L står med punkten vid foten, precis som symbol 12.11 i kontrollbeskrivningen: kontrollen sitter vid foten. Två fötter på jorden, två ögon i skogen. Och ja, det är ett LoL med ögon. Orientering ska vara roligt, även för den som sitter i sekretariatet. Byggt av en ingenjör som hellre lullar än stressar, därav lool.ing.
