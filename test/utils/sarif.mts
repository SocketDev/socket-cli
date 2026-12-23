import { reportAssertion } from './report-schema.mts'
import sarifSchema from '../fixtures/schemas/sarif/sarif-schema-2.1.0.json' with {
  type: 'json',
}

export const expectValidSarif = reportAssertion(sarifSchema)
