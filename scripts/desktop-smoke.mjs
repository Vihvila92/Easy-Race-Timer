// SPDX-License-Identifier: AGPL-3.0-only
/* global Buffer, clearTimeout, console, fetch, process, setTimeout, WebSocket */
/**
 * Install a packaged desktop build, wait until /api/v1/health returns 200,
 * quit the app, and fail if the sidecar process is still running.
 *
 * macOS reads the loopback HTTP exchange. Windows asks the WebView2 page.
 * Neither path prints the launch token or the auth code.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkMacSignatures, checkUpdaterArchive, findApp } from './desktop-smoke-macos.mjs'
import { assertEncryptedRaceFile, chooseInstaller, healthCaptureProvesReady, packagedRaceFile, redactSecrets, tasklistShowsImage, windowsInstallerArgs } from './desktop-smoke-checks.mjs'

const HEALTH_MS = 60_000
const STOP_MS = 10_000

function walk(dir, found, descend) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (descend(entry.name)) walk(full, found, descend)
      continue
    }
    if (entry.isFile()) found.push(full)
  }
}

function filesUnder(dir) {
  const found = []
  walk(dir, found, () => true)
  return found
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pgrepExact(name) {
  const result = spawnSync('pgrep', ['-x', name], { encoding: 'utf8' })
  return result.status === 0 && result.stdout.trim().length > 0
}

function sidecarRunningMac() {
  return pgrepExact('ert-server') || pgrepExact('ert-server-universal-apple-darwin')
}

function imageRunning(image) {
  const result = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
  return tasklistShowsImage(`${result.stdout ?? ''}\n${result.stderr ?? ''}`, image)
}

function sidecarRunningWindows() {
  return imageRunning('ert-server.exe') || imageRunning('ert-server-x86_64-pc-windows-msvc.exe')
}

async function waitFor(label, predicate) {
  const deadline = Date.now() + HEALTH_MS
  while (Date.now() < deadline) {
    if (await predicate()) return
    await sleep(500)
  }
  throw new Error(label)
}

function installMac(dmg) {
  const mount = path.join(os.tmpdir(), `ert-dmg-${process.pid}`)
  rmSync(mount, { recursive: true, force: true })
  mkdirSync(mount, { recursive: true })
  const attached = spawnSync('hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, dmg], { encoding: 'utf8' })
  if (attached.status !== 0) throw new Error(attached.stderr || 'hdiutil attach failed')
  try {
    const bundle = findApp(mount)
    if (!bundle) throw new Error(`No .app in ${dmg}`)
    const destRoot = path.join(os.tmpdir(), 'ert-smoke-app')
    rmSync(destRoot, { recursive: true, force: true })
    mkdirSync(destRoot, { recursive: true })
    const installed = path.join(destRoot, path.basename(bundle))
    // ditto keeps the code signature and extended attributes of the bundle.
    const copied = spawnSync('ditto', [bundle, installed], { encoding: 'utf8' })
    if (copied.status !== 0) throw new Error(copied.stderr || 'failed to copy the app')
    return installed
  } finally {
    spawnSync('hdiutil', ['detach', mount], { stdio: 'inherit' })
    rmSync(mount, { recursive: true, force: true })
  }
}

function startCapture() {
  const chunks = []
  const dump = spawn('sudo', ['-n', 'tcpdump', '-i', 'lo0', '-n', '-U', '-A', '-s', '0', '-l'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const take = (chunk) => chunks.push(Buffer.from(chunk))
  dump.stdout?.on('data', take)
  dump.stderr?.on('data', take)
  return {
    dump,
    text: () => Buffer.concat(chunks).toString('utf8'),
    stop() {
      spawnSync('sudo', ['-n', 'kill', String(dump.pid)])
    },
  }
}

/** Remove quarantine only. The shipped signature and Hardened Runtime stay as built. */
function clearMacQuarantine(app) {
  spawnSync('xattr', ['-cr', app], { stdio: 'inherit' })
}

