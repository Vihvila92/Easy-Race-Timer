# Tiekartta

English summary is at the bottom.

## Nyt (v0.1)

Yksi kannettava ajaa kisan. Kehittäjä käynnistää sen tästä reposta. Seuralainen saa asennuspaketin GitHub-julkaisusta, kun `v*`-tagi on työnnetty. Paketti on toistaiseksi allekirjoittamaton.

## Työpöytäsovellus

Avoin versio on seuratoimitsijoille, jotka osaavat selata verkkoa ja käyttää sähköpostia. Heille ei tule komentoriviä, Dockeria eikä erillistä palvelimen asennusta.

Release-työnkulku rakentaa allekirjoittamattomat asentimet Windowsille (msi ja nsis), macOS:lle (universal dmg, ad-hoc) ja Linuxille (AppImage ja deb). Maksullinen allekirjoitus ja notarisointi eivät ole käytössä. Node-palvelin kulkee mukana sidecarina. Tarkistusohje: [release.fi.md](release.fi.md).

Kuori voi jäädä ohueksi, koska nämä ovat jo voimassa:

- Selainikkuna ja API ovat sama origin. Käyttöliittymä kutsuu vain suhteellisia polkuja `/api` ja `/ws`. Siihen ei ole kirjoitettu konetta eikä porttia.
- Kuori käynnistää sidecarin itse asettamillaan ympäristömuuttujilla. Sidecar varaa vapaan paikallisen portin ja tulostaa `ERT_READY`-rivin. Kuori avaa ikkunan kertakäyttöisellä käynnistyskoodilla.
- Kisatiedosto `ert.sqlite` on salattu SQLCipher-tiedosto sovelluksen datahakemistossa. Varmuuskopio on sama salattu tiedosto ja se kirjoitetaan `backups/`-kansioon viiden minuutin välein.
- Ensimmäinen näkymä on kolmen vaiheen ohjattu kisan luonti: nimi ja päivä, matkat, vahvistus. Sen jälkeen ohjelma ohjaa ilmoittautumisten tuontiin.
- Kehittäjän `pnpm`-komennot jäävät tähän repoon. Ne eivät ole seuralaisen polku.

Päätös: [adr/0015-desktop-installers.md](adr/0015-desktop-installers.md).

## Myöhemmin

| Versio | Sisältö |
|---|---|
| v0.2 | Usea laite, väliajat, lähiverkon synkronointi |
| v0.4 | SaaS-beta erillisessä repossa |
| v1.x | Natiivisovellukset ja juoksijaportaali |

## Desktop app

The open-source app is for club volunteers. The release workflow builds unsigned installers for Windows, macOS and Linux, and the Node server ships as a sidecar. Paid signing and notarization are not in use. Verification: [release.md](release.md).

The shell can stay thin. The UI uses same-origin relative URLs only. The shell starts the sidecar with an environment it sets itself. The sidecar binds a free local port and prints `ERT_READY`, and the shell opens the window with a single-use launch code. Data is an encrypted SQLCipher file in the app data directory, with encrypted backups every five minutes. The first screen is a three-step wizard that creates the race. Volunteers do not use a terminal, Docker, or a separate server install.
