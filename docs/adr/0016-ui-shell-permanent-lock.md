# ADR 0016: Permanently locked UI shell (Apple HIG, slots A–E)

- Status: Accepted and permanently locked by the product owner
- Date: 2026-12-17
- Implementation: Not started. This ADR records the decided target shell. The shell described here is not implemented yet.
- Related: [ADR 0008](0008-anonymisointi-ja-pienet-ryhmat.md) (Anonymization and small groups), [ADR 0011](0011-design-foundation.md) (Shared UI foundation), [ADR 0012](0012-spdx-and-source-link.md) (SPDX headers and a versioned source link), [ADR 0013](0013-key-management.md) (Key management for the encrypted race file), [ADR 0015](0015-desktop-installers.md) (Desktop installers and the Node sidecar)

## Context

The first macOS installer test (2026-12-17) showed that the desktop app lacked a unified application shell: `.wizard-shell { display: block; }` removed the sidebar grid, and the dark theme used a flat `#000000` background without surface hierarchy. At the same time, the same base layout must scale directly from the local-first desktop app to the future paid Cloud SaaS version (multiple clubs, user accounts, cloud sync) without redesigning the interface.

## Decision

The UI shell described in this ADR is permanently locked as the base UI shell for Easy Race Timer. This ADR is the complete definition of that shell.

Everything in this section is a requirement for the target shell. It does not describe the current user interface. The labels below are the Finnish and English labels of the target shell.

### 1. Fixed slots (A–E)

All desktop views share the same 2-column Apple HIG application shell (`248px` sidebar and workspace), with responsive inner grids on narrow desktop (`768–1199px`) and a dedicated mobile layout below `768px` (verified at `375px`). The local desktop app and the future Cloud SaaS version use the same shell. Content inside a slot may differ between the two modes, but the slots stay in the same place and slot B keeps the same items.

- **Slot A (Sidebar header):** Application mark and name, followed by the club and race switcher. The switcher shows the club name and the active race. Its menu switches the race, opens the list of all races and creates a new race (`+ Luo kisa` / `+ Create race`). In Cloud SaaS mode the same menu also selects the club.
- **Slot B (Primary sidebar navigation):** Fixed 7-item navigation in this exact order:
  1. `Kisat` (`Races`)
  2. `Yleiskuva` (`Overview`)
  3. `Ilmoittautuneet` (`Entries`, with participant count badge)
  4. `Ajanotto` (`Timing`, with active status dot)
  5. `Tulokset` (`Results`)
  6. `Tilastot` (`Statistics`)
  7. `Tuonti` (`Import`)
- **Slot C (Sidebar footer):** Storage or sync status (`Paikallinen` / `Local`, or `Pilvi` / `Cloud` in Cloud SaaS mode), `Asetukset` (`Settings`), and the user or mode indicator (`Paikallinen käyttö` / `Local mode`, or the signed-in user in Cloud SaaS mode).
- **Slot D (Workspace header bar):** View title and context subtitle on the left; primary view actions on the right (for example, `+ Luo kisa` in `Kisat`, `Arkistoitu · Vain luku` and `Palauta aktiiviseksi` on an archived race, and `Vie tilastot (CSV)` in `Tilastot`).
- **Slot E (Workspace):** Scrollable view content cards with consistent `20px` vertical spacing on desktop and `16px` on mobile, `tabular-nums` for clocks, results, and statistics, and a three-tier surface hierarchy in both themes (never flat `#000000`):
  - **Dark theme surfaces:** `#161618` (window) / `#1f1f22` (sidebar/secondary) / `#252529` (card/elevated)
  - **Light theme surfaces:** `#f5f5f7` (window) / `#ececef` (sidebar/secondary) / `#ffffff` (card/elevated)

The locked shell shows the source link required by [ADR 0012](0012-spdx-and-source-link.md) at the end of slot E in every view.

The window surface is the background of slots D and E. The sidebar surface is used for slots A–C and for the mobile top header and bottom bar. The card surface is used for content cards and menus.

The start view of the locked shell is `Yleiskuva`. `Asetukset` opens from slot C and is shown in slots D and E. It is not an eighth slot B item. Views that exist today and are not in slot B move inside one of the seven slot B views or inside `Asetukset`.

### 2. Responsive rules and locked UI terminology

- **Narrow desktop (`768–1199px`):** The sidebar stays in place. Rows of four metric cards and the four race-day step cards adapt to 2×2, wide tables switch to cards, and the timing clock and finish entry stack vertically. A process-flow diagram stacks when its container is narrower than `940px`. Filters, including the Cloud SaaS club filter in `Kisat`, wrap or shrink so that no view has horizontal overflow.
- **Mobile (below `768px`, verified at `375px`):**
  - **Top header:** Storage or sync status from slot C, the slot A race switcher with the `Asetukset` (`Settings`) icon beside it, and below them the slot D view title, subtitle and actions.
  - **Bottom navigation bar:** Clean 7-column bar (`repeat(7, minmax(0, 1fr))`) matching the 7 Slot B views.
- **Locked navigation terminology (FI / EN):**
  - Desktop sidebar (Slot B) and view title: `Ilmoittautuneet` / `Entries` (`nav.entries` and `entries.title`).
  - Mobile bottom bar (short label): `Osallistujat` / `Entries` (`nav.entriesShort`).

### 3. Functional boundaries in the shell

