import path from 'node:path'

import { expect, it } from 'vitest'

import { terminalSnapshotPaths } from '../../../../scripts/paths/terminal-tests.mts'

it('uses the checkout for the snapshot and default artifact directories', () => {
  const root = path.resolve('checkout')

  expect(terminalSnapshotPaths(root, {})).toEqual({
    snapshotsDir: path.join(root, 'test', 'snapshots', 'termless'),
    artifactsDir: path.join(root, 'build', 'native-test-artifacts'),
  })
})

it('honors the runner artifact override without moving the snapshots', () => {
  const root = path.resolve('checkout')
  const artifactsDir = path.resolve('runner-artifacts')

  expect(
    terminalSnapshotPaths(root, {
      SOCKET_CLI_NATIVE_TEST_ARTIFACTS: artifactsDir,
    }),
  ).toEqual({
    snapshotsDir: path.join(root, 'test', 'snapshots', 'termless'),
    artifactsDir,
  })
})
