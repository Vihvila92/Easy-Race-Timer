# Release installers

English instructions for checking a download. Suomeksi: [release.fi.md](release.fi.md).

The Release workflow (`.github/workflows/release.yml`) builds the desktop app for three operating systems.

| How it starts | What you get |
|---|---|
| Actions → Release → Run workflow | A dry run. Installers are workflow artifacts. No GitHub Release is created. |
| A pull request that changes the sidecar, the smoke test, the release scripts, a package manifest, the lockfile, the Node or Rust toolchain, `src-tauri/`, or this workflow | The installer matrix (Linux, macOS universal, Windows) and the sidecar smoke test. No `release` environment, no updater signing, and no GitHub Release. |
| A pushed `v*` tag, for example `v0.1.0` | A GitHub Release with the installers, updater files, checksums and SBOMs. |

Artifacts from a dry run are on the workflow run page, in `installers-linux`, `installers-macos`, `installers-windows` and the combined `release-assets` artifact. `release-assets` also contains `checksums.txt` and the two SBOMs. A pull request uploads the three `installers-*` artifacts only. It does not run the SBOM, bundle, sign, publish, or verify jobs.

## Packages

| System | Files |
|---|---|
| Windows | `.msi` and NSIS `.exe` |
| macOS | universal `.dmg`, ad-hoc signed (`signingIdentity` is `-`). Not notarized. |
| Linux | `.AppImage` and `.deb` |

Paid Apple notarization and a paid Windows certificate are not used. The installers are unsigned in that sense.

### macOS Gatekeeper

If macOS says the app will damage your computer or that the app is damaged, do not open the app. If macOS says the app cannot be opened because the developer cannot be verified, close the warning. Override this warning only if you downloaded the installer from the project's own GitHub repository (`Vihvila92/Easy-Race-Timer`), from a CI artifact of a run on that repository's `main` branch, or from a test channel run by the project itself. On macOS 15 or later, open **System Settings**, choose **Privacy & Security** and scroll down to **Security**. Choose **Open Anyway** (if **Open** is shown there instead, choose **Open** and then **Open Anyway**). Enter your login password and choose **OK**. If the warning appears again, choose **Open**. The **Open Anyway** button is available for about an hour after you try to open the app. If you do not see it, try to open the app again and return to these settings. On macOS 14 or earlier, right-click the app and choose **Open**, then **Open** again. After this, the app opens by double-clicking.

### Windows SmartScreen

If Windows SmartScreen says the app is unrecognized, choose **More info**, then **Run anyway**.

### Windows sidecar signature

The bundled `ert-server` sidecar is built from a copy of the Windows `node.exe`. The official Node.js `node.exe` has an Authenticode signature. Inserting the application with `postject` changes the file, so the original signature would no longer match and Windows would report `HashMismatch`. The sidecar build therefore removes that signature from the copy with `signtool remove /s` before `postject`. The Windows sidecar is not signed again. After `Build Tauri bundles`, which rebuilds the sidecar through `beforeBuildCommand`, the Windows installer job checks that every built sidecar is `NotSigned` and fails if any of them has a different status or if no sidecar was built.

To check the installed sidecar's signature in PowerShell, run `Get-AuthenticodeSignature` with the path to the installed `ert-server.exe`. Its status should be `NotSigned`.

`signtool.exe` comes from the Windows SDK. The build searches `%ProgramFiles(x86)%\Windows Kits\10\bin\<version>\x64\signtool.exe` and uses the newest SDK version that contains this file; it does not search `PATH`. If it finds none, `pnpm build:sidecar` stops with the error `signtool.exe was not found`, which names the searched location. Building the sidecar locally on Windows therefore requires the Windows SDK. If the error appears, install or modify the Windows SDK so that it includes the signing tools, and run the build again. Building on macOS or Linux, and installing or running the released app, do not require the Windows SDK.

### macOS Hardened Runtime and the sidecar

The bundled `ert-server` sidecar is a Node.js single executable. Under Hardened Runtime it needs two entitlements: `com.apple.security.cs.allow-jit` for the V8 JIT compiler, and `com.apple.security.cs.disable-library-validation` to load the native modules it extracts at runtime. The main app binary gets no entitlements. `com.apple.security.cs.disable-library-validation` is temporary for ad-hoc signing and must be removed if the project moves to Developer ID signing.

Tauri's bundler re-signs every sidecar and has only one shared entitlements setting, `bundle.macOS.entitlements`, so a sidecar signature written before bundling does not survive. The Release workflow therefore builds only the `.app` on macOS (`--bundles app`) and then runs `scripts/release-macos-sign.ts` on it. The script:

1. signs `Contents/MacOS/ert-server` ad hoc with `--options runtime` and `src-tauri/sidecar-entitlements.plist`;
2. signs the `.app` again ad hoc with `--options runtime`, without entitlements and without `--deep`;
3. verifies the result with `codesign --verify --deep --strict`;
4. creates the `.dmg` with `hdiutil` from that same `.app`, together with a link to `/Applications`.

The `.dmg` is written to `bundle/dmg/<product>_<version>_universal.dmg`, the name Tauri used before. The version is `CFBundleShortVersionString` from the built app, so a tag build that overlays the version gets the right name. The updater archive `.app.tar.gz` is packed afterwards from the same `.app`. With `--sign-only`, the script stops after step 3 and creates no `.dmg`. The script refuses to run if `signingIdentity` is not `-` or if `bundle.macOS.entitlements` is set.

A plain local `pnpm tauri build` on macOS does not run this script, so its sidecar has Hardened Runtime and no entitlements. To test the signed app, use the `.dmg` from the Release workflow, or build locally with `pnpm tauri build --bundles app` and then run `pnpm exec tsx scripts/release-macos-sign.ts --sign-only "src-tauri/target/release/bundle/macos/Easy Race Timer.app"`.

