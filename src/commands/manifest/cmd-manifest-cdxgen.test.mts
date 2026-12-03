import { describe, expect, it } from 'vitest'

import { cleanOutput, cmdit, spawnCdxgenHelp } from '../../../test/utils.mts'
import constants, { FLAG_CONFIG, FLAG_HELP } from '../../constants.mts'
import { LOG_SYMBOLS } from '../../utils/logger.mts'
import { spawn } from '../../utils/spawn.mts'

import type { MatcherContext } from '@vitest/expect'

type PromiseSpawnOptions = Exclude<Parameters<typeof spawn>[2], undefined> & {
  encoding?: BufferEncoding | undefined
}

function createIncludeMatcher(streamName: 'stdout' | 'stderr') {
  return function (this: MatcherContext, received: any, expected: string) {
    const { isNot } = this
    const strippedExpected = cleanOutput(expected)
    const stream = cleanOutput(received?.[streamName] || '')
    return {
      // Do not alter your "pass" based on isNot. Vitest does it for you.
      pass: !!stream?.includes?.(strippedExpected),
      message: () =>
        `spawn.${streamName} ${isNot ? 'does NOT include' : 'includes'} \`${strippedExpected}\`: ${stream}`,
    }
  }
}

// Register custom matchers.
expect.extend({
  toHaveStdoutInclude: createIncludeMatcher('stdout'),
  toHaveStderrInclude: createIncludeMatcher('stderr'),
})

describe('socket manifest cdxgen', async () => {
  const { binCliPath } = constants

  const spawnOpts: PromiseSpawnOptions = {
    env: {
      ...process.env,
      ...constants.processEnv,
      SOCKET_CLI_CONFIG: '{}',
    },
  }

  describe('command forwarding', async () => {
    for (const { args, banner } of [
      {
        args: ['manifest', 'cdxgen', '-h'],
        banner: '`socket manifest cdxgen`',
      },
      {
        args: ['cdxgen', FLAG_HELP, FLAG_CONFIG, '{}'],
        banner: '`socket cdxgen`',
      },
    ]) {
      cmdit(args, 'forwards help to cdxgen', async cmd => {
        const { code, stderr, stdout } = await spawnCdxgenHelp(cmd)
        expect(code, `cdxgen help exited ${code}\n${stdout}\n${stderr}`).toBe(0)
        expect(stdout + stderr).toContain('CycloneDX Generator')
        expect(stdout + stderr).toContain('cdxgen [command]')
        expect(stderr).toContain(banner)
      })
    }

    it('should not forward an unknown short flag to cdxgen', async () => {
      const command = '-u'
      await expect(
        spawn(
          constants.execPath,
          [binCliPath, 'manifest', 'cdxgen', command],
          spawnOpts,
        ),
        // @ts-ignore toHaveStderrInclude is defined above.
      ).rejects.toHaveStderrInclude(
        `${LOG_SYMBOLS.fail} Unknown argument: ${command}`,
      )
    })

    it('should not forward an unknown flag to cdxgen', async () => {
      const command = '--unknown'
      await expect(
        spawn(
          constants.execPath,
          [binCliPath, 'manifest', 'cdxgen', command],
          spawnOpts,
        ),
        // @ts-ignore toHaveStderrInclude is defined above
      ).rejects.toHaveStderrInclude(
        `${LOG_SYMBOLS.fail} Unknown argument: ${command}`,
      )
    })

    it('should not forward multiple unknown flags to cdxgen', async () => {
      await expect(
        () =>
          spawn(
            constants.execPath,
            [binCliPath, 'manifest', 'cdxgen', '-u', '-h', '--unknown'],
            spawnOpts,
          ),
        // @ts-ignore toHaveStderrInclude is defined above
      ).rejects.toHaveStderrInclude(
        `${LOG_SYMBOLS.fail} Unknown arguments: -u and --unknown`,
      )
    })
  })
})
