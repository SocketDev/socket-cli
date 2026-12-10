import { expect, it, vi } from 'vitest'

import { withNativeUi } from '../../../../src/sea/native-ui.mts'
import { getBundledTool } from '../../../../src/sea/runtime.mts'

vi.mock('../../../../src/sea/runtime.mts', () => ({ getBundledTool: vi.fn() }))

it('shares a native UI load and retries extraction after it fails', async () => {
  const extract = vi.mocked(getBundledTool)
  extract.mockRejectedValueOnce(new Error('first extraction failed'))
  extract.mockRejectedValueOnce(new Error('second extraction failed'))
  const use = vi.fn()

  const loads = [withNativeUi(use), withNativeUi(use)]
  await Promise.all(
    loads.map(load => expect(load).rejects.toThrow('first extraction failed')),
  )
  expect(extract).toHaveBeenCalledTimes(1)

  await expect(withNativeUi(use)).rejects.toThrow('second extraction failed')
  expect(extract).toHaveBeenCalledTimes(2)
  expect(use).not.toHaveBeenCalled()
})
