# Working on ⅃ooL

Instructions for anyone changing this repo: people and AI coding agents
(Claude Code reads `CLAUDE.md`, which points here). Keep it short to
follow.

## How we work

- **Minimum code that solves the stated problem.** If 200 lines could be
  50, rewrite. Ask: would a senior engineer call this overcomplicated?
- **Stay in scope.** Every changed line should trace to the task. Bugs or
  dead code spotted in passing: mention them, don't fix them in the same
  change.
- **Surgical edits.** Match the style of the surrounding code, even if
  you would write it differently. Clean up what your change orphaned;
  leave older dead code alone unless asked.
- **State assumptions, then proceed.** Ask first only when a wrong guess
  is costly to undo (data loss, results changing, hours of rework).
- **Verifiable goals.** "Fix bug X" means a test that reproduces it, then
  the fix. "Refactor Y" means tests green before and after.

## Checks before you commit

```bash
pnpm lint && pnpm typecheck && pnpm test
pnpm e2e        # when you touch the web app or routes
```

- **UI PRs** follow [VERIFICATION.md](VERIFICATION.md) and the
  verify-ui skill: specs for each role and width in the PR, then CI's
  screenshots and impeccable.
- `pnpm lint` also runs the file header check and the SOFT rule
  matrix check (`scripts/check-compliance.mjs`).
- The SportIdent library is its own repository,
  [lool-ing/sportident](https://github.com/lool-ing/sportident),
  installed from npm. Never link a local checkout in a release: stored
  reads record the library version as evidence.
- Web tests can time out when every package runs in parallel on a busy
  machine; rerun `pnpm --filter @lool-ing/web test` alone before
  concluding a test is broken.
- Changes to timing, statuses or results: the maintainer also replays two
  real competition days (ADR-0010). Their data is private; say in your PR
  that a replay is needed.

## Commits and pull requests

- **Conventional Commits**, checked by commitlint on every commit:
  `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `perf:`,
  `build:`, `ci:`, `style:`. A scope is welcome: `feat(roc):`,
  `fix(readout):`.
- **Subject:** imperative, lowercase after the colon, about 70
  characters, no full stop. commitlint rejects a sentence-case subject
  (`fix: Add …`).
- **Body only when the why isn't obvious** from the diff; explain why,
  not what, wrapped at about 72 characters.
- **One task, one commit.** Stage only that task's files
  (`git add <files>`, not `git add .`).
- Work on a branch and open a PR to `main`. Merge only with green CI
  (ci, Playwright, Trivy). The repository allows only rebase merges,
  so history stays linear; GitHub does not enforce CI while the
  repository is private.

## Agent identity

Claude Code sessions in this repo commit and push as `lool-agent[bot]` with a
short-lived GitHub App token, set up outside the repo. Don't change
`user.name`/`user.email`, the remote URL or the gh login to get around it.
The app cannot change `.github/workflows/`: a push that touches it is
rejected, so leave workflow changes to Jonas. `gh` commands that need a user
account (`gh api user`, `--assignee @me`) fail with the app token.

## Rules that are easy to break

- **No personal data in git.** Real competition data (MeOS databases,
  captures, Eventor entry or result files, card numbers with names) stays
  out of the repo, also as test fixtures. Tests use synthetic data.
- **Never commit secrets.** API keys go in environment variables or the
  settings screen.
- **Read the decision before you touch the area.** The ADRs in
  `docs/decisions/` are the rules; the ones that catch people most often:

| Before you touch …                                | Read                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| results, statuses, draw, anything a rule decides  | [ADR-0008](docs/decisions/0008-the-rulebook-decides.md) the rulebook decides, rule matrix |
| start times, card clocks, time zones              | [ADR-0009](docs/decisions/0009-fixed-offset-competition-clock.md)                         |
| code taken from MeOS or `sportident.js`, licences | [ADR-0001](docs/decisions/0001-licences-and-code-from-others.md)                          |
| any screen                                        | [ADR-0011](docs/decisions/0011-simple-clear-screens.md)                                   |
| the event log, projection, database               | [ADR-0003](docs/decisions/0003-event-log-is-the-source-of-truth.md)                       |
| writes, access, event codes                       | [ADR-0007](docs/decisions/0007-access-on-the-lan.md)                                      |

- **Two checks the ADRs rely on:** new files start with
  `// Authored for lool. Not ported from upstream.` (or the header of
  the code they were ported from), and Drizzle migrations are hand-written
  with strictly increasing `when` in `apps/edge/drizzle/meta/_journal.json`.

## Where things are decided

- **Work lives in GitHub Issues**, and only there: there are no todo
  files in the repo. App work goes in `lool-ing/lool`, SportIdent
  library work in `lool-ing/sportident`; one project in the `lool-ing`
  organisation spans both ([ADR-0018](docs/decisions/0018-where-work-lives.md)).
  Use `gh issue list`, `gh issue view <n>` and `gh issue create`
  (`--repo lool-ing/sportident` for the library). Labels `area:*` say
  which part of the system. The project's Now, Next and Later columns
  are the roadmap.
- Architecture decisions: `docs/decisions/` (MADR). A new decision that
  others will build on gets an ADR. AI agents can write and review them
  with the [adr-rfc skill](https://github.com/jhagberg/skill-adr-rfcs).
