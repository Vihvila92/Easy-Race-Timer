# ADR 0015: Desktop installers and the Node sidecar

- Status: Accepted
- Scope: phase 1
- Date: 2026-12-27
- Supersedes: [ADR 0010](0010-tyopoytasovellus.md)

## Context

ADR 0010 accepted a thin desktop shell so club volunteers would not need a terminal, Docker, or a separate server install. It also said that an installer, signing, and a Tauri project would not be added in that version. Those limits are out of date. The release workflow builds installers ([#173](https://github.com/Vihvila92/Easy-Race-Timer/pull/173)) and the Node server ships as a Tauri sidecar ([#177](https://github.com/Vihvila92/Easy-Race-Timer/pull/177)). This ADR records those decisions and the current shell rules. Same-origin relative URLs and a thin shell carry over from ADR 0010.

## Decision

### Shell

The shell does not need to know the race rules.

- The UI and the API share the same origin. Calls are relative. The built UI does not contain a host or a port. The Vite proxy is a local development aid only.
- The shell clears the sidecar environment and sets `HOST=127.0.0.1`, `PORT=0`, `ERT_DATA_DIR` to the Tauri application data directory for `fi.easyracetimer.app`, and `NODE_ENV=production`. On Unix it also sets `LANG=C.UTF-8`. On Windows it keeps `SystemRoot` and `WINDIR` from the parent and leaves every other parent variable unset. A user's `ERT_DATA_DIR` or `ERT_DB` does not reach the sidecar. That desktop directory is not the command-line default from `resolveDataDir`.
- The shell writes a per-launch token to the sidecar's standard input. The sidecar prints one `ERT_READY` line with a JSON body (`url`, `dataDir`, `dbPath`, `authCode`). The shell accepts only `http://127.0.0.1:<port>` and opens `/auth?code=…` with that single-use code. The API and the websocket then require the resulting launch credential.
- The race file follows [ADR 0014](0014-encrypted-race-file.md). A backup is written every five minutes to the `backups/` folder inside the data directory.
- When no event exists, the app shows the race-creation wizard, not an empty office view.
- The sidecar listens on the loopback address only.

A standalone server process still reads `PORT`, `HOST`, `ERT_DATA_DIR` and `ERT_DB`. With `PORT` unset or `0`, the operating system assigns a free port. A wider `HOST` is refused until a PIN is set. The command-line server opens a race file only when `NODE_ENV` is `development` or `test` and `ERT_DEV_KEY=1`. `pnpm start` does not set that opt-in, so it refuses to open a race file. Developers use `pnpm dev:server`, which loads `config/dev.env` with a fixed port, a `./data` folder and the public development key. Tests that start the server must set `ERT_DATA_DIR` to a temporary folder so the race file and its backups stay out of the developer's user directory.

### Installers

The release workflow builds unsigned Tauri installers:

| System | Packages |
|---|---|
| Windows | `.msi` and NSIS `.exe` |
| macOS | universal `.dmg`, ad-hoc signed (`signingIdentity` is `-`). Not notarized. |
| Linux | `.AppImage` and `.deb` |

Paid Apple notarization and a paid Windows certificate are not used. How to verify a download, including Gatekeeper and SmartScreen, is in [docs/release.md](../release.md).

When this ADR was written, no `v*` tag and no GitHub Release had been published. A dry run uploads workflow artifacts only. Those artifacts are not a GitHub Release.

### Node sidecar

The desktop app bundles the Node 22.23.3 server as a Tauri `externalBin` sidecar (#177). The shell starts that sidecar and opens the window on the loopback origin the server reports. The required `check` job does not build the sidecar or the installers.

### Updater signing

Updater archives for a tagged `v*` release are signed only by the `sign` job, and only from the GitHub Environment named `release`. Installer jobs and dry runs do not receive the private key and do not use that environment.

The public key is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. The committed value is still the placeholder `TODO_REPLACE_WITH_UPDATER_PUBKEY` until the repository admin generates a key pair. CI does not overlay a different public key. A `v*` tag fails before the GitHub Release is created if that public key is still the placeholder.

The in-app updater plugin is a later change (#136). The public key is committed now so release signatures are pinned in git.

### postject pin

The sidecar build injects the Node single-executable blob with `postject`. `package.json` and `pnpm-lock.yaml` pin the exact version `1.0.0-alpha.6`. `scripts/build-sidecar.ts` runs `pnpm exec postject` to insert `NODE_SEA_BLOB` with the sentinel fuse. On macOS it passes `--macho-segment-name NODE_SEA`, after `codesign --remove-signature` and before an ad-hoc `codesign`.

As of 27 December 2026, the npm `latest` tag for `postject` is `1.0.0-alpha.6`, and the registry lists no stable (non-alpha) release. The latest `postject` release was published on 19 May 2023. The repository and #177 do not record a further written reason for this exact pin. The DevOps review of #177 asked for the alpha pin to be recorded (#194), and this ADR holds that record (#199).

Risks:

- **Alpha stability.** The tool is an alpha. Its behaviour can change, and there is no stable release to move to today.
- **Supply chain.** An alpha npm package is part of the installer build. A compromised or unexpected release of that package would affect every sidecar binary. The version is pinned exactly in the lockfile, so an upgrade is a deliberate lockfile change.

Mitigations: `postject` is a devDependency and is not shipped at runtime; release jobs install with `--frozen-lockfile --ignore-scripts`, so the lockfile integrity hash fixes the package contents; its only dependency is `commander` 9.5.0; release assets carry checksums and build-provenance and SBOM attestations (see [docs/release.md](../release.md)).

Upgrade plan: the pin is assessed when a stable `postject` release is published or when there is a Node major bump in `engines`, whichever comes first. The DevOps owner, who owns this risk, assesses the bump and tracks it in the weekly maintenance check. The security reviewer reviews the security of a bump. The bump is accepted through the ordinary pull-request process. Any change of the `postject` version, or a move to Node's own SEA tooling, requires a security review. A Node major bump in `engines` includes a check of whether Node's built-in SEA build (`node --build-sea`, added in Node 25.5.0 per the [Node.js documentation](https://nodejs.org/api/single-executable-applications.html)) can replace `postject`. Until a bump is accepted, the pin stays at `1.0.0-alpha.6` and must keep matching the lockfile.

## Consequences

- ADR 0010 is superseded. Its "no installer yet" limit no longer applies. The shell rules above remain in force.
- Changes to installer targets, signing, or the sidecar layout belong in a new ADR or an update to this one, and in `docs/release.md` when the procedure changes.
