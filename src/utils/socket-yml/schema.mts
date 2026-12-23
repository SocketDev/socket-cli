export const options = {
  allErrors: true,
  code: { esm: true, source: true },
  coerceTypes: 'array',
  useDefaults: true,
} as const

export const paths = { type: 'array', items: { type: 'string' } }
export const rules = {
  type: 'object',
  additionalProperties: { type: 'boolean' },
}
