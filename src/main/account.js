import { app, dialog, safeStorage } from 'electron'
import { spawn } from 'child_process'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'

/**
 * Optional YouTube account support.
 *
 * Sign in happens in the user's real Chrome/Edge (Google refuses embedded browsers), using a dedicated
 * profile folder. Once signed in, only the youtube.com cookies are copied out through the browser's
 * DevTools connection and stored encrypted (safeStorage). A cookies.txt import is the fallback.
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

function findBrowser() {
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
    const relative = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe'
    ]

    for (const rel of relative) {
      for (const root of roots) {
        const candidate = join(root, rel)
        if (existsSync(candidate)) return candidate
      }
    }

    return null
  }

  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ]

    return candidates.find(candidate => existsSync(candidate)) ?? null
  }

  const linuxCandidates = [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/microsoft-edge-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/brave-browser',
    '/snap/bin/brave',
    '/usr/bin/vivaldi-stable',
    '/usr/bin/vivaldi'
  ]

  const directMatch = linuxCandidates.find(candidate => existsSync(candidate))
  if (directMatch) return directMatch

  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  const names = [
    'google-chrome-stable',
    'google-chrome',
    'chromium',
    'chromium-browser',
    'microsoft-edge-stable',
    'microsoft-edge',
    'brave-browser',
    'vivaldi-stable',
    'vivaldi'
  ]

  for (const name of names) {
    for (const dir of pathDirs) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }

  return null
}

// The sign in browser is controlled over --remote-debugging-pipe instead of a TCP port, so only this
// process (which holds the pipe) can drive it. Chromium reads commands from fd 3 and writes replies to fd 4,
// each message is JSON terminated by a NUL byte.

/** @type {import('child_process').ChildProcess | null} */
let browserProcess = null
let cdpNextId = 1
/** @type {Map<number, {resolve: (value: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout}>} */
const cdpPending = new Map()

function rejectAllPending(error) {
  for (const { reject, timer } of cdpPending.values()) {
    clearTimeout(timer)
    reject(error)
  }
  cdpPending.clear()
}

/**
 * @param {import('stream').Readable} output
 */
function listenForReplies(output) {
  let buffer = ''

  output.setEncoding('utf8')
  output.on('data', (chunk) => {
    buffer += chunk

    let end
    while ((end = buffer.indexOf('\0')) !== -1) {
      const raw = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)

      let message
      try {
        message = JSON.parse(raw)
      } catch {
        continue
      }

      // events have no id, only replies to our commands do
      const waiting = message.id !== undefined && cdpPending.get(message.id)
      if (!waiting) continue

      cdpPending.delete(message.id)
      clearTimeout(waiting.timer)
      message.error ? waiting.reject(new Error(message.error.message)) : waiting.resolve(message.result)
    }
  })
}

/**
 * Minimal DevTools protocol call against the sign in browser, over its private pipe.
 * @param {string} method
 * @param {object} [params]
 */
function cdpCall(method, params = {}) {
  return new Promise((resolve, reject) => {
    const input = browserProcess?.stdio[3]
    if (!input || input.destroyed) {
      reject(new Error('The sign in browser is not running'))
      return
    }

    const id = cdpNextId++
    const timer = setTimeout(() => {
      cdpPending.delete(id)
      reject(new Error('DevTools timeout'))
    }, 10000)

    cdpPending.set(id, { resolve, reject, timer })
    input.write(JSON.stringify({ id, method, params }) + '\0')
  })
}

async function readBrowserCookies() {
  const { cookies } = await cdpCall('Storage.getCookies')

  return cookies
    .filter(c => isYouTubeDomain(c.domain))
    .map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires ?? 0 }))
}

async function closeBrowser() {
  const child = browserProcess
  if (!child) return

  try {
    await cdpCall('Browser.close')
  } catch {
    // already closing or closed
  }

  // make sure it is gone even if it ignored Browser.close
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }, 5000)
}

/**
 * Opens the user's real browser on the Google sign in page. The browser stays open so the user can pick the
 * Google account and YouTube channel/brand account; {@linkcode finishSignIn} captures the cookies afterwards.
 */
export async function signIn() {
  loadState()

  if (signInRunning) return { ...(await getAccountStatus()), message: 'A sign in browser is already open.' }

  const browser = findBrowser()
  if (!browser) {
    return { ...(await getAccountStatus()), message: 'Could not find Chrome, Chromium, Edge or Brave. Use the cookies.txt import instead.' }
  }

  const child = spawn(browser, [
    `--user-data-dir=${profilePath()}`,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    SIGN_IN_URL
  ], { detached: false, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })

  browserProcess = child
  signInRunning = true

  // writes to a pipe whose browser already exited would otherwise throw an unhandled error
  child.stdio[3].on('error', () => {})
  child.stdio[4].on('error', () => {})
  listenForReplies(child.stdio[4])

  const onGone = () => {
    if (browserProcess === child) {
      browserProcess = null
      signInRunning = false
    }
    rejectAllPending(new Error('The sign in browser was closed'))
  }
  child.on('exit', onGone)
  child.on('error', onGone)

  return {
    ...(await getAccountStatus()),
    message: 'A browser window was opened. Sign in, choose your YouTube account/channel, confirm YouTube loads, then click "Finish sign in" here.'
  }
}

/**
 * Reads the cookies from the sign in browser, stores them and closes the browser.
 */
export async function finishSignIn() {
  loadState()

  if (!signInRunning) return { ...(await getAccountStatus()), message: 'No sign in browser is open.' }

  let cookies
  try {
    cookies = await readBrowserCookies()
  } catch (error) {
    return { ...(await getAccountStatus()), message: `Could not read the browser cookies: ${error.message}` }
  }

  if (!hasSapisid(cookies)) {
    return { ...(await getAccountStatus()), message: 'Not signed in yet. Finish signing in in the browser, then click "Finish sign in" again.' }
  }

  saveJar(cookies)
  enabled = true
  saveEnabled()
  await closeBrowser()

  return { ...(await getAccountStatus()), message: 'Signed in.' }
}

// #endregion real browser sign in
