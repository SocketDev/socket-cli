import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_JSON,
  FLAG_MARKDOWN,
} from '../../../../../src/constants.mts'
import { withTmpDir } from '../../../../../src/utils/fs.mts'
import { cmdit, spawnCdxgenHelp, spawnSocketCli } from '../../../../utils.mts'

describe('socket cdxgen', async () => {
  const { binCliPath } = constants
  const spawnInTempProject = (cmd: string[]) =>
    withTmpDir('socket-cdxgen-cli-', cwd =>
      spawnSocketCli(binCliPath, cmd, { cwd }),
    )

  cmdit(
    ['cdxgen', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnCdxgenHelp(cmd)
      expect(code).toBe(0)
      expect(stdout + stderr).toContain('CycloneDX Generator')
      expect(stdout + stderr).toContain('cdxgen [command]')
      expect(stderr).toContain('`socket cdxgen`')
    },
  )

  cmdit(
    ['cdxgen', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should handle dry-run without path',
    async cmd => {
      const { code, stderr, stdout } = await spawnInTempProject(cmd)
      // With dry-run, cdxgen exits early.
      expect(stdout).toContain('[DryRun]: Bailing now')
      expect(code, 'dry-run should exit with code 0').toBe(0)
    },
  )

  cmdit(
    ['cdxgen', '.', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should handle path with dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnInTempProject(cmd)
      // With dry-run, should bail before actually running cdxgen.
      expect(stdout).toContain('[DryRun]: Bailing now')
      expect(code, 'dry-run should exit with code 0').toBe(0)
    },
  )

  cmdit(
    ['cdxgen', '.', FLAG_JSON, FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    `should support ${FLAG_JSON} flag`,
    async cmd => {
      const { code, stderr, stdout } = await spawnInTempProject(cmd)
      // With dry-run, should bail before actually running cdxgen.
      expect(stdout).toContain('[DryRun]: Bailing now')
      expect(code, 'dry-run should exit with code 0').toBe(0)
    },
  )

  cmdit(
    ['cdxgen', '.', FLAG_MARKDOWN, FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    `should support ${FLAG_MARKDOWN} flag`,
    async cmd => {
      const { code, stderr, stdout } = await spawnInTempProject(cmd)
      expect(stdout).toContain('[DryRun]: Bailing now')
      expect(code, 'dry-run should exit with code 0').toBe(0)
    },
  )
})
