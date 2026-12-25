# Changelog

Notable changes to the QuickDictate landing page. Newest first. The format loosely
follows [Keep a Changelog](https://keepachangelog.com/). This tracks the *website*;
the app has its own changelog in [LunarWerxs/QuickDictate](https://github.com/LunarWerxs/QuickDictate/blob/main/CHANGELOG.md).

## 2026-12-25

### Changed

- **Browser app: German, Polish, Spanish, French and Japanese use a multilingual Whisper model.** The
  default model only knows English. Local AI cannot detect a language, and now says so.
- **Grey text and blue buttons have enough contrast** in the browser app.
- **The FAQ and both llms files name every request the app makes on its own**, including the daily
  configuration check and the release notes after an update.
- **Per-app profiles and the idle unload are described as they work**: you add a profile for an app,
  and the local model unloads after 10 idle minutes by default.

### Fixed

- **Browser app: letting go early no longer repeats your last dictation or leaves the microphone on.**
- **Browser app with Deepgram: the last words, punctuation and error messages arrive.**
- Space presses the button you tabbed to instead of starting the microphone.
- A blocked microphone says so and stops, instead of still showing "Listening".
- Clearing the history and resetting your rules ask first, and a failed load keeps your rules.
- The Download button has a name for screen readers on phones.

## 2026-12-22

### Changed

- **App 1.8.3 everywhere the version shows** (hero, closing line, structured data, `index.md`).

## 2026-12-19

### Changed

- **App 1.8.0 everywhere the version shows** (hero, closing line, structured data).
- **Refreshed Settings and Text replacements screenshots** to match the v1.8.0 interface with the
  new Basic/Advanced toggle and Data & Sync / System tabs.
- **Updated `llms-full.txt`** with v1.8.0 highlights.

## 2026-10-02

### Changed

- **App 1.3.0 everywhere the version shows** (hero, closing line, structured data).
- **Three offline models, not two.** Parakeet TDT v3 (524 MiB, the fastest) joins Cohere and
  Whisper in the feature card, the FAQ and its structured-data twin, the hero line, the
  pricing table, and both llms files; Whisper is now described as the broadest-language pick.

## 2026-09-27

### Changed

- **The offline section no longer says "new in v0.5.0"** under a v1.2.2 hero; it is headed
  "offline mode" and the long-session note lost its version too.
- **F13 and F14 come with the way out.** The hotkey card and the operating-systems FAQ say
  that a keyboard ending at F12 picks any key, combo or mouse button in Settings > Dictation.
- **The two Settings screenshots are drawn at their column's width and open at full size**
  in a dialog when clicked (a link to the picture without script); they were squeezed to
  340 px and unreadable.
- **The structured-data FAQ matches the visible FAQ word for word** again (five answers had
  drifted and still carried em dashes).

## 2026-09-18

### Changed

- **Site version 1.0.0** (was 0.1.0): no public project stays on a zero major (owner directive, 2026-09-18). The app version the page advertises is still synced from the latest published release.

- **Commercial use has a price.** The pricing page, the FAQ (visible and structured data),
  the feature list, `llms.txt` and `llms-full.txt` now say US$19.99 once or US$1.99 a month per
  installation, with the Connections checkout links, instead of "by separate license". Free
  for personal and other noncommercial use, unchanged.
- **Version 0.10.0** in the JSON-LD, the hero eyebrow and the closing line, synced from the
  published release.

## 2026-09-17

### Changed

- **Removed every em-dash from the visible copy.** A standing style rule that had never been
  applied to the pages already published. Each one became the punctuation that fits its
  sentence, and the rewrite was gated on the page's word-stream being identical afterwards,
  so only punctuation moved.
- **Shortened the long paragraphs.** Every visible paragraph is now under 40 words. No fact
  left the page; the second and third sentences did. The long-form still lives in `llms.txt`,
  `llms-full.txt` and the FAQ structured data.

### Added

- **A copy gate, `scripts/copy-budget.mjs`,** run by CI on every push to the page. Em-dashes
  are a hard zero; page length is a ratchet against a recorded baseline rather than a fixed
  bar, so the page can shrink but cannot creep back.

### Reverted

- **Collapsible page sections, shipped and pulled the same day.** Hiding a section's body
  behind a disclosure left the heading and a small button alone in a tall empty band, because
  the sections keep their own padding. It had been checked by measuring element boxes rather
  than by looking at it. The pages are byte-identical to before that change.

## 2026-09-10

### Changed

- **Corrected the privacy claims.** The page said "zero telemetry" in eight places (both
  social meta descriptions, a hero badge, the visible FAQ answer, the FAQPage JSON-LD,
  `llms.txt`, and `llms-full.txt` twice). That stopped being true when the app added an
  opt-in anonymized usage rollup in v0.9.0, and had always overstated the daily update
  check, which carries an anonymous install id. The badge now reads "Private by default"
  and the FAQ names exactly what leaves the machine: nothing dictated, one daily update
  check with a random install id that can be switched off, and a usage rollup that is off
  until the user turns it on. This now matches the app's own security policy, which
  documented both all along.
- Advertised version bumped to v0.9.1 (JSON-LD `softwareVersion`, hero eyebrow, closing CTA).

## 2026-09-10 (earlier)

### Changed

- Relicensing pass for the app's move to PolyForm Noncommercial 1.0.0 at v0.9.0: the last
  MIT badge became "Free for personal use", the pricing page and `llms-full.txt` now state
  the license and that releases through v0.8.0 stay MIT, and the social card was refreshed.
- Advertised version bumped to v0.9.0, with a new Settings screenshot.

## 2026-07-24

### Changed

- Refreshed the landing page for QuickDictate v0.5.0 and its fully offline Local
  provider.
- Added the Cohere Transcribe and Whisper Large v3 Turbo model choices, their
  download sizes and tradeoffs, and one-click install/select/cancel/delete details.
- Documented parallel verified model downloads, background prewarming, final-result
  feedback, queued local dictation, and the long-session memory/IO improvements.
- Updated setup, provider, privacy, and data-flow copy for the choice between six
  cloud providers and on-device transcription.
- Updated page metadata and the social share card so link previews mention cloud
  and offline speech recognition.

## 2026-07-06

First public version of the site, live at <https://quickdictate.lunarwerx.com/>.

### Added
- Single-page landing site (`index.html`) with a dark, developer-flavored design:
  hero with a live-look tray/terminal mock, feature grid, a copyable `settings.json`
  block, the six-provider strip, Settings screenshots, a privacy/data-flow diagram,
  and a footer.
- 1200×630 social share card (`assets/og-image.png`), wired into Open Graph and
  Twitter `summary_large_image` meta with absolute URLs. Source in `tools/og-card.html`.
- Themed `404.html` and a slim multi-size `favicon.ico`.
- Repo housekeeping: `LICENSE` (MIT), `.gitignore`, and this changelog.

### Changed
- Trimmed the body copy by roughly a third so it's easier to skim.
- Reworked the privacy section to describe how your audio actually flows instead of
  listing everything the app doesn't do.
- Rewrote the whole page in a warmer, human voice (fewer em-dashes, more plain talk).

### Notes
- No build step and no dependencies: the site is plain HTML with inline CSS/JS and
  makes zero external network requests. GitHub Pages serves it straight from `main`.
