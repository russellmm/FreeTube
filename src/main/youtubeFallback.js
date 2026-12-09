import { session, shell } from 'electron'
import { getAccountCookies } from './account'
import { isFreeTubeUrl } from './utils'

/**
 * The YouTube player fallback: when FreeTube's own player can't play a video,
 * the watch page can show YouTube's own player in a <webview> instead.
 *
 * YouTube's embed page (/embed/) refuses to play inside Electron (error 152), so the webview loads the normal
 * watch page and CSS hides everything on it except the player.
 *
 * The webview runs in its own in-memory session, so none of FreeTube's request rewriting applies to it
 * and YouTube's player runs exactly as it would in a browser. When the YouTube account is turned on,
 * its cookies are copied into that session so the player is signed in.
 */

export const YOUTUBE_FALLBACK_PARTITION = 'ytfallback'

const WATCH_PREFIX = 'https://www.youtube.com/watch?'

// Makes YouTube's player fill the whole webview and hides the rest of the watch page
const PLAYER_ONLY_CSS = `
html, body {
  overflow: hidden !important;
  background: #000 !important;
}
#movie_player {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  z-index: 2147483646 !important;
  background: #000 !important;
}
#masthead-container, ytd-masthead, #below, #secondary, tp-yt-app-drawer, ytd-mini-guide-renderer {
  display: none !important;
}
`

let configured = false

/**
 * @param {string | undefined} url
 */
function isYoutubeWatchUrl(url) {
  return typeof url === 'string' && url.startsWith(WATCH_PREFIX)
}

const SAME_SITE = {
  strict: 'strict',
  lax: 'lax',
  none: 'no_restriction',
  no_restriction: 'no_restriction'
}

/**
 * Converts a stored account cookie (DevTools or cookies.txt shape) to Electron's cookies.set() details.
 * @param {{ name: string, value: string, domain: string, path?: string, expires?: number, httpOnly?: boolean, secure?: boolean, sameSite?: string }} cookie
 */
function toElectronCookie(cookie) {
  const host = cookie.domain.replace(/^\./, '')
  const path = cookie.path || '/'

  /** @type {Electron.CookiesSetDetails} */
  const details = {
    url: `https://${host}${path}`,
    name: cookie.name,
    value: cookie.value,
    path,
    secure: cookie.secure ?? true,
    httpOnly: !!cookie.httpOnly
  }

  // __Host- cookies must not have a domain attribute
  if (!cookie.name.startsWith('__Host-')) {
    details.domain = cookie.domain
  }

  if (cookie.expires && cookie.expires > 0) {
    details.expirationDate = cookie.expires
  }

  const sameSite = SAME_SITE[cookie.sameSite?.toLowerCase()]
  if (sameSite) {
    details.sameSite = sameSite
  }

  return details
}

/**
 * Sets up the fallback session and fills it with the current cookies.
 * Called by the watch page right before it shows the YouTube player.
 */
export async function prepareYoutubeFallback() {
  const ses = session.fromPartition(YOUTUBE_FALLBACK_PARTITION)

  if (!configured) {
    configured = true

    // Same user agent as the rest of FreeTube
    ses.setUserAgent(session.defaultSession.getUserAgent())

    ses.setPermissionCheckHandler((_webContents, permission) => permission === 'fullscreen')
    ses.setPermissionRequestHandler((_webContents, permission, callback) => callback(permission === 'fullscreen'))
  }

  await ses.clearStorageData({ storages: ['cookies'] })

  const cookies = [
    // Skip the cookie consent screen, like the rest of FreeTube does
    { name: 'SOCS', value: 'CAI', domain: '.youtube.com', sameSite: 'none', secure: true },
    { name: 'CONSENT', value: 'YES+', domain: '.youtube.com', sameSite: 'none', secure: true },
    ...getAccountCookies()
  ]

  for (const cookie of cookies) {
    try {
      await ses.cookies.set(toElectronCookie(cookie))
    } catch (error) {
      console.warn(`YouTube player fallback: could not set the ${cookie.name} cookie`, error)
    }
  }
}

/**
 * Locks down <webview> tags in a FreeTube window: only YouTube's watch page in the fallback session is allowed.
 * @param {Electron.WebContents} webContents the FreeTube window's webContents
 */
export function guardYoutubeFallbackWebviews(webContents) {
  webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (
      !isFreeTubeUrl(webContents.getURL()) ||
      !isYoutubeWatchUrl(params.src) ||
      params.partition !== YOUTUBE_FALLBACK_PARTITION
    ) {
      event.preventDefault()
      return
    }

    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    webPreferences.partition = YOUTUBE_FALLBACK_PARTITION

    delete params.allowpopups
  })

  webContents.on('did-attach-webview', (_event, webviewContents) => {
    webviewContents.on('dom-ready', () => {
      webviewContents.insertCSS(PLAYER_ONLY_CSS).catch(() => {})
    })

    // YouTube sizes the video when the window resizes, so nudge it once the page has loaded
    webviewContents.on('did-stop-loading', () => {
      webviewContents.executeJavaScript("window.dispatchEvent(new Event('resize'))").catch(() => {})
    })

    // Links in the player (title, end screen, channel) open in the normal browser
    webviewContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) {
        shell.openExternal(url)
      }
      return { action: 'deny' }
    })

    webviewContents.on('will-navigate', (event, url) => {
      if (!isYoutubeWatchUrl(url)) {
        event.preventDefault()
        if (url.startsWith('https://')) {
          shell.openExternal(url)
        }
      }
    })
  })
}