The macOS smoke test copies the `.app` out of the `.dmg` and launches it without re-signing it. Before it clears the quarantine attributes, it runs `codesign --verify --deep --strict` and checks both architectures (`arm64` and `x86_64`) of the `.app` and of `ert-server`: Hardened Runtime is on, the sidecar has exactly the two entitlements, the main binary has none, and none of `com.apple.security.cs.allow-dyld-environment-variables`, `com.apple.security.cs.disable-executable-page-protection` and `com.apple.security.get-task-allow` is present. It also checks that the `.app` and `ert-server` in the `.app.tar.gz` have the same CDHash as those in the `.dmg`.

## Check a tagged release

Install [GitHub CLI](https://cli.github.com/) for the attestation command. `sha256sum` is on Linux. On macOS, `shasum -a 256 -c checksums.txt` does the same check when `sha256sum` is not installed.

```sh
gh release download "vX.Y.Z" --repo Vihvila92/Easy-Race-Timer
sha256sum -c checksums.txt
gh attestation verify FILE \
  --repo Vihvila92/Easy-Race-Timer \
  --signer-workflow Vihvila92/Easy-Race-Timer/.github/workflows/release.yml \
  --source-ref "refs/tags/vX.Y.Z"
gh attestation verify INSTALLER \
  --repo Vihvila92/Easy-Race-Timer \
  --signer-workflow Vihvila92/Easy-Race-Timer/.github/workflows/release.yml \
  --source-ref "refs/tags/vX.Y.Z" \
  --predicate-type https://cyclonedx.org/bom
```

Replace `vX.Y.Z` with the tag. For the first attestation command, `FILE` is each installer (`.msi`, `.exe`, `.dmg`, `.AppImage`, `.deb`), each updater archive (`.tar.gz`, `.nsis.zip`, `.msi.zip`), each `.sig` file, `latest.json`, `checksums.txt` and both SBOM files. For the second, `INSTALLER` is each installer and each updater archive. That command checks the CycloneDX attestations: their subjects are those files, and their predicates are the two SBOM files. The checksum command checks every file listed in `checksums.txt`. An attestation command fails when the file was not built by this repository's Release workflow for that tag.

The `publish` job checks every `.sig` against `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` immediately before it creates the GitHub Release. The `verify` job checks them again after the release exists. A tag whose public key is still the placeholder, or whose signature does not match that key, fails before the release is created.

A dry run uploads workflow artifacts only. Those artifacts are not a GitHub Release and do not have attestations. Check them with `sha256sum -c checksums.txt` from the `release-assets` artifact.

## Bill of materials and updater files

A tagged release also includes:

- `sbom-npm.cdx.json` — CycloneDX SBOM from the pnpm lockfile, written by the locked `@cyclonedx/cdxgen` devDependency
- `sbom-cargo.cdx.json` — CycloneDX SBOM from `cargo cyclonedx` on `src-tauri/`
- `checksums.txt` — SHA-256 of every other asset
- `latest.json` and `.sig` files — Tauri updater metadata for a tagged release
- unsigned updater archives on a dry run: `.app.tar.gz`, `.AppImage.tar.gz`, `.nsis.zip` and `.msi.zip`

## Updater signing

The public key is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. The committed value is the placeholder `TODO_REPLACE_WITH_UPDATER_PUBKEY` until the repository admin generates a key pair. CI does not read a public key from a secret or an environment variable, and it does not overlay a different key at build time.

The private key is not a repository secret. The installer jobs never receive it. They pack the updater archives without signatures. Only the `sign` job can read the private key. That job runs only when a `v*` tag is pushed, and only from the GitHub Environment named `release`. A dry run (`workflow_dispatch`, including one started from a tag) does not use that environment and does not sign.

The `sign` job does not install this repository's dependencies. It checks that the tag commit is contained in `main` (`git merge-base --is-ancestor "$GITHUB_SHA" origin/main`), rejects the placeholder public key, signs a nonce and checks it against the committed public key, then runs `tauri signer sign` on the updater archives. If a GitHub Release for that tag already exists, publish stops instead of replacing the assets.

### Settings the admin must create before the first tag

These are repository settings. The workflow cannot create them.

GitHub → Settings → Environments → New environment. Name it exactly `release`.

- Required reviewers: Valtteri (`Vihvila92`). A deployment waits until he approves it.
- Deployment branches and tags: Selected tags. Allow the tag name pattern `v*` only. Do not allow any branch.
- Environment secrets on `release` (not repository secrets):
  - `TAURI_SIGNING_PRIVATE_KEY` — the private-key string printed by `pnpm tauri signer generate`
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — that key's password, or an empty value when the key has no password
- Do not create a secret named `TAURI_SIGNING_PUBLIC_KEY`.

GitHub → Settings → Rules → New ruleset, targeted at tags:

- Name: `release-tags`
- Target: tags matching `v*`
- Restrict creations to repository admins (the maintainers)
- Block force pushes of those tags
- Block deletions of those tags

A tag that is not a commit on `main` still fails in the `sign` job, which is the check the ruleset does not do by itself.

Generate the key pair on a trusted machine, not in CI:

```sh
pnpm tauri signer generate -w "$HOME/.tauri/easy-race-timer.key"
```

Replace `TODO_REPLACE_WITH_UPDATER_PUBKEY` in `src-tauri/tauri.conf.json` with the public key that command prints. Put the private key only in the `release` environment. Do not commit the private key. The first `v*` tag fails the `sign` job until that placeholder is replaced and the environment above exists.

The desktop app bundles the Node server as a sidecar (#177). The updater plugin itself is a later change (#136); the key is committed now so release signatures are pinned in git.
