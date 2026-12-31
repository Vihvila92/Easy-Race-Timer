# Julkaisun asentimet

Suomenkieliset ohjeet latauksen tarkistamiseen. English: [release.md](release.md).

Release-työnkulku (`.github/workflows/release.yml`) rakentaa työpöytäohjelman kolmelle käyttöjärjestelmälle.

| Käynnistys | Tulos |
|---|---|
| Actions → Release → Run workflow | Kuivaharjoitus. Asentimet ovat työnkulun artefakteja. GitHub-julkaisua ei tehdä. |
| Pull request, joka muuttaa sidecaria, savutestiä, julkaisuskriptejä, pakettiluetteloa, lukitustiedostoa, Node- tai Rust-työkaluketjua, `src-tauri/`-hakemistoa tai tätä työnkulkua | Asenninmatriisi (Linux, macOS universal, Windows) ja sidecarin savutesti. Ei `release`-ympäristöä, ei päivityksen allekirjoitusta eikä GitHub-julkaisua. |
| Työnnetty `v*`-tagi, esimerkiksi `v0.1.0` | GitHub-julkaisu, jossa ovat asentimet, päivitystiedostot, tarkistussummat ja SBOM:t. |

Kuivaharjoituksen tiedostot ovat ajon sivulla artefakteissa `installers-linux`, `installers-macos`, `installers-windows` ja yhdistetyssä `release-assets`-artefaktissa. `release-assets` sisältää myös `checksums.txt`-tiedoston ja molemmat SBOM:t. Pull requestin artefaktit ovat vain `installers-linux`, `installers-macos` ja `installers-windows`. Se ei aja SBOM-, bundle-, sign-, publish- eikä verify-työtä.

## Paketit

| Järjestelmä | Tiedostot |
|---|---|
| Windows | `.msi` ja NSIS-`.exe` |
| macOS | universal-`.dmg`, ad-hoc-allekirjoitus (`signingIdentity` on `-`). Ei notarisointia. |
| Linux | `.AppImage` ja `.deb` |

Maksullista Applen notarisointia tai Windowsin varmennetta ei käytetä. Tässä mielessä asentimet ovat allekirjoittamattomia.

### macOS Gatekeeper

Jos macOS ilmoittaa, että ohjelma vahingoittaa tietokonettasi tai että ohjelma on vaurioitunut, älä avaa ohjelmaa. Jos macOS ilmoittaa, ettei ohjelmaa voi avata, koska kehittäjää ei voida varmistaa, sulje varoitus. Ohita tämä varoitus vain, jos latasit asentimen projektin omasta GitHub-tietovarastosta (`Vihvila92/Easy-Race-Timer`), saman tietovaraston `main`-haaran ajon CI-artefaktista tai projektin itse ylläpitämästä testikanavasta. Jos käytössä on macOS 15 tai uudempi, avaa **System Settings** (suomeksi **Järjestelmäasetukset**), valitse **Privacy & Security** (suomeksi **Tietosuoja ja suojaus**) ja selaa alas kohtaan **Security** (suomeksi **Suojaus**). Valitse **Open Anyway** (suomeksi **Avaa kuitenkin**). Jos siinä näkyy sen sijaan **Open** (suomeksi **Avaa**), valitse ensin se ja sitten **Open Anyway** / **Avaa kuitenkin**. Anna kirjautumissalasanasi ja valitse **OK**. Jos varoitus tulee uudelleen näyttöön, valitse **Open** / **Avaa**. Painike **Open Anyway** / **Avaa kuitenkin** on käytettävissä noin tunnin sen jälkeen, kun olet yrittänyt avata ohjelman. Jos et näe sitä, yritä avata ohjelma uudelleen ja palaa näihin asetuksiin. Jos käytössä on macOS 14 tai aiempi, napsauta ohjelmaa oikealla painikkeella ja valitse **Open** / **Avaa**, sitten uudelleen **Open** / **Avaa**. Tämän jälkeen ohjelma aukeaa kaksoisnapsauttamalla.

### Windows SmartScreen

Jos Windows SmartScreen ilmoittaa tuntemattomasta ohjelmasta, valitse **More info** (suomeksi **Lisätietoja**) ja sitten **Run anyway** (suomeksi **Suorita silti**).

### Windowsin sidecarin allekirjoitus

