import { expect, it, vi } from 'vitest'

import { outputSecurityPolicy } from '../../../../../src/commands/organization/output-security-policy.mts'
import { logger } from '../../../../../src/utils/logger.mts'

it('lists security actions and skips extra fields from the API', async () => {
  const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
  try {
    await outputSecurityPolicy(
      {
        ok: true,
        data: {
          securityPolicyDefault: 'warn',
          securityPolicyRules: {
            zRule: { action: 'error' },
            aRule: { action: 'warn' },
            extra: null,
            metadata: { action: 0 },
          },
        },
      },
      'markdown',
    )
    const table = log.mock.calls
      .flat()
      .find(value => String(value).includes('aRule'))
    expect(table).toMatch(/aRule[^\n]*warn[\s\S]*zRule[^\n]*error/u)
    expect(table).not.toMatch(/extra|metadata/u)
  } finally {
    log.mockRestore()
  }
})
