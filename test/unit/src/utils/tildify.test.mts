import path from 'node:path'

import { describe, expect, it } from 'vitest'

import constants from '../../../../src/constants.mts'
import { tildify } from '../../../../src/utils/tildify.mts'

describe('home path display', () => {
  it('abbreviates the home directory while preserving child paths', () => {
    expect(
      tildify(path.join(constants.homePath, 'projects', 'socket-cli')),
    ).toBe('~/projects/socket-cli')
  })

  it('keeps sibling paths that only share the home directory prefix', () => {
    expect(tildify(`${constants.homePath}-archive/project`)).toBe(
      `${constants.homePath}-archive/project`,
    )
  })

  it('abbreviates the home directory itself with a trailing separator', () => {
    expect(tildify(constants.homePath)).toBe('~/')
  })
})
