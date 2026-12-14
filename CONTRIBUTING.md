# Contributing

Easy Race Timer v0.1 is a TypeScript monorepo. By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Quick start

CI uses these same versions. `.npmrc` sets `engine-strict=true`, so `pnpm install` fails when Node or pnpm is outside the `engines` range. That range also admits Node 24 because Dependabot runs only Node 24; the `check` job runs `pnpm check:node`, which fails unless `node --version` matches `.nvmrc`.

| Tool | Version | Pin |
|---|---|---|
| Node.js | 22.23.3 | [`.nvmrc`](.nvmrc) |
| pnpm | 10.33.4 | `packageManager` in [`package.json`](package.json) |
| Rust | 1.90.0 | [`rust-toolchain.toml`](rust-toolchain.toml) |

Rust is for the Tauri shell. `pnpm test` and `pnpm check:lean` use Node and pnpm only. On Linux the shell also needs the libraries named in the [README desktop section](README.md#desktop-app-tauri). The [dev container](.devcontainer/devcontainer.json) has Node, pnpm, Rust and those libraries, and runs `pnpm install --frozen-lockfile` when it is created.

```bash
git clone https://github.com/Vihvila92/Easy-Race-Timer.git
cd Easy-Race-Timer
nvm install
node --version
git fetch origin main
corepack enable
corepack prepare pnpm@10.33.4 --activate
pnpm install --frozen-lockfile
pnpm rebuild esbuild
pnpm test
pnpm check:lean
```

`nvm install` reads `.nvmrc`. `node --version` should print `v22.23.3`. `pnpm rebuild esbuild` installs the esbuild binary for this machine, which Vitest uses to load TypeScript. `pnpm check:lean` diffs against `origin/main` (`LEAN_BASE_REF`). Fetch that ref first. On a fork, fetch upstream `main`. `pnpm install` runs `prepare`, which sets `core.hooksPath` to `.githooks`. That pre-commit hook runs `pnpm lint` and `pnpm check:lean` and adds no dependencies. Opt out with `git config --unset core.hooksPath`.

Run the developer server (port 8080, `./data`):

```bash
pnpm dev:server
```

Open the address on the `ERT_READY` line. `pnpm dev` starts the Vite UI with a proxy. The desktop shell and the dev key are in [README.md](README.md).

Use your own branch, for example `feat/finish-undo` or `docs/install-guide`, and open the pull request from that branch. Commit messages and the pull request title follow [Conventional Commits](https://www.conventionalcommits.org/), for example `feat(core): add tie-break by chip time`.

Fill in the [pull request template](.github/pull_request_template.md). Add one `Closes #n` line for each issue the pull request fixes, so GitHub closes it on merge. Use `Refs #n` for an issue that should stay open. Sign the [CLA](CLA.md) before merge by commenting on the pull request: `I have read the CLA Document and I hereby sign the CLA`.

## Good first issues

[`good first issue`](https://github.com/Vihvila92/Easy-Race-Timer/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) is a change sized for a first contribution. [`help wanted`](https://github.com/Vihvila92/Easy-Race-Timer/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) means a maintainer would like help. Comment on the issue before you start.

## Language

Issues, pull requests, commit messages, code comments and technical documentation are written in English. User guides for clubs are written in both Finnish and English. The specification [`docs/MAARITTELY.md`](docs/MAARITTELY.md) is in Finnish.

## Workflow

1. Every change starts from an issue with acceptance criteria, a label and a milestone.
2. Work on a branch of your own, for example `feat/finish-undo` or `docs/install-guide`. Nobody pushes to `main` directly.
3. Open a pull request and fill in the pull request template. Add a `Closes #n` line for every issue the pull request fixes, so GitHub closes them on merge. Use `Refs #n` for a related issue that should stay open.
4. The pull request needs green required checks (`check` and CodeQL), a review and resolved conversations. A maintainer squash-merges it.
5. Update the documentation in the same pull request as the change. Record architectural decisions as an ADR in [`docs/adr/`](docs/adr/).

## Commit messages and versions

Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/), for example `feat(core): add tie-break by chip time` or `fix(web): keep focus after undo`. Versions follow [Semantic Versioning](https://semver.org/), and each release has a changelog entry.

## Local checks

```bash
pnpm install
pnpm rebuild esbuild
pnpm check:lean
pnpm depcruise
pnpm check:i18n
pnpm check:licenses
pnpm check:spdx
pnpm typecheck
pnpm test
pnpm e2e
```

Module boundaries are enforced by dependency-cruiser. `core` and `i18n` do not import other workspace packages. The web app does not import the server or SQLite.

See [Keep code lean](#keep-code-lean) and [Strings and guided-mode hints](#strings-and-guided-mode-hints).

## Keep code lean

No dead code and no duplicated code. Reuse a shared module. Shared UI goes through the design-system components and tokens in [`packages/web/src/ui`](packages/web/src/ui) and [`packages/web/src/styles.css`](packages/web/src/styles.css).

`pnpm check:lean` runs these scripts in order: `lint`, `knip`, `check:duplication`, `check:complexity`.

- `lint` is ESLint. `complexity` ≤ 10, `max-lines-per-function` ≤ 60, `max-lines` ≤ 400, `max-depth` ≤ 3 and `max-params` ≤ 4 are warnings for code that already exceeds them.
- `knip` reports unused files, exports and dependencies. A false positive is an entry in [`knip.ts`](knip.ts) with a reason comment.
- `check:duplication` runs jscpd on TypeScript, JavaScript, TSX, CSS, Svelte and Rust. It fails when more than 3% of the scanned code is duplication, or when a clone of 50 tokens or more is not listed in [`scripts/duplication-allowlist.ts`](scripts/duplication-allowlist.ts). The comment above each allowlist group is the reason those clones stay. Prefer extracting a shared module to adding an entry.
- `check:complexity` is the ESLint ratchet for the limits above. In a file you add or change, those rules are errors. Leave the code you touch at or under the limits. On a fresh clone or a fork, run `git fetch origin main` before `pnpm check:lean`. `LEAN_BASE_REF` defaults to `origin/main`.

Refactor on touch. When you change a file, remove the dead code and the duplication you are already in. At the end of every phase, open an issue titled "Phase N cleanup", link it to that phase's milestone, and list the warnings and allowlisted clones that are still open.

`cargo clippy --all-targets --locked -- -D warnings` in `src-tauri` includes `clippy::cognitive_complexity` at clippy's default threshold of 25. Tauri's build script expects `src-tauri/binaries/ert-server-<host-triple>` to exist. The check job does not build the real sidecar. It creates an empty file at that path so Clippy can type-check the shell. Do the same locally when the sidecar has not been built.

`pnpm report:weight` prints the frontend bundle size and, when `src-tauri/target/release/bundle` contains packages, the installer size. It also flags runtime dependencies that the base branch does not have. The check job appends that report to the GitHub step summary. Installer packages themselves are built by the release workflow.

## Strings and guided-mode hints

Add every new user-visible string to both [`packages/i18n/locales/fi.json`](packages/i18n/locales/fi.json) and [`packages/i18n/locales/en.json`](packages/i18n/locales/en.json) in the same change. Placeholders use `{name}`. `pnpm check:i18n` fails when a key exists in one file but not the other, and when a key is both a leaf and a prefix of another key. Do not hard-code user-visible copy in a view.

Name keys `<view>.<element>` in camelCase, for example `finish.tap`. Shared, view-independent keys stay at the top level (`action.*`, `theme.*`, `lang.*`, `nav.*`). One extra level is only for an option set (`office.offset.ranked`, `entries.consent.yes`) or a guided-mode hint (`<view>.hint.<id>`, for example `finish.hint.keys`). A group label uses its own element name (`office.ageBasisTitle`) so it is not also the prefix of those options. A key ending in `Label` is an accessible name (`finish.tapLabel`), not the visible text. An accessible name that adds words to the visible text starts with that text and takes it through a placeholder (for example `{tap}`), so the two cannot drift.

The language switch lives in settings. Finnish is the default. The choice is stored in local storage and applies immediately. Only `fi` and `en` are accepted; any other stored value falls back to Finnish.

Guided mode is the default. A `<view>.hint.<id>` string is shown only while guided mode is on. Write the Finnish and English hint next to the other strings for that view. Do not put the hint sentence in the component.

Format dates and times with `formatDate`, `formatTime` and `formatDateTime` from `@ert/i18n` (`fi-FI` and `en-GB`). A Finnish date looks like `15.10.2026`, or `5.6.2026` when the day or month is below 10. English dates stay zero-padded (`05/06/2026`). The office view shows `formatDate` of the event date. Store a calendar date as `YYYY-MM-DD`.

Do not use `<input type="date">` for a date a volunteer reads. The browser paints that control in the browser language, not the app language. Use `DateField`: Finnish shows `d.M.yyyy` (for example `12.6.2027`) and English shows the `formatDate` value (`12/06/2027`). The field still stores `YYYY-MM-DD`. Finnish `formatDate` has no leading zero (`12.6.2027`, `5.6.2026`). English stays `12/06/2027`. `DateField` passes a format hint and, after blur, an error through `TextField` (`aria-invalid` and `aria-describedby`). Lock-blocker ids stay in the API; the results view shows `results.blocker.*` instead of the raw id.

## User interface

Shared controls live in [`packages/web/src/ui`](packages/web/src/ui). Use them for new views: `Button` (primary, secondary, danger), `TextField` (plain text or `type="password"`), `PasswordPair`, `DateField`, `Select`, `Checkbox`, `TextLink`, `Banner`, `ListRow`, `StatusBadge`, `Clock`, `HintFrame` and `RecoveryKeyDisplay`. Colors, type and spacing are CSS variables on `:root`. `[data-theme="dark"]` replaces them. The theme follows the system setting until the user chooses light or dark. Targets are at least 44 by 44 px (`--target`), including inline links and checkboxes, and both themes meet WCAG 2.2 AA contrast.

`HintFrame` renders a `<view>.hint.<id>` string in the page flow only while guided mode is on. It is not a dialog. A dev build reviews the set at `#/preview`. That route is not part of the production build.

## UI modularity

Build each view from the shared components and design tokens of the [design foundation](docs/adr/0011-design-foundation.md): components in [`packages/web/src/ui`](packages/web/src/ui), tokens in [`packages/web/src/styles.css`](packages/web/src/styles.css). Do not add a view-local style or component that duplicates an existing one. Do not hard-code a color, spacing value or font size where a token exists. When the same pattern appears in two or more places, extract it into a shared component.

## Data and timing

Finish taps are append-only. Corrections carry a reason. Do not update a stored `device_time_ms`.

Close the race database before restoring a backup over it. `restoreBackup` renames the database and its key file into place. An open handle keeps the previous inode, so the process that still has the file open is not looking at the restored pair. A prepared copy is marked ready only after anonymisation returns and that database is closed. The marker names that copy and is removed when the restore finishes. The next open commits it only when the marker matches that copy, and otherwise discards the prepared files without opening them. Aside files are put back before a new database is created. The UI that calls restore arrives with #214.

The Kuulan hölkkä oracle lives in `testdata/kuulan-holkka/generate.py`. Change the scenario there and regenerate; do not hand-edit expected CSV files.

## Personal data and secrets

- Use only synthetic test data (`testdata/`, the Kuulan hölkkä generator). Never put real names, birth dates or results of participants, especially minors, into issues, fixtures, screenshots or logs.
- Never commit tokens, keys, passwords, `.env` files or real participant data. Secret scanning with push protection is on. If a push is blocked, remove the secret and rotate it; do not bypass the block. If a secret was committed, report it privately: rotation matters more than rewriting history.

## Dependencies and GitHub Actions

- Add a dependency only when it is needed, and explain why in the pull request.
- Commit the updated `pnpm-lock.yaml`; do not hand-edit it.
- Licenses must pass `pnpm check:licenses`.
- Prefer maintained, widely used packages, and avoid install scripts unless they are required.
- Dependabot pull requests are reviewed like any other pull request.
- Pin every action to a full commit SHA with a version comment (e.g. `actions/checkout@<sha> # v7.0.1`); tags such as `@v4` are not allowed. Dependabot updates the SHA and comment together. Declare a minimal `permissions:` block in every workflow (default `contents: read`).

## Security-sensitive changes

Changes to authentication (PIN, tokens), consent, publication levels, anonymization and retention, import and export, sync or rate limiting need a test and a note in the pull request description, so the security reviewer can look at them. CodeQL alerts of high severity or above block merging; do not dismiss an alert without review.

`git commit -s` (DCO sign-off) and GPG or SSH signed commits are welcome but not required.

## License

The project is licensed under `AGPL-3.0-only` (see `LICENSE`). External contributors must sign the Contributor License Agreement ([CLA.md](CLA.md)) before their pull request can be merged; the CLA assistant bot guides you in the PR by asking you to comment `I have read the CLA Document and I hereby sign the CLA`. Do not submit code you cannot license under these terms.

Every source file (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.css`, `.py`, `.html`, `.rs`) carries `SPDX-License-Identifier: AGPL-3.0-only` in its first lines. A shebang stays on the first line and the header follows it. `pnpm check:spdx` fails when a source file is missing that header. JSON, Markdown and lockfiles are not source files. See [ADR 0012](docs/adr/0012-spdx-and-source-link.md).

## Security

Report vulnerabilities privately through GitHub's [Report a vulnerability](https://github.com/Vihvila92/Easy-Race-Timer/security/advisories/new) form or by email, as described in [`SECURITY.md`](SECURITY.md). Do not open a public issue, pull request or discussion for them.
