import { app, dialog, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'

import { closeBrowserGracefully, findBrowser, launchSignInBrowser, readProfileCookies } from './accountBrowser'

/**
 * Optional YouTube account support.
 *
 * Sign in happens in the user's real Chrome/Edge (Google refuses embedded and automated browsers), as a normal
 * window with a dedicated profile folder. Afterwards that profile is opened headless over a private DevTools
 * pipe, the youtube.com cookies are copied out and stored encrypted (safeStorage). A cookies.txt import is the
 * fallback. See accountBrowser.js.
 *
 * Subscriptions, history and playlists remain in the local FreeTube databases; nothing is synced to YouTube.
 */

const SIGN_IN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=' +
  encodeURIComponent('https://www.youtube.com/channel_switcher?next=%2F')

let enabled = false
let loaded = false
/** @type {Array<{name: string, value: string, domain: string, path: string, expires: number}>} */
let jar = []
let signInRunning = false

// #region persistence

const settingsPath = () => join(app.getPath('userData'), 'account.json')
const jarPath = () => join(app.getPath('userData'), 'account-cookies.bin')
const profilePath = () => join(app.getPath('userData'), 'account-browser-profile')

function loadState() {
  if (loaded) return
  loaded = true

  try {
    enabled = !!JSON.parse(readFileSync(settingsPath(), 'utf8')).enabled
  } catch {
    enabled = false
  }

  try {
    if (existsSync(jarPath()) && safeStorage.isEncryptionAvailable()) {
      jar = JSON.parse(safeStorage.decryptString(readFileSync(jarPath())))
    }
  } catch (error) {
    console.error('Failed to read stored account cookies', error)
    jar = []
  }
}

function saveEnabled() {
  try {
    writeFileSync(settingsPath(), JSON.stringify({ enabled }))
  } catch (error) {
    console.error('Failed to save account state', error)
  }
}

function saveJar(cookies) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is not available on this system, refusing to store cookies')
  }
  jar = cookies
  writeFileSync(jarPath(), safeStorage.encryptString(JSON.stringify(cookies)))
}

// #endregion persistence

// #region cookie helpers

const isYouTubeDomain = (domain) => {
  const d = domain.replace(/^\./, '').toLowerCase()
  return d === 'youtube.com' || d.endsWith('.youtube.com')
}

function activeCookies() {
  const now = Date.now() / 1000
  return jar.filter(c => !c.expires || c.expires <= 0 || c.expires > now)
}

function hasSapisid(cookies) {
  return cookies.some(c => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID')
}

// #endregion cookie helpers

/**
 * The youtube.com cookies, or an empty list when the account is disabled or not signed in.
 * Used to sign in the YouTube player fallback.
 */
export function getAccountCookies() {
  loadState()
  if (!enabled) return []

  const cookies = activeCookies()
  return hasSapisid(cookies) ? cookies : []
}

/**
 * The full Cookie header value for youtube.com, or null when the account is disabled or not signed in.
 * @returns {Promise<string | null>}
 */
export async function getAccountCookieHeader() {
  loadState()
  if (!enabled) return null

  const cookies = activeCookies()
  if (!hasSapisid(cookies)) return null

  const map = new Map(cookies.map(c => [c.name, c.value]))
  // youtubei.js looks for SAPISID, newer accounts may only expose the __Secure-3PAPISID variant
  if (!map.has('SAPISID')) map.set('SAPISID', map.get('__Secure-3PAPISID'))

  return Array.from(map, ([name, value]) => `${name}=${value}`).join('; ')
}

export async function getAccountStatus() {
  loadState()
  return { enabled, signedIn: hasSapisid(activeCookies()), signInRunning }
}

export function setAccountEnabled(value) {
  loadState()
  enabled = !!value
  saveEnabled()
}

export async function signOut() {
  loadState()
  jar = []
  enabled = false
  rmSync(jarPath(), { force: true })
  rmSync(profilePath(), { recursive: true, force: true })
  saveEnabled()
}

// #region cookies.txt import

/**
 * Parses a Netscape format cookies.txt file, keeping only youtube.com cookies.
 * @param {string} text
 */
export function parseCookiesTxt(text) {
  const cookies = []

  for (let line of text.split(/\r?\n/)) {
    line = line.trim()
    if (!line) continue

    if (line.startsWith('#HttpOnly_')) {
      line = line.substring('#HttpOnly_'.length)
    } else if (line.startsWith('#')) {
      continue
    }

    const parts = line.split('\t')
    if (parts.length < 7) continue

    const [domain, , path, , expiry, name, ...valueParts] = parts
    if (!isYouTubeDomain(domain)) continue

    cookies.push({
      name,
      value: valueParts.join('\t'),
      domain,
      path,
      expires: Number(expiry) || 0
    })
  }

  return cookies
}

/**
 * @param {import('electron').BrowserWindow | null} parent
 */
export async function importCookiesFile(parent) {
  loadState()

  const options = {
    title: 'Select cookies.txt exported from your browser',
    properties: ['openFile'],
    filters: [{ name: 'cookies.txt', extensions: ['txt'] }, { name: 'All files', extensions: ['*'] }]
  }
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)

  if (result.canceled || result.filePaths.length === 0) {
    return { ...(await getAccountStatus()), message: 'Import cancelled.' }
  }

  const cookies = parseCookiesTxt(readFileSync(result.filePaths[0], 'utf8'))

  if (!hasSapisid(cookies)) {
    return { ...(await getAccountStatus()), message: 'No signed in YouTube cookies (SAPISID) found in that file. Make sure you exported cookies while signed in to youtube.com.' }
  }

  saveJar(cookies)
  enabled = true
  saveEnabled()

  return { ...(await getAccountStatus()), message: `Imported ${cookies.length} YouTube cookies.` }
}

