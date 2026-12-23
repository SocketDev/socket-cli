import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { nativeTargets } from './packages.mts'
import { isMainModule } from '../lib/is-main-module.mts'

const keyRevision = 'aa9c60e03ede6da1e133786ee621a6083b3a5e71'
const keyDigest =
  '1a27df3b391ebb75841536d27cc649c2baca2b8ad6588eb035b42e492c7bfab7'

function verifiedChecksums(version: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'node-release-'))
  try {
    const base = `https://nodejs.org/dist/v${version}/SHASUMS256.txt`
    const keys = `https://raw.githubusercontent.com/nodejs/release-keys/${keyRevision}/gpg-only-active-keys/pubring.kbx`
    const download = (url: string, file: string) => {
      const output = path.join(dir, file)
      execFileSync('curl', ['-q', '-fsS', '-o', output, url])
      return output
    }
    const keyring = download(keys, 'pubring.kbx')
    if (
      createHash('sha256').update(readFileSync(keyring)).digest('hex') !==
      keyDigest
    ) {
      throw new Error('Node release keyring failed SHA-256 verification')
    }
    const sums = download(base, 'SHASUMS256.txt')
    const signature = download(`${base}.sig`, 'SHASUMS256.txt.sig')
    execFileSync('gpgv', ['--keyring', keyring, signature, sums], {
      stdio: 'inherit',
    })
    return readFileSync(sums, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function nodeArchivePins(
  version: string,
  sums: string,
): Record<string, string> {
  const pins: Record<string, string> = {}
  const lines = sums.split(/\r?\n/)
  const archives = nativeTargets.flatMap(target => {
    const platform = target.replace(/^win32-/, 'win-')
    const extensions = platform.startsWith('win-')
      ? ['zip']
      : ['tar.gz', 'tar.xz']
    return extensions.map(ext => `node-v${version}-${platform}.${ext}`)
  })
  archives.push(`node-v${version}.tar.xz`)
  for (const archive of archives) {
    const matches = lines.flatMap(line => {
      const match = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line)
      return match?.[2] === archive ? [match[1]!.toLowerCase()] : []
    })
    if (matches.length !== 1) {
      throw new Error(`Expected one SHA-256 hash for ${archive}`)
    }
    pins[archive] = matches[0]!
  }
  return pins
}

if (isMainModule(import.meta.url)) {
  const version = process.argv[2]?.replace(/^v/, '')
  if (!version || !/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version)) {
    throw new Error('Pass the exact Node version to update-node-pins.mts')
  }
  const node = nodeArchivePins(version, verifiedChecksums(version))
  const tools = '.config/release-tools.json'
  const config = JSON.parse(readFileSync(tools, 'utf8'))
  writeFileSync(tools, JSON.stringify({ ...config, node }, null, 2) + '\n')
  writeFileSync('src/sea/.node-version', `${version}\n`)
}
