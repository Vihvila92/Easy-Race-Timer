# ADR 0015: Desktop installers and the Node sidecar

- Status: Accepted
- Scope: phase 1
- Date: 2026-12-27
- Supersedes: [ADR 0010](0010-tyopoytasovellus.md)

## Context

ADR 0010 accepted a thin desktop shell so club volunteers would not need a terminal, Docker, or a separate server install. It also said that an installer, signing, and a Tauri project would not be added in that version. Those limits are out of date. The release workflow builds installers ([#173](https://github.com/Vihvila92/Easy-Race-Timer/pull/173)) and the Node server ships as a Tauri sidecar ([#177](https://github.com/Vihvila92/Easy-Race-Timer/pull/177)). This ADR records those decisions and keeps the shell rules from ADR 0010 that are still in force, updated for the current sidecar.

## Decision

### Shell

The shell does not know the race rules.

- The UI and the API share the same origin. Calls are relative. The built UI does not contain a host or a port. The Vite proxy is a local development aid only.
- The shell clears the sidecar's environment and sets `HOST=127.0.0.1`, `PORT=0`, `ERT_DATA_DIR` to the Tauri app data directory for `fi.easyracetimer.app`, and `NODE_ENV=production`. On Unix it also sets `LANG=C.UTF-8`. On Windows it keeps only `SystemRoot` and `WINDIR` from the parent environment.
- The shell passes a per-launch token to the sidecar on stdin. The sidecar prints one `ERT_READY` line with a JSON body (`url`, `dataDir`, `dbPath`, `authCode`). The shell accepts only `http://127.0.0.1:<port>` and opens `/auth?code=…` with the single-use `authCode`. The API and the websocket then require the resulting launch credential.
- The race file follows [ADR 0014](0014-encrypted-race-file.md). A backup is written every five minutes to the `backups/` folder inside the data directory.
- When no event exists, the app shows the race-creation wizard, not an empty office view.

A standalone server process still reads `PORT`, `HOST`, `ERT_DATA_DIR` and `ERT_DB`, and these overrides apply only to that process, not to the desktop sidecar. With `PORT` unset or `0`, the operating system assigns a free port, and a wider `HOST` is refused until a PIN is set. `pnpm start` opens a race file only with the public development key (`NODE_ENV=development` or `test` together with `ERT_DEV_KEY=1`). Developers use `pnpm dev:server`, which loads `config/dev.env` with a fixed port, a `./data` folder and that key.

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

### macOS Hardened Runtime for the sidecar

The macOS `.app` is ad-hoc signed with Hardened Runtime. The `ert-server` sidecar needs `com.apple.security.cs.allow-jit` and `com.apple.security.cs.disable-library-validation`, and the main binary gets no entitlements. `com.apple.security.cs.disable-library-validation` is temporary for ad-hoc signing and must be removed if the project moves to Developer ID signing.

tauri-bundler 2.10.3 re-signs each `externalBin` and takes entitlements only from the single setting `bundle.macOS.entitlements`, which would also give them to the main binary. Entitlements added in `scripts/build-sidecar.ts` would therefore not survive bundling, so that script does not add them. Instead, the Release workflow builds only `--bundles app` on macOS and runs `scripts/release-macos-sign.ts` on the `.app`. The script signs `Contents/MacOS/ert-server` with `src-tauri/sidecar-entitlements.plist` and `--options runtime`, signs the `.app` again with `--options runtime`, without `--deep` and without entitlements, and verifies the result. It then builds the `.dmg` with `hdiutil` from that `.app`, with a link to `/Applications` and the same file name Tauri used. The version in the name is read from the built app. `--sign-only` stops after signing and verification. The updater archive is packed from the same `.app`. The script fails if `signingIdentity` is not `-` or if `bundle.macOS.entitlements` is set.

A plain local `pnpm tauri build` on macOS skips this step, so its sidecar has no entitlements. The macOS smoke test launches the unmodified `.app` from the `.dmg` and checks the signatures of both architectures. Details: [docs/release.md](../release.md).

### Updater signing

Updater archives for a tagged `v*` release are signed only by the `sign` job, and only from the GitHub Environment named `release`. Installer jobs and dry runs do not receive the private key and do not use that environment.

The public key is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. The committed value is still the placeholder `TODO_REPLACE_WITH_UPDATER_PUBKEY` until the repository admin generates a key pair. CI does not overlay a different public key. A `v*` tag fails before the GitHub Release is created if that public key is still the placeholder.

The in-app updater plugin is a later change (#136). The public key is committed now so release signatures are pinned in git.

### postject pin

The sidecar build injects the Node single-executable blob with `postject`. `package.json` and `pnpm-lock.yaml` pin the exact version `1.0.0-alpha.6`. `scripts/build-sidecar.ts` runs `pnpm exec postject` to insert `NODE_SEA_BLOB` with the sentinel fuse. On macOS it passes `--macho-segment-name NODE_SEA`, after `codesign --remove-signature` and before an ad-hoc `codesign`.

On Windows, `scripts/build-sidecar.ts` copies the `node.exe` that runs the build. The official Node.js `node.exe` has an Authenticode signature. `postject` changes the copy, so without further action that signature would no longer match the file and `Get-AuthenticodeSignature` would report `HashMismatch`. Before `postject`, `scripts/build-sidecar.ts` therefore removes the signature from the copy with `signtool remove /s`, as the Node.js single executable application documentation recommends. The Windows sidecar is not signed again, and the Windows installers stay unsigned.

`signtool.exe` is not on `PATH` on the `windows-2022` runner, so `findSigntool` in `scripts/sidecar-plan.ts` selects the newest installed Windows SDK that contains it under `%ProgramFiles(x86)%\Windows Kits\10\bin\<version>\x64`. No SDK version is hard-coded. If no `signtool.exe` is found, the sidecar build stops with an error that names the folder it searched. A local Windows build of the sidecar therefore needs the Windows SDK.

In the Release workflow, the Windows `installers` job runs `Check the Windows sidecar signature` after `Build Tauri bundles`. That step rebuilds the sidecar through `beforeBuildCommand`, so the check covers the sidecar that is bundled. The step fails unless every `src-tauri/binaries/ert-server-*.exe` is `NotSigned`, and it fails when no such file exists.

As of 27 December 2026, the npm `latest` tag for `postject` is `1.0.0-alpha.6`, and the registry lists no stable (non-alpha) release. The latest `postject` release was published on 19 May 2023. The repository and #177 do not record a further written reason for this exact pin. The DevOps review of #177 asked for the alpha pin to be recorded (#194), and this ADR holds that record (#199).

Risks:

- **Alpha stability.** The tool is an alpha. Its behaviour can change, and there is no stable release to move to today.
- **Supply chain.** An alpha npm package is part of the installer build. A compromised or unexpected release of that package would affect every sidecar binary. The version is pinned exactly in the lockfile, so an upgrade is a deliberate lockfile change.

Mitigations: `postject` is a devDependency and is not shipped at runtime; release jobs install with `--frozen-lockfile --ignore-scripts`, so the lockfile integrity hash fixes the package contents; its only dependency is `commander` 9.5.0; release assets carry checksums and build-provenance and SBOM attestations (see [docs/release.md](../release.md)).

Upgrade plan: the pin is assessed when a stable `postject` release is published or when the sidecar's Node major version (`NODE_VERSION` in `scripts/sidecar-plan.ts`) is raised, whichever comes first. The DevOps owner, who owns this risk, assesses the bump and tracks it in the weekly maintenance check. The security reviewer reviews the security of a bump. A `postject` bump is reviewed as its own change through the ordinary pull-request process. Any change of the `postject` version, or a move to Node's own SEA tooling, requires a security review. Raising the sidecar's Node major version includes a check of whether Node's built-in SEA build (`node --build-sea`, added in Node 25.5.0 per the [Node.js documentation](https://nodejs.org/api/single-executable-applications.html)) can replace `postject`. Until a bump is accepted, the pin stays at `1.0.0-alpha.6` and must keep matching the lockfile.

## Consequences

- ADR 0010 is superseded. Its "no installer yet" limit no longer applies. The Shell section above replaces its shell rules.
- Changes to installer targets, signing, or the sidecar layout belong in a new ADR or an update to this one, and in `docs/release.md` when the procedure changes.
