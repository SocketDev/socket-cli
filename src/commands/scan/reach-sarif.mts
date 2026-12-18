import * as z from 'zod/mini'

import { createSarifReport } from './sarif.mts'
import { InputError } from '../../utils/errors.mts'
import { createPurlObject } from '../../utils/purl.mts'

const text = z.string()
const manifest = z.union([
  text,
  z.object({
    start: z.nullish(z.number()),
    end: z.nullish(z.number()),
    path: z.optional(text),
    file: z.optional(text),
    name: z.optional(text),
  }),
])
const vulnerability = z.object({
  ghsaId: z.nullish(text),
  cveId: z.nullish(text),
  reachabilityData: z.nullish(
    z.object({ undeterminableReachability: z.optional(z.boolean()) }),
  ),
  severity: z.nullish(z.union([text, z.number()])),
})
const component = z.object({
  id: z.optional(text),
  type: z.optional(text),
  namespace: z.nullish(text),
  name: z.nullish(text),
  version: z.nullish(text),
  vulnerabilities: z.optional(z.array(vulnerability)),
  manifestFiles: z.optional(z.array(manifest)),
  reachability: z.optional(
    z.array(
      z.object({
        ghsa_id: z.optional(text),
        cve_id: z.optional(text),
        reachability: z.array(z.object({ type: text })),
      }),
    ),
  ),
})
const factsSchema = z.object({ components: z.array(component) })
const potential = new Set([
  'error',
  'unknown',
  'maybe_reachable',
  'potentially_reachable',
  'undeterminable_reachability',
])

// Prefer confirmed or possible exposure across workspaces. An inapplicable
// workspace can only decide the outcome when all verdicts are inapplicable.
const statePriority = [
  'reachable',
  'maybe_reachable',
  'potentially_reachable',
  'undeterminable_reachability',
  'unknown',
  'direct_dependency',
  'missing_support',
  'pending',
  'unreachable',
  'error',
]

function representativeState(states: Set<string>): string {
  return (
    statePriority.find(state => states.has(state)) ??
    [...states].filter(state => state !== 'not_applicable').sort()[0] ??
    'not_applicable'
  )
}

type ManifestLocation = {
  uri: string
  startLine?: number | undefined
  endLine?: number | undefined
}

// One result per manifest. Prefer the earliest known line for repeated paths.
function indexLocations(locations: ManifestLocation[]) {
  const byUri = new Map<string, ManifestLocation>()
  for (const location of locations) {
    const previous = byUri.get(location.uri)
    if (
      !previous ||
      (location.startLine ?? Infinity) < (previous.startLine ?? Infinity) ||
      (location.startLine === previous.startLine &&
        (location.endLine ?? Infinity) < (previous.endLine ?? Infinity))
    ) {
      byUri.set(location.uri, location)
    }
  }
  return byUri
}

type Instance = {
  name: string
  version: string
  ecosystem: string
  advisory: string
  advisoryAliases: string[]
  cveId: string | null
  ghsaId: string | null
  purl: string
  state: string
  severity: string
  locations: ManifestLocation[]
}

export type Grouping = 'instance' | 'alert'
export type ReachFilter =
  | 'all'
  | 'reachable'
  | 'potentially'
  | 'reachable-or-potentially'

function severityFor(
  state: string,
  undeterminable: boolean,
  original: string | number | null | undefined,
): string {
  if (state === 'reachable') {
    return 'critical'
  }
  if (state === 'unknown' || state === 'error' || undeterminable) {
    return 'high'
  }
  if (state === 'unreachable') {
    return 'low'
  }
  if (typeof original === 'number') {
    if (original >= 9) {
      return 'critical'
    }
    if (original >= 7) {
      return 'high'
    }
    if (original >= 4) {
      return 'medium'
    }
    return 'low'
  }
  return original?.toLowerCase() || 'low'
}

