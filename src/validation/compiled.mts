import { Validator } from 'ata-validator'

import schemas from './schemas.mts'

// Source runs interpret the schemas. Rollup replaces this whole module
// with Ata's compact bundle for both npm and native releases.
export default schemas.map(schema => {
  const validator = new Validator(schema, {
    engine: 'interpreter',
    richErrors: false,
    useDefaults: false,
  })
  return (input: unknown) => validator.validate(input)
})
