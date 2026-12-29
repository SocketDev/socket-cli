import { expect, it } from 'vitest'

import { moveChoice } from '../../../../../src/utils/terminal/choices.mts'

const hidden = (index: number) => index === 2

it('wraps in both directions and skips hidden choices', () => {
  expect(moveChoice(-1, 1, 3)).toBe(0)
  expect(moveChoice(-1, -1, 3)).toBe(2)
  expect(moveChoice(1, 1, 3, hidden)).toBe(0)
  expect(moveChoice(0, -1, 3, hidden)).toBe(1)
  expect(moveChoice(-1, 1, 3, () => true)).toBe(-1)
  expect(moveChoice(-1, 1, 0)).toBe(-1)
})