async function waitForCapturedHealth(capture) {
  try {
    await waitFor('did not observe /api/v1/health 200', async () => healthCaptureProvesReady(capture.text()))
  } catch (error) {
    console.error(redactSecrets(capture.text()).slice(-2000))
    throw error
  }
}

function terminateByName(name) {
  const listed = spawnSync('pgrep', ['-x', name], { encoding: 'utf8' })
  for (const pid of listed.stdout.trim().split(/\s+/).filter(Boolean)) {
    try {
      process.kill(Number(pid), 'SIGTERM')
    } catch {
      // The process can exit between pgrep and kill.
    }
  }
}

/** Poll while `running()` holds, for at most STOP_MS. */
async function waitWhile(running, stepMs) {
  const deadline = Date.now() + STOP_MS
  while (Date.now() < deadline && running()) await sleep(stepMs)
}

async function quitMac() {
  spawnSync('osascript', ['-e', 'tell application "Easy Race Timer" to quit'])
  await waitWhile(() => sidecarRunningMac() || pgrepExact('easy-race-timer'), 300)
  if (pgrepExact('easy-race-timer')) {
    terminateByName('easy-race-timer')
    await sleep(2000)
  }
  if (sidecarRunningMac()) throw new Error('sidecar still running after the app exited')
  console.log('sidecar exited with the app')
}

async function smokeMac(dmg, archive) {
  const app = installMac(dmg)
  // Verify the shipped signature before quarantine attributes are cleared.
  checkUpdaterArchive(archive, checkMacSignatures(app))
  clearMacQuarantine(app)
  const capture = startCapture()
  try {
    await sleep(1000)
    const opened = spawnSync('open', ['-n', app], { encoding: 'utf8' })
    if (opened.status !== 0) throw new Error(opened.stderr || 'open failed')
    await waitForCapturedHealth(capture)
    if (!sidecarRunningMac()) throw new Error('sidecar process was not running')
    assertEncryptedRaceFile(packagedRaceFile('macos', process.env))
    console.log('sidecar /api/v1/health returned 200')
    await quitMac()
  } finally {
    capture.stop()
  }
}

function installWindows(setup) {
  const dest = 'C:\\ert-smoke'
  rmSync(dest, { recursive: true, force: true })
  const installed = spawnSync(setup, windowsInstallerArgs(dest), { encoding: 'utf8' })
  if (installed.status !== 0) throw new Error(installed.stderr || installed.stdout || 'NSIS install failed')
  const exe = filesUnder(dest).find((file) => path.basename(file).toLowerCase() === 'easy-race-timer.exe')
  if (!exe) throw new Error(`easy-race-timer.exe was not installed under ${dest}`)
  return exe
}

function evaluateHealth(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('cdp timeout'))
    }, 10_000)
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression: "fetch('/api/v1/health',{credentials:'same-origin'}).then(r=>String(r.status))",
          awaitPromise: true,
          returnByValue: true,
        },
      }))
    })
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id !== 1) return
      clearTimeout(timer)
      ws.close()
      resolve(message.result?.result?.value ?? '')
    })
    ws.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error('cdp connection failed'))
    })
  })
}

async function smokeWindows(setup) {
  const exe = installWindows(setup)
  const child = spawn(exe, [], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222',
    },
  })
  child.unref()
  await waitFor('did not observe /api/v1/health 200', async () => {
    try {
      const response = await fetch('http://127.0.0.1:9222/json/list')
      if (!response.ok) return false
      const pages = await response.json()
      const page = pages.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl)
      if (!page) return false
      const status = await evaluateHealth(page.webSocketDebuggerUrl)
      return status === '200'
    } catch {
      return false
    }
  })
  if (!sidecarRunningWindows()) throw new Error('sidecar process was not running')
  assertEncryptedRaceFile(packagedRaceFile('windows', process.env))
  console.log('sidecar /api/v1/health returned 200')
  spawnSync('taskkill', ['/IM', 'easy-race-timer.exe'])
  await waitWhile(() => sidecarRunningWindows() || imageRunning('easy-race-timer.exe'), 300)
  if (imageRunning('easy-race-timer.exe')) spawnSync('taskkill', ['/IM', 'easy-race-timer.exe', '/T', '/F'])
  await sleep(2000)
  if (sidecarRunningWindows()) throw new Error('sidecar still running after the app exited')
  console.log('sidecar exited with the app')
}

