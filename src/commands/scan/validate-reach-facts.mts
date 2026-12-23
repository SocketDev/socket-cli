import { Ajv } from 'ajv'

type Component = {
  id?: string
  type?: string
  namespace?: string | null
  name?: string | null
  version?: string | null
  vulnerabilities?: Array<{
    ghsaId?: string | null
    cveId?: string | null
    reachabilityData?: { undeterminableReachability?: boolean } | null
    severity?: string | number | null
  }>
  manifestFiles?: Array<
    | string
    | {
        start?: number | null
        end?: number | null
        path?: string
        file?: string
        name?: string
      }
  >
  reachability?: Array<{
    ghsa_id?: string
    cve_id?: string
    reachability: Array<{ type: string }>
  }>
}

const text = { type: 'string' }
const nullableText = { type: ['string', 'null'] }
const line = { type: ['number', 'null'] }
const manifest = {
  anyOf: [
    text,
    {
      type: 'object',
      properties: {
        start: line,
        end: line,
        path: text,
        file: text,
        name: text,
      },
    },
  ],
}
const vulnerability = {
  type: 'object',
  properties: {
    ghsaId: nullableText,
    cveId: nullableText,
    reachabilityData: {
      type: ['object', 'null'],
      properties: { undeterminableReachability: { type: 'boolean' } },
    },
    severity: { type: ['string', 'number', 'null'] },
  },
}
const evidence = {
  type: 'object',
  // Check IDs first so a missing list doesn't hide an invalid advisory ID.
  allOf: [
    { properties: { ghsa_id: text, cve_id: text } },
    {
      required: ['reachability'],
      properties: {
        reachability: {
          type: 'array',
          items: {
            type: 'object',
            required: ['type'],
            properties: { type: text },
          },
        },
      },
    },
  ],
}
const component = {
  type: 'object',
  properties: {
    id: text,
    type: text,
    namespace: nullableText,
    name: nullableText,
    version: nullableText,
    vulnerabilities: { type: 'array', items: vulnerability },
    manifestFiles: { type: 'array', items: manifest },
    reachability: { type: 'array', items: evidence },
  },
}

// Rollup ships only the generated function. Keep extra fields untouched.
export const ajv = new Ajv({
  allowUnionTypes: true,
  code: { esm: true, source: true },
})
export default ajv.compile<{ components: Component[] }>({
  type: 'object',
  required: ['components'],
  properties: { components: { type: 'array', items: component } },
})