Paketoitu `ert-server`-sidecar käännetään Windowsin `node.exe`-tiedoston kopion pohjalta. Node.js:n virallisessa `node.exe`-tiedostossa on Authenticode-allekirjoitus. Kun sovellus lisätään `postject`-työkalulla, tiedosto muuttuu, jolloin alkuperäinen allekirjoitus ei enää vastaisi tiedostoa ja Windows ilmoittaisi tilaksi `HashMismatch`. Siksi sidecarin käännös poistaa allekirjoituksen kopiosta komennolla `signtool remove /s` ennen `postject`-vaihetta. Windowsin sidecaria ei allekirjoiteta uudelleen. Release-työnkulun Windowsin `installers`-ajo tarkistaa `Build Tauri bundles` -vaiheen jälkeen, että jokaisen käännetyn sidecarin tila on `NotSigned`. Tämä vaihe kääntää sidecarin uudelleen `beforeBuildCommand`-asetuksen kautta, joten tarkistus koskee paketointiin käytettyä sidecaria. Ajo epäonnistuu, jos jonkin sidecarin tila on muu tai jos yhtään sidecaria ei käännetty.

Voit tarkistaa asennetun sidecarin allekirjoituksen ajamalla PowerShellissä komennon `Get-AuthenticodeSignature` ja antamalla sille asennetun `ert-server.exe`-tiedoston polun. Tilan pitäisi olla `NotSigned`.

`signtool.exe` kuuluu Windows SDK:hon. Käännös etsii tiedostoa polusta `%ProgramFiles(x86)%\Windows Kits\10\bin\<versio>\x64\signtool.exe` ja käyttää uusinta SDK-versiota, joka sisältää tämän tiedoston. Se ei etsi tiedostoa `PATH`-polusta. Jos tiedostoa ei löydy, `pnpm build:sidecar` pysähtyy virheeseen `signtool.exe was not found`, jossa kerrotaan etsitty sijainti. Sidecarin paikallinen kääntäminen Windowsissa vaatii siis Windows SDK:n. Jos tämä virhe tulee, asenna Windows SDK tai muuta sen asennusta niin, että allekirjoitustyökalut ovat mukana, ja aja käännös uudelleen. Windows SDK:ta ei tarvita käännettäessä macOS:ssä tai Linuxissa eikä julkaistun sovelluksen asentamiseen tai käyttöön.

### macOS:n Hardened Runtime ja sidecar

Paketoitu `ert-server`-sidecar on Node.js:n yksittäinen suoritettava tiedosto. Hardened Runtimen alla se tarvitsee kaksi entitlement-oikeutta: `com.apple.security.cs.allow-jit` V8:n JIT-kääntäjää varten ja `com.apple.security.cs.disable-library-validation`, jotta se voi ladata ajonaikana purkamansa natiivimoduulit. Ohjelman pääbinääri ei saa entitlement-oikeuksia. `com.apple.security.cs.disable-library-validation` on väliaikainen ratkaisu ad-hoc-allekirjoitusta varten, ja se on poistettava, jos projekti siirtyy Developer ID -allekirjoitukseen.

Taurin paketointi allekirjoittaa jokaisen sidecarin uudelleen, ja sillä on vain yksi yhteinen entitlement-asetus, `bundle.macOS.entitlements`. Siksi ennen paketointia tehty sidecarin allekirjoitus ei säily. Release-työnkulku rakentaa macOS:llä vain `.app`-paketin (`--bundles app`) ja ajaa sille sen jälkeen skriptin `scripts/release-macos-sign.ts`. Skripti:

1. allekirjoittaa tiedoston `Contents/MacOS/ert-server` ad-hoc-allekirjoituksella käyttäen valitsinta `--options runtime` ja tiedostoa `src-tauri/sidecar-entitlements.plist`;
2. allekirjoittaa `.app`-paketin uudelleen ad-hoc-allekirjoituksella ja valitsimella `--options runtime`, ilman entitlement-oikeuksia ja ilman `--deep`-valitsinta;
3. tarkistaa tuloksen komennolla `codesign --verify --deep --strict`;
4. luo `.dmg`-tiedoston `hdiutil`-komennolla samasta `.app`-paketista ja lisää siihen linkin kansioon `/Applications`.

