import { copyFile } from 'node:fs/promises'
import path from 'node:path'

import {
  detectLinuxLibc,
  seaNativeToolPaths,
} from '../../../src/sea/paths/native-tools.mts'
import { prepareNativeTestBinary } from '../../lib/apple-signing.mts'
import { digestFile } from '../../lib/digest-file.mts'

export const SIGNED_OPENTUI_PATH = 'SOCKET_CLI_NATIVE_TEST_SIGNED_OPENTUI'

export async function resolveOpenTuiLibrary() {
  const { getNodeAssets } = await import('@opentui/core/node-assets')
  const { arch, platform } = process
  if (
    (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') ||
    (arch !== 'arm64' && arch !== 'x64')
  ) {
    throw new Error(`OpenTUI does not support ${platform}-${arch}.`)
  }
  const target = {
    platform,
    arch,
    ...(platform === 'linux' ? { libc: detectLinuxLibc() } : {}),
  }
  const filename = path.basename(seaNativeToolPaths('opentui', platform).binary)
  return selectOpenTuiLibrary(getNodeAssets(target), target, filename)
}

export async function signOpenTuiLibrary(
  stage: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const { source } = await resolveOpenTuiLibrary()
  const binaryPath = path.join(stage, path.basename(source))
  // Sign a private copy. The installed dependency can be shared by other builds.
  await copyFile(source, binaryPath)
  const sourceSha256 = await digestFile(binaryPath)
  await prepareNativeTestBinary({
    binaryPath,
    sourceSha256,
    kind: 'library',
    env,
  })
  return binaryPath
}

type Asset = { key: string; source: string }

export function selectOpenTuiLibrary(
  assets: readonly Asset[],
  target: { platform: string; arch: string; libc?: 'glibc' | 'musl' },
  filename: string,
) {
  const libcSuffix =
    target.platform === 'linux' && target.libc === 'musl' ? '-musl' : ''
  const expected = `@opentui/core-${target.platform}-${target.arch}${libcSuffix}/${filename}`
  let library: Asset | undefined
  for (const asset of assets) {
    const { key } = asset
    if (key === expected && !library) {
      library = asset
    } else if (
      key === '@opentui/core/parser.worker.js' ||
      key === 'web-tree-sitter/tree-sitter.wasm' ||
      (key.startsWith('@opentui/core/assets/') &&
        (key.endsWith('.wasm') || key.endsWith('.scm')))
    ) {
      // Our controls render plain text and never start the syntax parser.
      continue
    } else {
      throw new Error(`Unexpected OpenTUI asset ${key} for ${expected}`)
    }
  }
  if (!library) {
    throw new Error(`Missing OpenTUI library ${expected}`)
  }
  return library
}
