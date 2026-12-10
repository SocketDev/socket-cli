import path from 'node:path'
import process from 'node:process'

// Git paths use forward slashes on every platform.
export const TERMINAL_SNAPSHOTS_DIR = 'test/snapshots/termless'

export const NATIVE_TEST_GLOB = 'test/integration/**/*.native.test.mts'

export const NATIVE_SNAPSHOT_TEST_FILES = [
  'test/integration/src/commands/cli.native.test.mts',
  'test/integration/src/commands/cli-behavior.native.test.mts',
  'test/integration/src/commands/tui.native.test.mts',
] as const

export function nativeTestArtifactsRoot(root = process.cwd()): string {
  return path.join(root, 'build/native-test-artifacts')
}

export function terminalSnapshotPaths(
  root = process.cwd(),
  env = process.env,
): { snapshotsDir: string; artifactsDir: string } {
  return {
    snapshotsDir: path.join(root, TERMINAL_SNAPSHOTS_DIR),
    artifactsDir:
      env['SOCKET_CLI_NATIVE_TEST_ARTIFACTS'] ?? nativeTestArtifactsRoot(root),
  }
}
