import { SEA_RESOURCES_DIRECTORY } from './archive.mts'

export const SEA_NODE_LICENSE_PATH = 'node-runtime-LICENSE'
export const SEA_SOCKET_PATCH_LICENSE_PATH = `${SEA_RESOURCES_DIRECTORY}/socket-patch-LICENSE.txt`

const TOOL_DIRECTORIES = {
  node: 'tools/node',
  opentui: 'dist/opentui',
  'socket-patch': SEA_RESOURCES_DIRECTORY,
  sfw: 'tools/sfw',
  'sfw-free': 'tools/sfw-free',
  uv: 'tools/uv',
} as const

export type SeaNativeTool = keyof typeof TOOL_DIRECTORIES

export function seaNativeToolPaths(id: SeaNativeTool, platform: string) {
  const directory = TOOL_DIRECTORIES[id]
  const filename =
    id === 'opentui'
      ? platform === 'win32'
        ? 'opentui.dll'
        : platform === 'darwin'
          ? 'libopentui.dylib'
          : 'libopentui.so'
      : `${id}${platform === 'win32' ? '.exe' : ''}`
  return {
    binary: `${directory}/${filename}`,
    digest: `${directory}/${id}.sha256`,
  }
}

export function nativeTarget(
  platform: string,
  arch: string,
  libc = platform === 'linux' && process.platform === 'linux'
    ? detectLinuxLibc()
    : undefined,
): string {
  return platform === 'linux' && libc === 'musl'
    ? `${platform}-${arch}-musl`
    : `${platform}-${arch}`
}

export function detectLinuxLibc(): 'glibc' | 'musl' {
  const { header } = process.report.getReport() as {
    header?: { glibcVersionRuntime?: string }
  }
  return header?.glibcVersionRuntime ? 'glibc' : 'musl'
}
