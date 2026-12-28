import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import * as tar from 'tar'

import { validatePackagedManifest } from '../../scripts/release/packaged-manifest.mts'
import {
  assertPackageContents,
  packageTarballPath,
  platformTarballPath,
} from '../../src/paths/package-contents.mts'

const { PKG, VERSION, TARGET, RUNNER_TEMP } = process.env
if (!PKG || !VERSION || !RUNNER_TEMP) {
  throw new Error('PKG, VERSION, and RUNNER_TEMP are required.')
}
const tarball = packageTarballPath(
  path.join(RUNNER_TEMP, TARGET ? 'launcher' : 'dist'),
  PKG,
  VERSION,
)
const platformTarball = TARGET
  ? platformTarballPath(RUNNER_TEMP, VERSION, TARGET)
  : undefined
const tarballs = platformTarball ? [tarball, platformTarball] : [tarball]
for (const file of tarballs) {
  const paths: string[] = []
  await tar.list({ file, onReadEntry: entry => paths.push(entry.path) })
  assertPackageContents(paths)
}

const consumer = mkdtempSync(path.join(RUNNER_TEMP, 'socket-consumer-'))
try {
  writeFileSync(
    path.join(consumer, 'package.json'),
    JSON.stringify({ name: 'socket-cli-smoke', private: true }),
  )
  if (platformTarball) {
    writeFileSync(
      path.join(consumer, 'pnpm-workspace.yaml'),
      `overrides:\n  "@socketsecurity/socket-cli-${TARGET}@${VERSION}": "file:../platform/${path.basename(platformTarball)}"\n`,
    )
  }
  // Git Bash runs both the Unix shims and the pnpm-generated Windows shell shims.
  execFileSync(
    'bash',
    [
      '-c',
      'exec pnpm add --ignore-scripts "$@"',
      'pnpm',
      ...(TARGET ? ['--offline'] : []),
      tarball,
    ],
    { cwd: consumer, stdio: 'inherit' },
  )
  const installedPackage = path.join(consumer, 'node_modules', PKG)
  const manifest = JSON.parse(
    readFileSync(path.join(installedPackage, 'package.json'), 'utf8'),
  )
  const main = PKG.split('/').pop()!
  if (
    manifest.name !== PKG ||
    manifest.version !== VERSION ||
    !Object.hasOwn(manifest.bin ?? {}, main)
  ) {
    throw new Error(
      `Installed manifest does not match ${PKG}@${VERSION} or lacks its main executable.`,
    )
  }
  if (!TARGET) {
    validatePackagedManifest(manifest, {
      artifact: path.basename(tarball),
      expectedName: PKG,
      target: 'npm',
      version: VERSION,
      ...(PKG === '@socketsecurity/cli'
        ? { env: { INLINED_SOCKET_CLI_LEGACY_BUILD: '1' } }
        : {}),
    })
    const readme = readFileSync(path.join(installedPackage, 'README.md'), 'utf8')
    const base = `https://raw.githubusercontent.com/SocketDev/socket-cli/v${VERSION}/assets/`
    for (const badge of [
      'coverage.svg',
      'badge-follow-x.svg',
      'badge-follow-bluesky.svg',
    ]) {
      const expected = base + badge
      if (!readme.includes(expected)) {
        throw new Error(
          `${PKG}@${VERSION} README is missing badge URL ${expected}.`,
        )
      }
    }
  }
  for (const bin of Object.keys(manifest.bin)) {
    const executable = './node_modules/.bin/' + bin
    if (TARGET && bin === main) {
      execFileSync('bash', ['-c', 'exec "$1" --help', 'smoke', executable], {
        cwd: consumer,
        stdio: 'inherit',
      })
    }
    const reported = execFileSync(
      'bash',
      ['-c', 'exec "$1" --version', 'smoke', executable],
      { cwd: consumer, encoding: 'utf8' },
    ).trimEnd()
    if (bin === main && reported !== VERSION) {
      throw new Error(`${bin} reported ${reported}; expected ${VERSION}.`)
    }
  }
} finally {
  // Windows can briefly keep handles open after the installed CLI exits.
  rmSync(consumer, { recursive: true, force: true, maxRetries: 10 })
}
