# FreeTube YouTube Account Login: Design and Implementation

As of 2026-12-11

## Overview

This fork of FreeTube can sign in to a YouTube/Google account, so requests to YouTube are made as a signed-in user. Everything else stays local: subscriptions, history and playlists are still stored only in FreeTube's own databases and are never synced to the account.

The feature is off until you sign in. It only affects the built-in (Local) API in the desktop app. Invidious and the web build are untouched.

**Why it exists:** YouTube treats signed-out clients more strictly. Sending a real account's cookies makes FreeTube's requests look like a normal signed-in YouTube session when loading videos.

**Where the code lives:** branch `login-0.26.1` of [russellmm/FreeTube](https://github.com/russellmm/FreeTube/tree/login-0.26.1), on top of the upstream FreeTube 0.26.1 release (tag `v0.26.1-beta`). The app reports version 0.26.1.

| Commit | Date | Change |
| --- | --- | --- |
| `dd86ba7ff` | 2026-12-09 | Optional YouTube player fallback |
| `23492fbc1` | 2026-12-08 | README section for the login feature |
| `284db019c` | 2026-12-08 | Fix channel pages crashing when signed in |
| `e1485f437` | 2026-12-05 | Browser discovery for Linux and macOS sign-in |
| `42f5e3b8a` | 2026-12-05 | Optional YouTube account login (the main change) |

Dates are when each change was first written. The fix for the playback 403 is not in this list because it is part of upstream 0.26.1 itself.

**Branch history:** the work started on branch [`youtube-account-login`](https://github.com/russellmm/FreeTube/tree/youtube-account-login), which sits on upstream's unreleased `development` branch and still exists unchanged. On 2026-12-11 our commits were re-applied on top of the 0.26.1 release as `login-0.26.1`, so the commit IDs differ between the two branches. Upstream publishes releases on a separate release branch, so merging a release into a `development`-based branch causes many needless conflicts. Re-applying our commits on the release tag avoids that. Upstream changes made on `development` after 0.26.0 are not in `login-0.26.1` until upstream releases them.

## Using it

Everything is in **Settings → YouTube Account**. There are two ways to sign in.

**Sign in with Chrome / Edge** (recommended)

1. Click **Sign in with Chrome / Edge**. FreeTube opens your installed browser with its own separate profile, on the Google sign-in page.
2. Sign in, pick the Google account and the YouTube channel (brand accounts work), and check that YouTube loads.
3. Back in FreeTube, click **Finish sign in**. FreeTube closes that browser, reads the youtube.com cookies from its profile, and saves them. If you closed the browser yourself, **Finish sign in** still works.

**Import cookies.txt** (fallback)

Use this when no supported browser is found. Export your youtube.com cookies in Netscape `cookies.txt` format while signed in, then pick the file. It must contain the `SAPISID` or `__Secure-3PAPISID` cookie, or the import is refused.

**Once signed in**

| Control | What it does |
| --- | --- |
| Use account for playback and requests | Turns the account on or off without signing out. It turns on automatically after sign-in or import. |
| Delete watch history on the YouTube account | Permanently clears the history stored on the YouTube account, after a confirmation. FreeTube's local history is not touched. |
| Sign out | Deletes the stored cookies and the sign-in browser profile, and turns the account off. |
| Use YouTube's player when FreeTube's player fails | Off by default. See [YouTube player fallback](#youtube-player-fallback). |

## Architecture

All account logic runs in Electron's main process. The FreeTube window only asks for status and actions over IPC, and every YouTube request picks up the cookies on its way out.

![account.js hands the stored cookies to every YouTube request](images/youtube-account-login-architecture.png)

Sign-in cookies come from the separate browser through a private DevTools pipe and are saved encrypted. On each YouTube request, the request filter in `index.js` adds the Cookie header from `account.js`. The Local API also fetches the cookie over IPC, so youtubei.js can compute the `SAPISIDHASH` authorization header.

## How it was added

The feature touches 9 files, about 760 added lines. Two new main-process modules hold all the account logic; the other changes connect it to FreeTube's existing request pipeline and settings screen.

| File | Change | Lines |
| --- | --- | --- |
| `src/main/account.js` | New. Sign-in flow, cookie storage, cookies.txt import, sign-out | +274 |
| `src/main/accountBrowser.js` | New. Finds, opens, closes and reads cookies from the sign-in browser | +243 |
| `src/renderer/components/AccountSettings/AccountSettings.vue` | New. The settings panel | +150 |
| `src/renderer/helpers/api/local.js` | Pass the cookie to youtubei.js; history clearing; channel fix | +49 / −7 |
| `src/main/index.js` | Add the Cookie header to YouTube requests; IPC handlers | +29 / −4 |
| `src/constants.js` | 7 new IPC channel names | +8 |
| `src/preload/interface.js` | Expose the 7 calls to the renderer | +8 |
| `src/renderer/views/Settings/Settings.vue` | Register the YouTube Account section | +6 |
| `static/locales/en-US.yaml` | Section title, description, "Signed in." | +4 |

### src/main/account.js and src/main/accountBrowser.js

All account state lives here, in the Electron main process, so the renderer never holds the stored cookies on disk.

- **Sign-in:** `signIn()` finds a Chromium-based browser and opens it as a completely normal window, with a separate `--user-data-dir` profile and no remote control, on Google's sign-in page for YouTube.
- **Finish:** `finishSignIn()` closes that window gracefully (on Windows `taskkill` without `/F`, elsewhere `SIGTERM`) so the browser saves its cookies. It then reopens the same profile with `--headless --remote-debugging-pipe` on `about:blank`, calls `Storage.getCookies`, keeps only youtube.com cookies, and closes it with `Browser.close`.
- **Browser code:** finding, opening, closing and reading the browser live in `accountBrowser.js`, which has no Electron imports so it can be tested on its own.
- **Browser search:** Windows checks Chrome, Edge and Brave under Program Files and LocalAppData. macOS checks `/Applications` for Chrome, Edge, Brave and Chromium. Linux checks common paths, then `PATH`, for Chrome, Chromium, Edge, Brave and Vivaldi.
- **Import:** `parseCookiesTxt()` reads Netscape format and keeps only youtube.com cookies.
- **Signed-in test:** an account counts as signed in when a non-expired `SAPISID` or `__Secure-3PAPISID` cookie is present.
- **Cookie header:** `getAccountCookieHeader()` returns the header, or `null` when the account is off. If only `__Secure-3PAPISID` exists, it is also sent as `SAPISID`, because youtubei.js looks for that name.

### src/main/index.js

FreeTube already rewrites headers on outgoing YouTube requests in `onBeforeSendHeaders`. The handler became `async` and now:

- On `youtube.com/youtubei/` (InnerTube API) calls: sets `Cookie` to the account cookie and `X-Youtube-Bootstrap-Logged-In: true`. Before, that header was always `false`.
- On watch-page and home-page HTML requests: uses the account cookie instead of FreeTube's usual `X-Cookie`.
- Registers 7 IPC handlers that call into `account.js`.

### src/constants.js and src/preload/interface.js

Seven IPC channels: status, sign in, finish sign in, import cookies, sign out, set enabled, get cookie. The preload exposes each as `window.ftElectron.account*()`.

### src/renderer/helpers/api/local.js

- `refreshAccountCookie()` asks the main process for the cookie before each session is created.
- `createSession()` passes it to youtubei.js as `cookie`, and `buildSessionFromYtConfig()` passes it to the `Session` constructor. youtubei.js uses it to compute the `SAPISIDHASH` authorization header.
- `clearLocalAccountWatchHistory()` checks the session is logged in, then calls youtubei.js `getHistory().clearWatchHistory()`.

### Settings UI

`AccountSettings.vue` shows the sign-in buttons, the on/off switch, the delete-history button with a confirmation prompt, and status messages from the main process. `Settings.vue` adds it as a "YouTube Account" section with a `user-lock` icon. Only the title, description and "Signed in." are translated; the button labels are still hard-coded English.

## Security and storage

The stored cookies are encrypted with the operating system's secure storage, and only FreeTube's own pages can ask for them. They are full account credentials, so anyone who can run code as you could reuse them.

**Files**, all in FreeTube's user data folder (`%APPDATA%\FreeTube` on Windows):

| File | Contents |
| --- | --- |
| `account-cookies.bin` | The youtube.com cookies, encrypted with Electron `safeStorage` (DPAPI on Windows) |
| `account.json` | Whether the account is turned on |
| `account-browser-profile\` | The separate browser profile used for sign-in |

**Safeguards in the code**

- If secure storage isn't available, FreeTube refuses to save the cookies rather than writing them in plain text.
- The IPC call that returns the cookie checks `isFreeTubeUrl()` on the calling frame, so embedded or third-party pages can't fetch it.
- Only cookies for youtube.com and its subdomains are kept; other Google cookies from the sign-in browser are thrown away.
- Sign-in uses its own browser profile, so it never touches your normal Chrome or Edge profile.
- The sign-in window runs with no remote control at all. Cookies are read afterwards by a short-lived headless browser over a private pipe (`--remote-debugging-pipe`) that only FreeTube holds. No network port is opened at any point, so no other program or web page can connect.

**Things to know**

- The browser profile folder still holds a signed-in Google session after sign-in. Sign out deletes it.

## Bugs and fixes

Three bugs and one security issue have been fixed. First, channel pages crashed while signed in (commit `284db019c`, 2026-12-08).

**Symptom:** opening a channel's Videos tab showed `Local API Error: TypeError: Cannot read properties of undefined (reading 'modal')` and loaded nothing. Direct video links still worked.

**Cause:** FreeTube found a channel's ID inside the "sign in to subscribe" popup that YouTube attaches to the Subscribe button for signed-out users. Signed in, YouTube sends a real Subscribe button with no popup, so `actions_rows[0].actions[0].on_tap.modal` hit `undefined`. Video pages never run this code, which is why they were fine.

**Fix:** in `local.js`, every step of that lookup uses optional chaining (`?.`). If no ID comes out of the popup, FreeTube uses `channel.metadata.external_id`, which is present whether or not you're signed in. Tested by building the app and opening a channel while signed in.

Other places that read YouTube's page layout may assume a signed-out user the same way. Any new "Cannot read properties of undefined" error that only happens while signed in is likely the same kind of bug.

### DevTools port (security, fixed 2026-12-08)

**Problem:** the sign-in browser used to be started with `--remote-debugging-port=9333` and `--remote-allow-origins=*`. While it was open, any program on the PC could connect to that port and take full control of the browser, including reading the Google sign-in cookies. Allowing all origins also let web pages attempt the same connection.

**Fix:** no port is opened any more. The cookies are read over `--remote-debugging-pipe`, where FreeTube's own process holds both ends (Chromium reads commands from fd 3 and writes replies to fd 4, NUL-terminated JSON). See the next section for why the pipe is only used after sign-in.

### Google sign-in blocked (fixed 2026-12-08)

**Symptom:** with the first pipe version, Google's sign-in page showed "Couldn't sign you in. This browser or app may not be secure."

**Cause:** Chromium reports itself as automated (`navigator.webdriver` is `true`) whenever it is started with `--remote-debugging-pipe`, and Google refuses sign-in from automated browsers. Starting it with a debugging port did not set that flag, which is why the original version could sign in.

**Fix:** sign-in now happens in a normal browser window with no debugging switches. The pipe is only used afterwards, by a headless browser that opens the same profile on `about:blank` to read the cookies, so Google never sees it.

**Tested** on Windows with Chrome 158 and Edge 158, using youtube.com cookies (a Google sign-in itself was not automated): the sign-in window had no debugging switches, the graceful close worked, and the headless read returned the youtube.com cookies with their full values. The headless pipe also opens no TCP port. A real Google sign-in was then confirmed by hand in the built app on Windows: sign-in succeeded and channel videos loaded.

### Playback 403 (fixed 2026-12-09, now part of upstream 0.26.1)

**Symptom:** every video failed to play with `[BAD_HTTP_STATUS: 403] Potential causes: IP block or streaming URL deciphering failed`. The same videos played in Chrome.

**Cause:** not the login. The error appeared with the account switch turned off too, and many upstream FreeTube users reported it in early December 2026. YouTube began rejecting two things FreeTube did:

- Using the player response embedded in the watch page HTML. The stream URLs in it were refused.
- Removing `Electron` from the user agent so the app looked like plain Chrome. The token minter compares the user agent with its real environment, notices the mismatch, and about half the PO tokens it makes are invalid.

**Fix:** two upstream pull requests. This fork applied them on 2026-12-09, before upstream released them; upstream then shipped both in FreeTube 0.26.1, which `login-0.26.1` is built on:

- [FreeTubeApp/FreeTube#10230](https://github.com/FreeTubeApp/FreeTube/pull/10230), in `local.js`: always request the player response through `/player` with the newly minted PO token, instead of taking it from the HTML. This costs one extra request per video.
- [FreeTubeApp/FreeTube#10192](https://github.com/FreeTubeApp/FreeTube/pull/10192), in `src/main/index.js`: keep the `Electron` part of the user agent and remove only the FreeTube product name.

**Tested** by hand in the built app on Windows: videos that gave the 403 now play.

If YouTube starts refusing FreeTube's own player again, the optional [YouTube player fallback](#youtube-player-fallback) can play the video in YouTube's own player instead.

## YouTube player fallback

Added 2026-12-09, commit `dd86ba7ff` on `login-0.26.1`. It is off by default.

**What it does:** when FreeTube's own player fails with a 403 or a ratelimit (429) error, the watch page can switch to YouTube's own player. A toast says it switched. The player area then shows YouTube's player, starting at the same time, while the title, description, comments and related videos stay FreeTube's.

**Using it:** turn on **Settings → YouTube Account → Use YouTube's player when FreeTube's player fails**. With the setting on, a YouTube-logo button under each video (next to Reload Page) switches between the two players by hand. YouTube's player picks up where FreeTube's player was. Switching back starts FreeTube's player at the video's normal start position.

**Trade-offs while YouTube's player is showing:** YouTube's ads come back, the view goes through YouTube (signed in when the account is on), and FreeTube's player features are not available: SponsorBlock, quality and speed controls, and downloads.

**How it works**

- YouTube's embed page (`/embed/ID`) can't be used: inside Electron it always fails with "Error code: 152 - 4". The fallback loads the normal watch page (`https://www.youtube.com/watch?v=ID&t=Ns`) in a `<webview>` instead, and injected CSS hides everything except `#movie_player`, which is stretched to fill the view.
- The webview uses its own in-memory session (partition `ytfallback`). FreeTube's request rewriting doesn't apply there, so YouTube's player sees an ordinary browser. Before each load, the session's cookies are cleared and set again: consent cookies (`SOCS`, `CONSENT`) to skip the cookie banner, plus a copy of the account cookies when the account is on.
- Tested on its own with the same Electron version FreeTube uses (45.6.0): the page played, started at the requested time, and filled the box. Then tested by hand in the built app on Windows with the manual button.

**Files**

| File | Change |
| --- | --- |
| `src/main/youtubeFallback.js` | New. Prepares the `ytfallback` session and locks down webviews |
| `src/renderer/components/YoutubeFallbackPlayer/YoutubeFallbackPlayer.vue` | New. Creates the webview in the player area |
| `src/main/index.js` | Enables `webviewTag` on the main window, installs the webview guard, adds the prepare IPC handler |
| `src/main/account.js` | `getAccountCookies()` returns the account cookies when the account is on |
| `src/renderer/views/Watch/Watch.js` and `Watch.vue` | Switch to the fallback on a 403 or 429; manual toggle |
| `src/renderer/components/WatchVideoInfo/WatchVideoInfo.vue` | The YouTube player button |
| `AccountSettings.vue`, `settings.js`, `en-US.yaml`, `constants.js`, `interface.js`, `main.js` | The setting, its strings, the IPC channel, the YouTube icon |

**Safeguards:** turning on `webviewTag` would let any page in the main window embed other sites, so `will-attach-webview` refuses every webview except one that is attached from a FreeTube page, uses the `ytfallback` partition, and loads a `https://www.youtube.com/watch?` URL. It also forces no preload script, no Node integration, context isolation, the sandbox and web security, and removes popups. Inside the webview, links to other pages and popups open in your normal browser instead, and only FreeTube's own pages can ask the main process to prepare the session.

## Building, deploying and limitations

**Build** (Windows, from the repo folder, on branch `login-0.26.1`). FreeTube uses pnpm; if it isn't installed, run it through npx:

```powershell
npx -y pnpm@latest install --frozen-lockfile
npx -y pnpm@latest run build
```

The build takes a few minutes and writes to `build\`: the unpacked app (`win-unpacked\FreeTube.exe`), a portable exe, an installer, and zip and 7z archives. The git pre-commit hook also calls `pnpm`, so install it (`npm install -g pnpm`) before committing.

**Deploy** by mirroring the unpacked app into the folder you run it from, excluding `.db` files so a subscriptions backup kept there survives:

```powershell
robocopy "build\win-unpacked" "C:\my_programs\FreeTube-Login" /MIR /XF *.db
```

**Limitations**

- Local API and desktop app only. Invidious requests and the web build never carry the account.
- Windows doesn't look for Chromium or Vivaldi, only Chrome, Edge and Brave; Linux and macOS check more browsers.
- Button labels and status messages in the account panel are hard-coded English, not in the locale files.
- Cookies expire. When YouTube signs the session out, the account stops counting as signed in, and you need to sign in again.
- The branch isn't merged upstream. For each new upstream release, our commits have to be re-applied on the release tag by hand, as a new branch named after the release (for example `login-0.26.2`).
