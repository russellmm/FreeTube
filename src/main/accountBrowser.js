import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'

/**
 * Browser handling for the optional YouTube account sign in. Kept free of Electron imports so it can be
 * tested on its own.
 *
 * Google refuses sign in from browsers that report themselves as automated (navigator.webdriver), which
 * Chromium does whenever it is started with --remote-debugging-pipe. So the sign in itself happens in a
 * completely normal browser window, with no remote control at all. Afterwards the same profile is opened
 * again headless over a private DevTools pipe, only long enough to read the cookies. No TCP port is opened
 * at any point, so no other program can connect to the browser.
 */

/**
 * Finds an installed Chromium based browser.
 * @returns {string | null}
 */
export function findBrowser() {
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

/**
 * Opens a normal browser window (no debugging) on the given URL, with its own profile folder.
 * @param {string} browser
 * @param {string} profileDir
 * @param {string} url
 */
export function launchSignInBrowser(browser, profileDir, url) {
  return spawn(browser, [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    url
  ], { detached: false, stdio: 'ignore' })
}

/**
 * @param {import('child_process').ChildProcess} child
 */
function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null
}

/**
 * @param {import('child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} whether it exited in time
 */
function waitForExit(child, timeoutMs) {
  if (hasExited(child)) return Promise.resolve(true)

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolve(false)
    }, timeoutMs)

    function onExit() {
      clearTimeout(timer)
      resolve(true)
    }

    child.once('exit', onExit)
  })
}

/**
 * Asks the browser to close the way a user would, so it saves its cookies to disk before exiting.
 * @param {import('child_process').ChildProcess} child
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>} whether it exited in time
 */
export async function closeBrowserGracefully(child, timeoutMs = 15000) {
  if (hasExited(child)) return true

  if (process.platform === 'win32') {
    // without /F, taskkill sends the windows a close message instead of terminating the process
    spawn('taskkill', ['/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
  } else {
    child.kill('SIGTERM')
  }

  return waitForExit(child, timeoutMs)
}

/**
 * Opens the profile headless over --remote-debugging-pipe (Chromium reads commands from fd 3 and writes
 * replies to fd 4, NUL terminated JSON), reads every cookie and closes the browser again.
 * The profile must not be open in another browser window at the time.
 * @param {string} browser
 * @param {string} profileDir
 * @returns {Promise<Array<{name: string, value: string, domain: string, path: string, expires?: number}>>}
 */
export async function readProfileCookies(browser, profileDir) {
  const child = spawn(browser, [
    `--user-data-dir=${profileDir}`,
    '--headless',
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank'
  ], { detached: false, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })

  const input = child.stdio[3]
  const output = child.stdio[4]
  // writes to a pipe whose browser already exited would otherwise throw an unhandled error
  input.on('error', () => {})
  output.on('error', () => {})

  let nextId = 1
  /** @type {Map<number, {resolve: (value: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout}>} */
  const pending = new Map()
  let buffer = ''

  const failAll = (error) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    pending.clear()
  }

  child.on('exit', () => failAll(new Error('The browser closed before it answered')))
  child.on('error', (error) => failAll(error))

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
      const waiting = message.id !== undefined && pending.get(message.id)
      if (!waiting) continue

      pending.delete(message.id)
      clearTimeout(waiting.timer)
      message.error ? waiting.reject(new Error(message.error.message)) : waiting.resolve(message.result)
    }
  })

  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('DevTools timeout'))
    }, 15000)

    pending.set(id, { resolve, reject, timer })
    input.write(JSON.stringify({ id, method, params }) + '\0')
  })

  try {
    const { cookies } = await call('Storage.getCookies')
    return cookies
  } finally {
    try {
      await call('Browser.close')
    } catch {
      // already closing or closed
    }

    if (!(await waitForExit(child, 5000))) child.kill()
  }
}