`.dmg` tallennetaan polkuun `bundle/dmg/<tuote>_<versio>_universal.dmg`, joka on sama nimi kuin Taurin aiemmin käyttämä. Versio luetaan rakennetun ohjelman `CFBundleShortVersionString`-kentästä, joten tagikäännös, joka korvaa version, saa oikean nimen. Päivitysarkisto `.app.tar.gz` pakataan sen jälkeen samasta `.app`-paketista. Valitsimella `--sign-only` skripti pysähtyy vaiheen 3 jälkeen eikä luo `.dmg`-tiedostoa. Skripti kieltäytyy ajamasta, jos `signingIdentity` ei ole `-` tai jos `bundle.macOS.entitlements` on asetettu.

Pelkkä paikallinen `pnpm tauri build` macOS:llä ei aja tätä skriptiä, joten sen sidecarissa on Hardened Runtime mutta ei entitlement-oikeuksia. Kun haluat kokeilla allekirjoitettua ohjelmaa, käytä Release-työnkulun `.dmg`-tiedostoa tai käännä paikallisesti komennolla `pnpm tauri build --bundles app` ja aja sen jälkeen `pnpm exec tsx scripts/release-macos-sign.ts --sign-only "src-tauri/target/release/bundle/macos/Easy Race Timer.app"`.

macOS:n savutesti kopioi `.app`-paketin `.dmg`-tiedostosta ja käynnistää sen allekirjoittamatta sitä uudelleen. Ennen karanteenimääreiden poistoa se ajaa komennon `codesign --verify --deep --strict` ja tarkistaa `.app`-paketin ja `ert-server`-tiedoston molemmat arkkitehtuurit (`arm64` ja `x86_64`): Hardened Runtime on päällä, sidecarilla on täsmälleen nuo kaksi entitlement-oikeutta, pääbinäärillä ei ole yhtään, eikä mukana ole mitään oikeuksista `com.apple.security.cs.allow-dyld-environment-variables`, `com.apple.security.cs.disable-executable-page-protection` ja `com.apple.security.get-task-allow`. Se tarkistaa myös, että `.app.tar.gz`-arkiston `.app`-paketilla ja `ert-server`-tiedostolla on sama CDHash kuin `.dmg`-tiedoston sisällä olevilla.

## Tarkista tagattu julkaisu

