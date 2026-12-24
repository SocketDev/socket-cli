import { Validator } from 'ata-validator'
import { expect } from 'vitest'

export function reportAssertion(schema: object) {
  // Check the report as written, without filling in missing fields.
  const validator = new Validator(schema, {
    assertFormat: true,
    engine: 'interpreter',
    useDefaults: false,
  })
  return (report: unknown) => {
    const result = validator.validate(report)
    expect(result.valid, JSON.stringify(result.errors)).toBe(true)
  }
}