// #endregion cookies.txt import

// #region real browser sign in

/** @type {import('child_process').ChildProcess | null} */
let signInBrowser = null
/** @type {string | null} */
let signInBrowserPath = null

/**
 * Opens the user's real browser on the Google sign in page, as a completely normal window (Google blocks
 * browsers that report automation). The browser stays open so the user can pick the Google account and
 * YouTube channel/brand account; {@linkcode finishSignIn} closes it and captures the cookies afterwards.
 */
export async function signIn() {
  loadState()

  if (signInRunning) return { ...(await getAccountStatus()), message: 'A sign in browser is already open.' }

  const browser = findBrowser()
  if (!browser) {
    return { ...(await getAccountStatus()), message: 'Could not find Chrome, Chromium, Edge or Brave. Use the cookies.txt import instead.' }
  }

  const child = launchSignInBrowser(browser, profilePath(), SIGN_IN_URL)
  signInBrowser = child
  signInBrowserPath = browser
  signInRunning = true

  const onGone = () => {
    if (signInBrowser === child) {
      signInBrowser = null
      signInRunning = false
    }
  }
  child.on('exit', onGone)
  child.on('error', onGone)

  return {
    ...(await getAccountStatus()),
    message: 'A browser window was opened. Sign in, choose your YouTube account/channel, confirm YouTube loads, then click "Finish sign in" here (the browser will close).'
  }
}

/**
 * Closes the sign in browser, reads the cookies from its profile, and stores them.
 * Also works if the user already closed the sign in browser themselves.
 */
export async function finishSignIn() {
  loadState()

  const browser = signInBrowserPath ?? findBrowser()
  if (!browser || (!signInRunning && !existsSync(profilePath()))) {
    return { ...(await getAccountStatus()), message: 'No sign in browser is open.' }
  }

  if (signInBrowser && !(await closeBrowserGracefully(signInBrowser))) {
    return { ...(await getAccountStatus()), message: 'The sign in browser did not close. Close its window, then click "Finish sign in" again.' }
  }

  let cookies
  try {
    cookies = (await readProfileCookies(browser, profilePath()))
      .filter(c => isYouTubeDomain(c.domain))
      .map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires ?? 0 }))
  } catch (error) {
    return { ...(await getAccountStatus()), message: `Could not read the browser cookies: ${error.message}` }
  }

  if (!hasSapisid(cookies)) {
    return { ...(await getAccountStatus()), message: 'Not signed in. Click "Sign in with Chrome / Edge" and sign in to YouTube in the browser window, then click "Finish sign in".' }
  }

  saveJar(cookies)
  enabled = true
  saveEnabled()

  return { ...(await getAccountStatus()), message: 'Signed in.' }
}

// #endregion real browser sign in