function readReady(stream) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      stream.off('data', onData)
      reject(new Error('sidecar did not report ERT_READY'))
    }, HEALTH_MS)
    const onData = (chunk) => {
      buffer += chunk.toString('utf8')
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line.startsWith('ERT_READY ')) {
          clearTimeout(timer)
          stream.off('data', onData)
          resolve(JSON.parse(line.slice('ERT_READY '.length)))
          return
        }
        newline = buffer.indexOf('\n')
      }
    }
    stream.on('data', onData)
  })
}

function extractSidecar(appimage) {
  const work = path.join(os.tmpdir(), `ert-appimage-${process.pid}`)
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  chmodSync(appimage, 0o755)
  const extracted = spawnSync(appimage, ['--appimage-extract'], { cwd: work, encoding: 'utf8' })
  if (extracted.status !== 0) throw new Error(extracted.stderr || 'AppImage extract failed')
  const binary = filesUnder(path.join(work, 'squashfs-root')).find((file) => path.basename(file).startsWith('ert-server'))
  if (!binary) throw new Error('sidecar binary was not inside the AppImage')
  return { work, binary }
}

async function startSidecar(binary, dataDir) {
  const child = spawn(binary, [], {
    cwd: path.dirname(binary),
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      ERT_DATA_DIR: dataDir,
      NODE_ENV: 'production',
      LANG: 'C.UTF-8',
    },
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8')
  })
  child.stdin.write(`${randomBytes(32).toString('hex')}\n`)
  try {
    return { child, ready: await readReady(child.stdout) }
  } catch (error) {
    child.kill()
    throw new Error(`${error instanceof Error ? error.message : error}\n${redactSecrets(stderr)}`, { cause: error })
  }
}

async function checkSidecarHealth(ready) {
  const auth = await fetch(`${ready.url}/auth?code=${ready.authCode}`, { redirect: 'manual' })
  if (auth.status !== 302) throw new Error(`auth status ${auth.status}`)
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]
  const health = await fetch(`${ready.url}/api/v1/health`, { headers: { cookie } })
  if (health.status !== 200) throw new Error(`health status ${health.status}`)
  assertEncryptedRaceFile(ready.dbPath)
  console.log('sidecar /api/v1/health returned 200')
}

async function smokeLinux(appimage) {
  const { work, binary } = extractSidecar(appimage)
  const dataDir = path.join(work, 'data')
  mkdirSync(dataDir, { mode: 0o700 })
  const { child, ready } = await startSidecar(binary, dataDir)
  await checkSidecarHealth(ready)
  child.stdin.end()
  await waitWhile(() => child.exitCode == null, 200)
  if (child.exitCode == null) {
    child.kill()
    throw new Error('sidecar still running after stdin closed')
  }
  console.log('sidecar exited with the app')
}

function arg(name) {
  const index = process.argv.indexOf(name)
  const value = index === -1 ? '' : process.argv[index + 1]
  if (!value) throw new Error(`missing ${name}`)
  return value
}

async function main() {
  const platform = arg('--platform')
  const dist = arg('--dist')
  const names = filesUnder(dist).map((file) => path.relative(dist, file))
  const installer = path.resolve(dist, chooseInstaller(platform, names))
  if (!statSync(installer).isFile()) throw new Error(`installer is missing: ${installer}`)
  if (platform === 'macos') {
    const archive = names.find((name) => name.endsWith('.app.tar.gz'))
    if (!archive) throw new Error('macOS updater archive (.app.tar.gz) is missing')
    await smokeMac(installer, path.resolve(dist, archive))
  }
  else if (platform === 'windows') await smokeWindows(installer)
  else if (platform === 'linux') await smokeLinux(installer)
  else throw new Error(`No desktop smoke install for ${platform}`)
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entry) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