- **Race management (`Kisat` and `Luo kisa`):** Active and upcoming races (`Aktiiviset ja tulevat`) plus archive (`Arkisto`), search, 3-step `Luo kisa` wizard (`Perustiedot`, `Matkat ja lähdöt`, `Tarkistus ja luonti`) shown inside slots D and E, and in Cloud SaaS mode club filtering and grouping by club.
- **Archive and personal-data anonymization kept separate:**
  - `Arkistoitu · Vain luku` (`Archived · Read-only`) locks editing and timing while keeping results and statistics readable; an archived race can be restored to active from Slot D. The read-only state does not block the retention run or the erasure of a person's personal data ([#239](https://github.com/Vihvila92/Easy-Race-Timer/issues/239)).
  - The separate `Anonymisoi henkilötiedot` (`Anonymize personal data`, without the `(GDPR)` acronym in the volunteer UI button label) action applies to one archived race. It permanently and irreversibly clears the identifying data of that race's entries and unlinks them from `person`, even if the race is later restored to active. A `person` row is deleted only when no other race still links to it ([ADR 0006](0006-henkilo-osallistuminen-suostumus.md)).
  - The removed data is the full [ADR 0008](0008-anonymisointi-ja-pienet-ryhmat.md) set: names, dates and years of birth, emails and contact details, bib numbers and `club_raw` values. It also includes guardian details wherever they are stored, including consent records, nationality, identifying values and free text in the audit and correction log, and identifying free text and stored age on the entry. Data stored on a `person` row, and on consent records linked to it, is removed when that row is deleted. Before bib numbers are cleared, placements are frozen into `result_order`, and identifying remarks retain only `"Siirretty lähtö"` without duration.
  - Restoring a backup taken before the action reapplies the anonymization before the restored data is opened. This also applies when the `person` row was kept for another race.
  - Retained statistics (finish times, category distributions, participant counts) use the full ADR 0008 publication filter in public views and exports (`k = privacy_min_group_size`, default `3`), including its complementary merge of the next smallest cell. Internal annual statistics remain exact.
  - The detailed field list and behaviour are defined in the implementation spec for this action, which gets its own security review.
- **Statistics (`Tilastot`):** Multi-year comparison (year, distance, and Cloud SaaS club filters), KPI cards, lightweight inline SVG chart with no heavy external charting library, and CSV export.
- **Accessibility and touch targets:** WCAG 2.2 AA (`0` axe violations) in both themes, all touch targets `>= 44px`, and `0px` horizontal overflow across `1280px`, `900px`, `768px`, and `375px`.

### 4. About information and views before the workspace

- **About information:** The content of the current `/about` view moves into `Asetukset`. `Asetukset` keeps the version, the source revision, the source link and the license notice required by ADR 0012, and stays reachable before the first race is created. The planned update check ([#136](https://github.com/Vihvila92/Easy-Race-Timer/issues/136)) and the planned return to the previous version ([#155](https://github.com/Vihvila92/Easy-Race-Timer/issues/155)) sit on the `Versio` (`Version`) row of `Asetukset`. The planned update offer appears in slot E of the start view.
- **Views before the workspace:** Every view that the user must go through before the workspace can be opened uses one shared standalone frame: a single centered view without race navigation. No other view uses it. Examples are:
  - the startup loading view;
  - the PIN gate;
  - the view shown when the app cannot connect;
  - the planned race-file restore view ([#137](https://github.com/Vihvila92/Easy-Race-Timer/issues/137)), which appears when the race file was saved by a newer version of the app;
  - the proposed key-management lock view, setup view and recovery-key gate view ([ADR 0013](0013-key-management.md), [#131](https://github.com/Vihvila92/Easy-Race-Timer/issues/131));
  - the sign-in view of the future Cloud SaaS version.

  The standalone frame is a shared design-system component, keeps the chosen language and theme, uses the same surface hierarchy, and shows the source link required by ADR 0012. The race-creation wizard is part of the workspace and is shown inside the shell.

### 5. Permanent lock rule (change boundary)

- **Allowed without product owner approval:** Minor visual polish, copy refinements approved by the documentation owner, and clean reuse of shared design-system components and tokens ([ADR 0011](0011-design-foundation.md), `pnpm check:lean`) within the locked slots.
- **Forbidden without the product owner's explicit approval:** Moving, removing, or merging slots A–E; changing the Slot B navigation structure; diverging the Local and Cloud SaaS shell structures; abandoning the Apple HIG surface hierarchy; or bypassing the shell with ad-hoc `.wizard-shell` overrides.

## Consequences

- Until the locked shell is implemented, UI changes may stay in the current frame. They must not introduce another shell, and new components are built so that they can move into the locked shell. Once the locked shell is implemented, every workspace view uses it.
- Every UI or frontend task brief references this ADR.
- Shell and component changes update the design-system documentation and `#/preview` in the same pull request ([ADR 0011](0011-design-foundation.md)).
- The UI reviewer and the QA reviewer check every UI pull request against this ADR. Before the locked shell is implemented, they verify that the change does not conflict with the target shell. Once the locked shell is implemented, they verify that slots A–E and the locked base structure are preserved, and any deviation from the locked shell is a blocking finding.
- The UI lock check for a change to the locked shell confirms that:
  - slots A–E keep their places and contents, and slot B keeps its seven items in order;
  - local and Cloud SaaS modes share the same structure;
  - both themes use the three-tier surface hierarchy;
  - the narrow desktop and mobile rules hold;
  - the standalone frame is used only by views that must be completed before the workspace can be opened;
  - the source link is shown at the end of slot E and in the standalone frame;
  - the accessibility, touch target and overflow requirements in section 3 are met.
