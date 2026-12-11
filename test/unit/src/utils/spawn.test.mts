import { describe, expect, it, vi } from 'vitest'

import { spawn } from '../../../../src/utils/spawn.mts'
import { Spinner } from '../../../../src/utils/spinner.mts'

describe('spawn', () => {
  it.each([0, 1])(
    'restores an active spinner when an interactive child exits with code %i',
    async code => {
      const spinner = new Spinner()
      vi.spyOn(spinner, 'isSpinning', 'get').mockReturnValue(true)
      const stop = vi.spyOn(spinner, 'stop').mockReturnValue(spinner)
      const start = vi.spyOn(spinner, 'start').mockReturnValue(spinner)
      const result = spawn(process.execPath, ['-e', `process.exit(${code})`], {
        spinner,
        stdio: 'inherit',
      })
      expect(stop).toHaveBeenCalledOnce()
      expect(start).not.toHaveBeenCalled()
      if (code) {
        await expect(result).rejects.toMatchObject({ code })
      } else {
        await expect(result).resolves.toMatchObject({ code })
      }
      expect(start).toHaveBeenCalledOnce()
    },
  )
})