Attestaation tarkistus tarvitsee [GitHub CLI:n](https://cli.github.com/). `sha256sum` on Linuxissa. macOS:lla sama tarkistus on `shasum -a 256 -c checksums.txt`, jos `sha256sum` puuttuu.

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

Vaihda `vX.Y.Z` tagiin. Ensimmäisessä attestaatiokomennossa `FILE` on kukin asennin (`.msi`, `.exe`, `.dmg`, `.AppImage`, `.deb`), kukin päivitysarkisto (`.tar.gz`, `.nsis.zip`, `.msi.zip`), kukin `.sig`-tiedosto, `latest.json`, `checksums.txt` ja molemmat SBOM-tiedostot. Toisessa komennossa `INSTALLER` on kukin asennin ja kukin päivitysarkisto. Se tarkistaa CycloneDX-attestaatiot: kohteena ovat nämä tiedostot ja predikaattina molemmat SBOM-tiedostot. Tarkistussummakomento tarkistaa jokaisen `checksums.txt`-tiedostossa luetellun tiedoston. Attestaatiokomento epäonnistuu, jos tiedostoa ei ole rakentanut tämän tietovaraston Release-työnkulku kyseiselle tagille.

`publish`-työ tarkistaa jokaisen `.sig`-tiedoston tiedostossa `src-tauri/tauri.conf.json` olevaa avainta `plugins.updater.pubkey` vasten heti ennen GitHub-julkaisun luontia. `verify`-työ tarkistaa ne uudelleen julkaisun jälkeen. Tagi, jonka julkinen avain on yhä paikkamerkki tai jonka allekirjoitus ei täsmää siihen avaimeen, epäonnistuu ennen julkaisun luontia.

Kuivaharjoitus lataa vain työnkulun artefakteja. Ne eivät ole GitHub-julkaisu, eikä niillä ole attestaatioita. Tarkista ne komennolla `sha256sum -c checksums.txt` artefaktista `release-assets`.

## Materiaaliluettelot ja päivitystiedostot

Tagattu julkaisu sisältää lisäksi:

- `sbom-npm.cdx.json` — CycloneDX-SBOM pnpm-lukkotiedostosta, lukitulla `@cyclonedx/cdxgen`-kehitysriippuvuudella
- `sbom-cargo.cdx.json` — CycloneDX-SBOM komennolla `cargo cyclonedx` hakemistosta `src-tauri/`
- `checksums.txt` — jokaisen muun tiedoston SHA-256
- `latest.json` ja `.sig`-tiedostot — Taurin päivityksen metadata tagatussa julkaisussa
- kuivaharjoituksessa allekirjoittamattomat päivitysarkistot: `.app.tar.gz`, `.AppImage.tar.gz`, `.nsis.zip` ja `.msi.zip`

## Päivityksen allekirjoitus

Julkinen avain on `plugins.updater.pubkey` tiedostossa `src-tauri/tauri.conf.json`. Commitoitu arvo on paikkamerkki `TODO_REPLACE_WITH_UPDATER_PUBKEY`, kunnes tietovaraston ylläpitäjä luo avainparin. CI ei lue julkista avainta salaisuudesta eikä ympäristömuuttujasta, eikä se vaihda avainta käännöksen aikana.

Yksityinen avain ei ole tietovaraston salaisuus. Asennintyöt eivät saa sitä. Ne pakkaavat päivitysarkistot ilman allekirjoituksia. Vain `sign`-työ lukee yksityisen avaimen. Työ käynnistyy vain, kun `v*`-tagi työnnetään, ja vain GitHub-ympäristöstä nimeltä `release`. Kuivaharjoitus (`workflow_dispatch`, myös tagista käynnistetty) ei käytä tuota ympäristöä eikä allekirjoita.

`sign`-työ ei asenna tämän tietovaraston riippuvuuksia. Se tarkistaa, että tagin commit sisältyy haaraan `main` (`git merge-base --is-ancestor "$GITHUB_SHA" origin/main`), hylkää paikkamerkin, allekirjoittaa nonce-tiedoston ja vertaa sen commitoidun julkisen avaimen kanssa, ja ajaa sitten `tauri signer sign` päivitysarkistoille. Jos tagille on jo GitHub-julkaisu, julkaisu pysähtyy eikä korvaa tiedostoja.

### Asetukset, jotka ylläpitäjän on luotava ennen ensimmäistä tagia

Nämä ovat tietovaraston asetuksia. Työnkulku ei luo niitä.

GitHub → Settings → Environments → New environment. Nimeksi täsmälleen `release`.

- Required reviewers: Valtteri (`Vihvila92`). Julkaisu odottaa, kunnes hän hyväksyy sen.
- Deployment branches and tags: Selected tags. Salli vain tagin nimikuvio `v*`. Älä salli haaroja.
- Ympäristön `release` salaisuudet (eivät tietovaraston salaisuuksia):
  - `TAURI_SIGNING_PRIVATE_KEY` — komennon `pnpm tauri signer generate` tulostama yksityinen avain
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — avaimen salasana, tai tyhjä arvo, jos avaimella ei ole salasanaa
- Älä luo salaisuutta nimeltä `TAURI_SIGNING_PUBLIC_KEY`.

GitHub → Settings → Rules → New ruleset, kohteena tagit:

- Nimi: `release-tags`
- Kohde: tagit, jotka vastaavat kuviota `v*`
- Rajoita luonti tietovaraston ylläpitäjille
- Estä näiden tagien force-push
- Estä näiden tagien poisto

Tagi, jonka commit ei ole haarassa `main`, epäonnistuu silti `sign`-työssä. Sitä sääntöjoukko ei yksin tarkista.

Luo avainpari luotetulla koneella, ei CI:ssä:

```sh
pnpm tauri signer generate -w "$HOME/.tauri/easy-race-timer.key"
```

Korvaa `src-tauri/tauri.conf.json`-tiedoston `TODO_REPLACE_WITH_UPDATER_PUBKEY` komennon tulostamalla julkisella avaimella. Tallenna yksityinen avain vain `release`-ympäristöön. Älä commitoi yksityistä avainta. Ensimmäinen `v*`-tagi epäonnistuu `sign`-työssä, kunnes paikkamerkki on vaihdettu ja yllä oleva ympäristö on olemassa.

Työpöytäsovellus sisältää Node-palvelimen sidecarina (#177). Päivityslisäosa tulee myöhemmin (#136); avain commitoidaan nyt, jotta julkaisun allekirjoitus on kiinnitetty gitiin.