export function selectReachabilityInstances(
  data: unknown,
  filter: ReachFilter,
): Instance[] {
  const parsed = factsSchema.safeParse(data)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new InputError(
      `Invalid reachability facts at ${issue?.path.join('.') || 'root'}: ${issue?.message}`,
    )
  }
  const instances: Instance[] = []
  for (const comp of parsed.data.components) {
    if (!comp.vulnerabilities?.length) {
      continue
    }
    const name = comp.name || comp.id
    const ecosystem = comp.type
    if (!name || !ecosystem) {
      throw new InputError(
        'A component with vulnerabilities must include its package type and name or ID.',
      )
    }
    const version = comp.version || 'unknown-version'
    const purl = createPurlObject({
      type: ecosystem,
      namespace: comp.namespace || undefined,
      name,
      version: comp.version || undefined,
      throws: false,
    })?.toString()
    if (!purl) {
      throw new InputError(`Invalid package coordinates for ${name}.`)
    }
    const locations: ManifestLocation[] = (comp.manifestFiles ?? []).map(
      entry => {
        const uri =
          typeof entry === 'string'
            ? entry
            : entry.path || entry.file || entry.name
        if (!uri) {
          throw new InputError(`Missing manifest path for ${purl}.`)
        }
        const start = typeof entry === 'string' ? undefined : entry.start
        const end = typeof entry === 'string' ? undefined : entry.end
        const startLine =
          start && start > 0 && Number.isSafeInteger(start) ? start : undefined
        const endLine =
          startLine && end && end >= startLine && Number.isSafeInteger(end)
            ? end
            : undefined
        return { uri, startLine, endLine }
      },
    )
    if (!locations.length) {
      locations.push({ uri: purl })
    }
    const manifests = [...indexLocations(locations).values()]
    const reach = new Map<string, Set<string>>()
    const aliases = new Map<string, Set<string>>()
    for (const entry of comp.reachability ?? []) {
      const ids = [entry.ghsa_id, entry.cve_id]
        .map(id => id?.trim().toUpperCase() ?? '')
        .filter(Boolean)
      if (!ids.length) {
        throw new InputError(
          `Missing advisory ID in reachability data for ${purl}.`,
        )
      }
      const verdicts = entry.reachability.map(
        verdict =>
          verdict.type.trim().toLowerCase().replace(/[- ]/g, '_') || 'unknown',
      )
      for (const id of ids) {
        const states = reach.get(id) ?? new Set<string>()
        for (const state of verdicts.length ? verdicts : ['unknown']) {
          states.add(state)
        }
        reach.set(id, states)
        const linked = aliases.get(id) ?? new Set<string>()
        for (const alias of ids) {
          linked.add(alias)
        }
        aliases.set(id, linked)
      }
    }
    for (const vuln of comp.vulnerabilities) {
      const advisory = vuln.ghsaId || vuln.cveId
      if (!advisory) {
        throw new InputError(`Missing vulnerability ID for ${purl}.`)
      }
      const undeterminable =
        vuln.reachabilityData?.undeterminableReachability === true
      const ghsaId = vuln.ghsaId?.trim().toUpperCase() ?? ''
      const cveId = vuln.cveId?.trim().toUpperCase() ?? ''
      const states = new Set([
        ...(reach.get(ghsaId) ?? []),
        ...(reach.get(cveId) ?? []),
      ])
      if (!states.size) {
        states.add(
          !undeterminable && 'reachabilityData' in vuln
            ? 'not_applicable'
            : 'unknown',
        )
      }
      const state = representativeState(states)
      if (state === 'not_applicable') {
        continue
      }
      const isPotential = undeterminable || potential.has(state)
      if (filter === 'reachable' && state !== 'reachable') {
        continue
      }
      if (filter === 'potentially' && !isPotential) {
        continue
      }
      if (
        filter === 'reachable-or-potentially' &&
        !isPotential &&
        state !== 'reachable'
      ) {
        continue
      }
      instances.push({
        name,
        version,
        ecosystem,
        advisory,
        advisoryAliases: [
          ...(aliases.get(ghsaId) ?? []),
          ...(aliases.get(cveId) ?? []),
        ],
        ghsaId: vuln.ghsaId ?? null,
        cveId: vuln.cveId ?? null,
        purl,
        locations: manifests,
        state,
        severity: severityFor(state, undeterminable, vuln.severity),
      })
    }
  }
  return instances
}

export function createReachabilitySarif(
  data: unknown,
  grouping: Grouping,
  filter: ReachFilter,
) {
  const groups = new Map<string, Instance[]>()
  const findings = []
  for (const item of selectReachabilityInstances(data, filter)) {
    if (grouping === 'instance') {
      for (const location of item.locations) {
        findings.push({
          item,
          location,
          properties: {
            source: 'socket-facts',
            reachability: item.state,
            purl: item.purl,
            ghsaId: item.ghsaId,
            cveId: item.cveId,
          },
        })
      }
    } else {
      // Group across versions, while keeping distinct package namespaces apart.
      const key = JSON.stringify([item.purl.split('@', 1)[0], item.advisory])
      const group = groups.get(key)
      if (group) {
        group.push(item)
      } else {
        groups.set(key, [item])
      }
    }
  }
  for (const group of groups.values()) {
    const states = new Set(group.map(instance => instance.state))
    const state = representativeState(states)
    const item = group.find(instance => instance.state === state)!
    const locations = indexLocations(
      group.flatMap(instance => instance.locations),
    )
    const uris = [...locations.keys()].sort()
    findings.push({
      item,
      location: locations.get(uris[0]!)!,
      properties: {
        source: 'socket-facts',
        reachability: item.state,
        reachabilityStates: [...states].sort(),
        versions: [...new Set(group.map(instance => instance.version))].sort(),
        manifestUris: uris,
        purls: [...new Set(group.map(instance => instance.purl))].sort(),
        cveId: item.cveId,
        ghsaId: item.ghsaId,
      },
    })
  }
  return createSarifReport(
    findings.map(({ item, location, properties }) => {
      const { endLine, startLine, uri } = location
      const pkg = item.purl.split('@', 1)[0]
      const ruleId = `${grouping === 'instance' ? item.purl : pkg}:${item.advisory}`
      return {
        ruleId,
        title: `${item.advisory} in ${item.name}`,
        message: `${item.advisory} in ${item.name}: ${properties.reachability}`,
        severity: item.severity,
        packageName: item.name,
        packageType: item.ecosystem,
        packageVersion: grouping === 'instance' ? item.version : undefined,
        location: uri,
        startLine,
        endLine,
        properties,
      }
    }),
  )
}
