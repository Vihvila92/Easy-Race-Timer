// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'

/** Node copied into the sidecar, or downloaded when a universal macOS binary is built. */
export const NODE_VERSION = '22.23.3'

export interface NodeTarball {
  file: string
  sha256: string
}

/** SHA-256 values from https://nodejs.org/dist/v22.23.3/SHASUMS256.txt */
export const NODE_TARBALLS: Record<string, NodeTarball> = {
  'darwin-arm64': {
    file: 'node-v22.23.3-darwin-arm64.tar.gz',
    sha256: '23b25245dcfb9af7262f8ff142e9e2e0af025368117329e7a7458a51e5922f53',
  },
  'darwin-x64': {
    file: 'node-v22.23.3-darwin-x64.tar.gz',
    sha256: '8a677b0219178efd6eb0e475457c4afb452b521a92f6e67845a73bd85727f2a8',
  },
  'linux-arm64': {
    file: 'node-v22.23.3-linux-arm64.tar.xz',
    sha256: 'a44aeb94849a299b22df10b9e622ec2f605c2183501bc40590705131de7c740f',
  },
  'linux-x64': {
    file: 'node-v22.23.3-linux-x64.tar.xz',
    sha256: 'df450af89261115ef9f9e3830c3eeb2cc9213b63c720b1af623cb5dcbe2e02de',
  },
  'win32-x64': {
    file: 'node-v22.23.3-win-x64.zip',
    sha256: '2b0ff57b049cda1bbcea2240eec20467018713c1efe1f7360c2681859b90ed71',
  },
}

export const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

export type SeaBuildKind =
  | { kind: 'host' }
  | { kind: 'universal-darwin' }
  | { kind: 'unsupported'; reason: string }

/**
 * `universal-apple-darwin` is two macOS binaries combined with lipo.
 * Any other triple must be the machine running the build.
 */
export function seaBuildKind(triple: string, hostTriple: string, platform: NodeJS.Platform): SeaBuildKind {
  if (triple === 'universal-apple-darwin') {
    if (platform !== 'darwin') {
      return { kind: 'unsupported', reason: 'The universal macOS sidecar is built on macOS' }
    }
    return { kind: 'universal-darwin' }
  }
  if (triple !== hostTriple) {
    return { kind: 'unsupported', reason: `This sidecar build only supports the host triple ${hostTriple}, not ${triple}` }
  }
  return { kind: 'host' }
}

/** The host copy path embeds `process.execPath`, so that binary must be the pinned version. */
export function assertHostNode(version: string): void {
  if (version !== `v${NODE_VERSION}`) {
    throw new Error(`The sidecar copies Node ${NODE_VERSION}; this process is ${version}`)
  }
}

/**
 * Command prefix that runs `binary` as `arch`.
 * On Apple Silicon the x64 slice must be `arch -x86_64` plus the x64 Node,
 * never the arm64 `process.execPath`.
 */
export function nodeLaunchArgs(binary: string, arch: string, hostArch: string, platform: NodeJS.Platform): string[] {
  if (platform === 'darwin' && arch !== hostArch) {
    const flag = arch === 'x64' ? '-x86_64' : arch === 'arm64' ? '-arm64' : ''
    if (!flag) throw new Error(`No Node launch prefix for ${arch}`)
    return ['arch', flag, binary]
  }
  return [binary]
}

/** `file` text for one thin Mach-O, not a universal binary that contains both. */
export function fileDescribesArch(output: string, arch: 'arm64' | 'x64'): boolean {
  const arm = /\barm64\b/.test(output)
  const intel = /\bx86_64\b/.test(output)
  if (arch === 'arm64') return arm && !intel
  return intel && !arm
}

/** `lipo -info` on the universal sidecar lists both slices. */
export function lipoInfoHasBoth(output: string): boolean {
  return /\bx86_64\b/.test(output) && /\barm64\b/.test(output)
}

/**
 * The Windows pnpm shim is `pnpm.cmd`. `execFile` does not run that shim, and
 * passing its arguments through `cmd.exe /c` puts absolute paths in a shell
 * string. Run `pnpm.cjs` with Node, or `pnpm.exe` when the standalone binary
 * is on PATH. Other platforms run `pnpm` directly.
 */
export function pnpmLaunch(
  platform: NodeJS.Platform,
  pathValue: string | undefined,
  exists: (file: string) => boolean,
  execPath: string,
): { command: string; prefix: string[] } {
  if (platform !== 'win32') return { command: 'pnpm', prefix: [] }
  const entries = (pathValue ?? '').split(';').map((entry) => entry.trim()).filter(Boolean)
  for (const dir of entries) {
    const exe = path.win32.join(dir, 'pnpm.exe')
    if (exists(exe)) return { command: exe, prefix: [] }
    const candidates = [
      path.win32.resolve(dir, '..', 'pnpm', 'bin', 'pnpm.cjs'),
      path.win32.resolve(dir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
      path.win32.join(dir, 'pnpm.cjs'),
    ]
    const cjs = candidates.find((file) => exists(file))
    if (cjs) return { command: execPath, prefix: [cjs] }
  }
  throw new Error('pnpm was not found on PATH')
}

/**
 * The Windows pnpm shim is `pnpm.cmd`. `execFile` does not run a `.cmd`
 * unless the command goes through `cmd.exe`. Native tools stay direct.
 */
export function needsShell(command: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && command === 'pnpm'
}

/** Quote one argument for `cmd.exe /d /s /c`. */
export function quoteWindowsArg(arg: string): string {
  if (arg.length === 0) return '""'
  if (!/[\s"&|<>^]/.test(arg)) return arg
  return `"${arg.replaceAll('"', '""')}"`
}

/** One command line for `cmd.exe`, with paths that contain spaces left quoted. */
export function windowsCommandLine(command: string, args: string[]): string {
  return [command, ...args.map(quoteWindowsArg)].join(' ')
}

/** Windows SDK `bin` entries are version folders such as `10.0.22621.0`, next to `x64` and `x86`. */
const SDK_VERSION = /^\d+(\.\d+){3}$/

function compareSdkVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left.reduce((diff, part, index) => diff || part - (right[index] ?? 0), 0)
}

/**
 * `signtool.exe` ships with the Windows SDK on the windows-2022 runner but is
 * not on PATH, and the SDK version changes with the runner image. Pick the
 * newest installed SDK that has an x64 `signtool.exe`. The caller removes the
 * Authenticode signature with it before postject; nothing signs the sidecar.
 */
export function findSigntool(
  env: Record<string, string | undefined>,
  readDir: (dir: string) => string[],
  exists: (file: string) => boolean,
): string {
  const programFiles = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const bin = path.win32.join(programFiles, 'Windows Kits', '10', 'bin')
  let versions: string[] = []
  try {
    versions = readDir(bin).filter((entry) => SDK_VERSION.test(entry)).sort(compareSdkVersions).reverse()
  } catch {
    // A missing Windows Kits folder is reported below with the folder name.
  }
  const found = versions.map((version) => path.win32.join(bin, version, 'x64', 'signtool.exe')).find(exists)
  if (!found) {
    throw new Error(`signtool.exe was not found under ${bin}\\<version>\\x64. Install the Windows SDK to strip the node.exe signature.`)
  }
  return found
}
