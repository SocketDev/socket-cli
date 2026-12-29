import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'

import { nativeOptionalDependencies } from './packages.mts'

import type { Buffer } from 'node:buffer'

export type Variant = {
  expectedName: string
  version: string
  artifact: string
  target: 'npm' | 'sea'
  env?: Record<string, string>
}

export function readPackagedManifest(bytes: Buffer): Record<string, unknown> {
  // pnpm packs npm packages as gzip-compressed POSIX tar archives.
  const tar = gunzipSync(bytes)
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) {
      break
    }
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/, '')
    const prefix = header.toString('utf8', 345, 500).replace(/\0.*$/, '')
    const entry = prefix ? `${prefix}/${name}` : name
    const sizeText = header
      .toString('ascii', 124, 136)
      .replace(/\0.*$/, '')
      .trim()
    if (!/^[0-7]+$/.test(sizeText)) {
      throw new Error('Invalid tar entry size')
    }
    const size = Number.parseInt(sizeText, 8)
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) {
      throw new Error('Truncated tar entry')
    }
    if (entry === 'package/package.json') {
      return JSON.parse(tar.toString('utf8', dataStart, dataEnd)) as Record<
        string,
        unknown
      >
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  throw new Error('No package/package.json entry in npm tarball')
}

export function validatePackagedManifest(
  manifest: Record<string, unknown>,
  variant: Variant,
): void {
  const standardBins = {
    socket: 'bin/cli.js',
    'socket-npm': 'bin/npm-cli.js',
    'socket-npx': 'bin/npx-cli.js',
    'socket-pnpm': 'bin/pnpm-cli.js',
    'socket-yarn': 'bin/yarn-cli.js',
  }
  if (
    variant.target === 'sea' &&
    !isDeepStrictEqual(
      manifest['optionalDependencies'],
      nativeOptionalDependencies(variant.version),
    )
  ) {
    throw new Error(
      `Native launcher optional dependencies mismatch: ${variant.artifact}`,
    )
  }
  const expectedBins =
    variant.target === 'sea'
      ? { socket: 'socket.cjs' }
      : variant.expectedName === '@socketsecurity/cli' &&
          variant.env?.['INLINED_SOCKET_CLI_LEGACY_BUILD']
        ? { cli: 'bin/cli.js', ...standardBins }
        : variant.expectedName === '@socketsecurity/cli-with-sentry'
          ? {
              'cli-with-sentry': 'bin/cli.js',
              'socket-with-sentry': 'bin/cli.js',
              'socket-npm-with-sentry': 'bin/npm-cli.js',
              'socket-npx-with-sentry': 'bin/npx-cli.js',
              'socket-pnpm-with-sentry': 'bin/pnpm-cli.js',
              'socket-yarn-with-sentry': 'bin/yarn-cli.js',
            }
          : standardBins
  if (
    manifest['name'] !== variant.expectedName ||
    manifest['version'] !== variant.version
  ) {
    throw new Error(
      `Tarball metadata mismatch: expected ${variant.expectedName}@${variant.version}, got ${String(manifest['name'])}@${String(manifest['version'])}`,
    )
  }
  if (!isDeepStrictEqual(manifest['bin'], expectedBins)) {
    throw new Error(`Tarball CLI bin map mismatch: ${variant.artifact}`)
  }
}
