import { execFile, execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import UPNG from 'upng-js'

import {
  PngQualityError,
  hasPngBackground,
  isSimplePng,
  samePngDisplayMetadata,
} from './png-format.mts'
import { cachedDownload } from '../../../src/sea/download-cache.mts'

const version = '10.2.1'

// SHA-256 digests published with the upstream release. The static Linux
// archives run on both glibc and musl.
const releases = {
  'darwin-arm64': [
    'aarch64-apple-darwin',
    '7039fcfc78e8aa1ed2b57d848057a0296f082e92b3e1807ac65402d10d926764',
  ],
  'darwin-x64': [
    'x86_64-apple-darwin',
    '111883bbe42b25e01cb1ca41f39f8094e4830b173f0e42be342ecc4ca48f3131',
  ],
  'linux-arm64': [
    'aarch64-unknown-linux-musl',
    'ff21aa2a005b324c8dfbdf13cd2f469fb6728b27dacded82635824ecd12e3b35',
  ],
  'linux-x64': [
    'x86_64-unknown-linux-musl',
    '1813750ef592c5350ca79c88f98b2c0876d05c826dc7156245256d4255c1ad17',
  ],
  'win32-ia32': [
    'i686-pc-windows-msvc',
    'cd7bd71b865d77ff1fdcd81803161276d0d62627de97f2ef7b201c6e0ff34042',
  ],
  'win32-x64': [
    'x86_64-pc-windows-msvc',
    '7e940f83ee46874b73f53031f96a15834cb70b220af27391fb06fe7b4dd798e1',
  ],
} as const

export function oxipngRelease(
  platform = process.platform,
  arch = process.arch,
) {
  // Windows on Arm can run the upstream x64 executable.
  const key =
    platform === 'win32' && arch === 'arm64'
      ? 'win32-x64'
      : `${platform}-${arch}`
  const target = releases[key as keyof typeof releases]
  if (!target) {
    throw new Error(`Oxipng ${version} has no release for ${key}.`)
  }
  const [triple, digest] = target
  const stem = `oxipng-${version}-${triple}`
  const windows = platform === 'win32'
  const name = windows ? 'oxipng.exe' : 'oxipng'
  const archive = windows ? `${stem}.zip` : `${stem}.tar.gz`
  return {
    digest,
    name,
    member: `${stem}/${name}`,
    url: `https://github.com/oxipng/oxipng/releases/download/v${version}/${archive}`,
  }
}

export async function extractOxipng() {
  const { digest, member, name, url } = oxipngRelease()
  const archive = await cachedDownload(
    url,
    {
      algorithm: 'sha256',
      digest,
      maxBytes: 16 * 1024 * 1024,
      cacheRoot: path.join(os.homedir(), '.cache', 'socket-cli', 'asset-tools'),
    },
    async () => {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) {
        throw new Error(
          `Could not download Oxipng (${response.status}) from ${url}`,
        )
      }
      return Buffer.from(await response.arrayBuffer())
    },
  )
  const dir = await mkdtemp(path.join(os.tmpdir(), 'socket-oxipng-'))
  try {
    // Native Windows tar (bsdtar) reads both zip and tar.gz. GNU tar needs
    // an explicit gzip flag on a pipe, so extract from a named file.
    const archivePath = path.join(dir, path.basename(url))
    await writeFile(archivePath, archive)
    const systemRoot = process.env['SystemRoot']
    const tar =
      process.platform === 'win32' && systemRoot
        ? path.join(systemRoot, 'System32', 'tar.exe')
        : 'tar'
    const bytes = execFileSync(tar, ['-xOf', archivePath, member], {
      maxBuffer: 16 * 1024 * 1024,
    })
    const executable = path.join(dir, name)
    await writeFile(executable, bytes, { mode: 0o700 })
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
    return executable
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

let executable: Promise<string> | undefined

// Use the same decoder as Termless without loading the terminal test harness.
export function decodePngRgba(png: Uint8Array) {
  const image = UPNG.decode(Uint8Array.from(png).buffer)
  const [frame] = UPNG.toRGBA8(image)
  if (!frame) {
    throw new PngQualityError('PNG has no frame.')
  }
  return {
    width: image.width,
    height: image.height,
    data: new Uint8Array(frame),
  }
}

export function assertSamePngPixels(
  original: Uint8Array,
  candidate: Uint8Array,
) {
  const before = decodePngRgba(original)
  let after: ReturnType<typeof decodePngRgba>
  try {
    after = decodePngRgba(candidate)
  } catch (cause) {
    throw new PngQualityError('Cannot decode Oxipng candidate.', { cause })
  }
  if (before.width !== after.width || before.height !== after.height) {
    throw new PngQualityError('PNG dimensions changed.')
  }
  if (Buffer.compare(before.data, after.data) !== 0) {
    throw new PngQualityError('PNG pixel data changed.')
  }
}

export async function optimizeLosslessPng(
  png: Uint8Array,
  level: 4 | 6 | 'zopfli' = 4,
): Promise<Buffer> {
  const original = Buffer.from(png)
  // Our RGBA8 verifier checks a single frame. Preserve files whose animation,
  // color depth, or other metadata it cannot validate.
  if (!isSimplePng(original, { keepBackground: true })) {
    return original
  }
  executable ??= extractOxipng().catch(error => {
    executable = undefined
    throw error
  })
  const options =
    level === 'zopfli' ? ['-o', '6', '-z', '--zi', '15'] : ['-o', String(level)]
  if (hasPngBackground(original)) {
    options.push('--keep', 'bKGD,pHYs,sRGB', '--np')
  }
  // Keep the terminal responsive while Oxipng compresses a large file.
  const binary = await executable
  const candidate = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      binary,
      [...options, '--quiet', '--stdout', '-'],
      { encoding: 'buffer', maxBuffer: original.length + 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error)
        } else {
          resolve(stdout)
        }
      },
    )
    child.stdin?.on('error', reject).end(original)
  })
  if (candidate.length >= original.length) {
    return original
  }
  if (!samePngDisplayMetadata(original, candidate)) {
    throw new PngQualityError('PNG display metadata changed.')
  }
  assertSamePngPixels(original, candidate)
  return candidate
}
