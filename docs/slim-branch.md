# The `slim` branch

`slim` is a cut-down FreeTube. It keeps a small feature set that is meant to become the specification for a
Rust rewrite that runs on Windows and Linux. The less code there is here, the less the rewrite has to match.

- **Base:** upstream `development` (after 0.26.1), plus our YouTube account login and the YouTube player
  fallback (see [youtube-account-login.md](youtube-account-login.md)).
- **Platform:** Electron desktop only, in English only.

## Removed so far

| Commit | What went |
| --- | --- |
| Keep English only | Every locale except `en-US`, the geolocation files, and the language picker |
| Remove the web build | The web webpack config, the service worker, the PWA manifest, and the `dev:web` / `pack:web` scripts |
| Remove Trending, Most Popular and the region setting | The Trending and Popular pages, their menu items, caches and settings, and the region select. A landing page that no longer exists falls back to Subscriptions. |
| Remove the Shorts and Live feeds | The Shorts and Live subscription tabs and channel tabs, with their caches, DB handlers, IPC and settings |
| Remove comments, live chat, chapters, recommendations and the playlist queue | The watch-page side column, comments (including on posts), live chat, chapters, recommendations, autoplay-next, the playlist queue, and their settings and API helpers. The watch page is now full width with no theatre mode. |
| Remove the external player, proxy, parental controls and settings password | Those four settings sections and everything behind them: the external player launcher and its map, the proxy IPC and login handler, the age-restricted screen, and the settings lock. Channel links and subscribe buttons always show. A default viewing mode of Theatre or External Player falls back to Default. |
| Trim the Theme, Player, Distraction Free and Experimental settings | See [Settings slim-down, first pass](#settings-slim-down-first-pass) below |

In total, about 220 files changed and about 81,500 lines were removed.

Removed settings that are still stored in a user's settings database are ignored on load, so an existing
FreeTube profile still works.

## Kept on purpose

- Subscriptions (videos and posts), with profiles
- Search, channels, playlists (local and YouTube), history
- Posts and hashtags
- SponsorBlock and DeArrow
- The Invidious backend, with fallback to the local API
- A short list of distraction-free settings (see below)
- Data import and export
- YouTube account login and the YouTube player fallback

## Settings slim-down, first pass

Done, as agreed. General was left alone on this pass.

- **Theme:** removed Match Top Bar with Main Color, Hide FreeTube Header Logo, and Disable Smooth Scrolling
  (smooth scrolling is always on). Kept the base, main and secondary colours, UI scale, Expand Side Bar, and
  Hide Side Bar Labels.
- **Player:**
  - Removed the three scroll-over-player options, Display Play Button In Video Player, Enter Fullscreen on
    Display Rotate, Video Playback Rate Interval, and Max Video Playback Rate.
  - Playback speed is now fixed to 0.25x–2x in 0.25 steps, in the player and in the Default Playback Rate
    slider. A saved default speed outside that range is clamped and rounded.
  - Kept the screenshot options, volume, playback rate, quality, media format, subtitles by default,
    Autoplay Videos, the Fast-Forward / Rewind Interval, Default Viewing Mode, and Proxy Videos Through
    Invidious.
- **Distraction Free:**
  - Kept views, subscriber counts, live streams, upcoming premieres, hidden channels, hidden text, likes and
    dislikes, and the description.
  - Removed Hide Sharing Actions, Hide Videos on Watch, Display Titles Without Excessive Capitalisation, the
    Side Bar group (Playlists, Active Subscriptions), the Subscriptions Page group (Videos, Posts), and the
    Channel Page group (Home, Playlists, Podcasts, Shows, Posts, Featured Channels, Releases, Courses). Those
    parts of the app now always show.
- **Experimental:** Disable Hardware Acceleration moved to General. Replace HTTP Cache was removed, along with
  its in-memory image cache. The Experimental page is gone.

## Suggested further slim-down

None of this is done yet. Each item is a proposal to agree on before cutting.

### Settings pages

- **General (second pass):** remove External Link Handling, Open Deep Links In New Window, and Check for
  Updates. Keep the backend and fallback, the Invidious instance, thumbnail preference, video view type,
  landing page, search suggestions, minimize to tray, and Disable Hardware Acceleration.
- **Unchanged so far:** Subscription, Privacy, Data, SponsorBlock, and YouTube Account.
- **Settings search and section sorting:** with fewer sections these may not be worth keeping.

### Code clean-up (no change in behaviour)

- Remove the roughly 62 `process.env.IS_ELECTRON` checks in about 22 files. The app is always Electron now.
- Remove the English strings in `static/locales/en-US.yaml` for features that no longer exist (Trending,
  Shorts, comments, external player, proxy, parental controls, password, and so on).
- Remove leftover styles: for example `.externalPlayerIcon` and `.externalPlayerButton` in
  `src/renderer/scss-partials/_ft-list-item.scss`, the watch-page sidebar styles, the `topNavBarColor` rules
  in `TopNav.scss`, and the `forceTextColor` rules in `FtInput.css`.
- Simplify `Subscriptions.vue`. It always has the same two tabs now, so the visible-tab logic can go.
- Remove the player's chapter, autoplay and playlist-navigation code paths in `FtShakaVideoPlayer`. The watch
  page no longer feeds them, so they only ever see their empty defaults.
- Remove the one-time settings migrations in `src/datastores/handlers/base.js` that only matter when upgrading
  from old FreeTube versions.

### Features to consider next

These are bigger decisions, listed so they aren't lost:

- **Invidious backend:** keeping both the local API and Invidious doubles every data path (search, channels,
  playlists, video info). If the rewrite only needs the local API plus a signed-in account, removing Invidious
  would roughly halve the API layer.
- **Profiles:** these could be simplified to a single subscription list with tags, if multiple profiles aren't
  needed.
- **Posts and hashtags:** these are less used than videos and could be dropped if the rewrite doesn't plan to
  have them.
- **The DeArrow half of SponsorBlockSettings:** it could go while keeping SponsorBlock segment skipping.

## Building

The build steps are the same as for the login branch:

1. `npx -y pnpm@latest install --frozen-lockfile`
2. `npx -y pnpm@latest build`
3. The unpacked app is in `build/win-unpacked`.
