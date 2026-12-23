import { Ajv } from 'ajv'
import addFormats from 'ajv-formats'
import { expect } from 'vitest'

import sarifSchema from '../fixtures/schemas/sarif/sarif-schema-2.1.0.json' with {
  type: 'json',
}

const ajv = new Ajv({ allErrors: true, strict: false, unicodeRegExp: false })
addFormats(ajv)
const validate = ajv.compile(sarifSchema)

export function expectValidSarif(report: unknown) {
  expect(validate(report), JSON.stringify(validate.errors)).toBe(true)
}
