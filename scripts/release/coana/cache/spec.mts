import { compile, defineSchema } from 'ata-validator'

import type { Infer } from 'ata-validator'

const location = defineSchema({
  type: 'object',
  properties: {
    env: {
      type: 'array',
      items: { enum: ['XDG_CACHE_HOME'] },
      uniqueItems: true,
    },
    homePath: { type: 'string' },
  },
  required: ['env', 'homePath'],
  additionalProperties: false,
})

const cacheSpec = defineSchema({
  type: 'object',
  properties: {
    format: { const: 1 },
    locations: {
      type: 'object',
      properties: {
        default: location,
        linux: location,
        darwin: location,
        win32: {
          ...location,
          properties: {
            ...location.properties,
            env: {
              ...location.properties.env,
              items: { enum: ['LOCALAPPDATA', 'XDG_CACHE_HOME'] },
            },
          },
        },
      },
      required: ['default', 'linux', 'darwin', 'win32'],
      additionalProperties: false,
    },
    root: { type: 'string' },
    objects: { type: 'string' },
    lookup: { type: 'string' },
  },
  required: ['format', 'locations', 'root', 'objects', 'lookup'],
  additionalProperties: false,
})

const validateCacheSpec = compile<Infer<typeof cacheSpec>>(cacheSpec)

function checkCachePath(value: string, home = false): void {
  if (
    (!home && value !== value.toLowerCase()) ||
    !/^[a-zA-Z0-9_./-]+$/u.test(value) ||
    !value
      .split('/')
      .every(
        part =>
          /^\.?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/u.test(part.toLowerCase()) &&
          !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/u.test(
            part.toLowerCase(),
          ),
      )
  ) {
    throw new Error('Invalid Coana cache path.')
  }
}

function checkLookup(value: string): void {
  const parts = value.split('/')
  if (
    parts[0] === '%VERSION%' ||
    parts[0] === '%COMPONENT%' ||
    parts.filter(part => part === '%VERSION%').length !== 1 ||
    parts.filter(part => part === '%COMPONENT%').length !== 1
  ) {
    throw new Error('Invalid Coana cache lookup path.')
  }
  checkCachePath(
    parts
      .map(part =>
        part === '%VERSION%' || part === '%COMPONENT%' ? 'key' : part,
      )
      .join('/'),
  )
}

export function parseCacheSpec(input: unknown) {
  const result = validateCacheSpec(input)
  if (!result.valid) {
    throw new Error('Invalid Coana cache protocol.', { cause: result.errors })
  }
  const spec = result.data
  checkCachePath(spec.objects)
  checkCachePath(spec.root.replaceAll('%FORMAT%', String(spec.format)))
  checkLookup(spec.lookup)
  for (const { homePath } of Object.values(spec.locations)) {
    checkCachePath(homePath, true)
  }
  if (spec.objects.split('/')[0] === spec.lookup.split('/')[0]) {
    throw new Error('Invalid Coana cache layout.')
  }
  return spec
}
