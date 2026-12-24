import constants from '../../constants.mts'
import { DiffAction } from './arborist/types.mts'
import { getAlertsMapFromPurls } from '../../utils/alerts-map.mts'
import { debugFn } from '../../utils/debug.mts'
import { toFilterConfig } from '../../utils/filter-config.mts'
import { logger } from '../../utils/logger.mts'
import { getOwn } from '../../utils/objects.mts'
import { idToNpmPurl } from '../../utils/spec.mts'
import { parseUrl } from '../../utils/url.mts'

import type { ArboristInstance, Diff, NodeClass } from './arborist/types.mts'
import type {
  AlertFilter,
  AlertsByPurl,
} from '../../utils/socket-package-alert.mts'
import type { Spinner } from '../../utils/spinner.mts'

// Hosts that serve npm registry tarballs, besides the configured registries.
const KNOWN_REGISTRY_ORIGINS = ['https://registry.yarnpkg.com']

function getRegistryOrigins(arb: ArboristInstance): Set<string> {
  const origins = new Set([
    getUrlOrigin(constants.NPM_REGISTRY_URL),
    ...KNOWN_REGISTRY_ORIGINS,
  ])
  const arbOptions: unknown = getOwn(arb, 'options')
  if (arbOptions && typeof arbOptions === 'object') {
    for (const { 0: key, 1: value } of Object.entries(arbOptions)) {
      if (
        (key === 'registry' || key.endsWith(':registry')) &&
        typeof value === 'string'
      ) {
        const origin = getUrlOrigin(value)
        if (origin) {
          origins.add(origin)
        }
      }
    }
  }
  return origins
}

function getUrlOrigin(input: string): string {
  // TODO: URL.parse is available in Node 22.1.0. We can use it when we drop Node 18.
  // https://nodejs.org/docs/latest-v22.x/api/url.html#urlparseinput-base
  // return URL.parse(input)?.origin ?? ''
  return parseUrl(input)?.origin ?? ''
}

function isFromRegistry(
  node: NodeClass,
  registryOrigins: ReadonlySet<string>,
): boolean {
  // Links point at local folders, such as workspaces, not downloaded code.
  if (node.isLink || !node.resolved) {
    return true
  }
  return registryOrigins.has(getUrlOrigin(node.resolved))
}

export type GetAlertsMapFromArboristOptions = {
  apiProxy?: string | undefined
  apiToken?: string | undefined
  consolidate?: boolean | undefined
  filter?: AlertFilter | undefined
  nothrow?: boolean | undefined
  spinner?: Spinner | undefined
}

export async function getAlertsMapFromArborist(
  arb: ArboristInstance,
  needInfoOn: PackageDetail[],
  options?: GetAlertsMapFromArboristOptions | undefined,
): Promise<{ alertsMap: AlertsByPurl; checked: number; skipped: number }> {
  const opts = {
    __proto__: null,
    consolidate: false,
    nothrow: false,
    ...options,
    filter: toFilterConfig(getOwn(options, 'filter')),
  } as GetAlertsMapFromArboristOptions & { filter: AlertFilter }

  // A tarball, git, or other non-registry package can claim any name and
  // version, so looking up that name would vouch for code Socket never saw.
  const registryOrigins = getRegistryOrigins(arb)
  const purls: string[] = []
  const unverified: string[] = []
  for (const { node } of needInfoOn) {
    if (isFromRegistry(node, registryOrigins)) {
      purls.push(idToNpmPurl(node.pkgid))
    } else {
      // Resolution URLs can contain credentials. Show only the package ID.
      unverified.push(node.pkgid)
    }
  }
  if (unverified.length) {
    opts.spinner?.stop()
    logger.warn(
      `Socket cannot check packages installed from outside the npm registry. Review them before you trust this install:\n${unverified
        .map(d => `- ${d}`)
        .join('\n')}`,
    )
  }

  let overrides: { [key: string]: string } | undefined
  const overridesMap = (
    arb.actualTree ??
    arb.idealTree ??
    (await arb.loadActual())
  )?.overrides?.children
  if (overridesMap) {
    overrides = Object.fromEntries(
      Array.from(overridesMap.entries()).map(([key, overrideSet]) => {
        return [key, overrideSet.value!]
      }),
    )
  }

  const alertsMap = await getAlertsMapFromPurls(purls, {
    allowPublic: true,
    overrides,
    ...opts,
  })
  return { alertsMap, checked: purls.length, skipped: unverified.length }
}

export type DiffQueryFilter = {
  existing?: boolean | undefined
  unknownOrigin?: boolean | undefined
}

export type DiffQueryOptions = {
  filter?: DiffQueryFilter | undefined
}

export type PackageDetail = {
  node: NodeClass
  existing?: NodeClass | undefined
}

export function getDetailsFromDiff(
  diff: Diff | null,
  options?: DiffQueryOptions | undefined,
): PackageDetail[] {
  const details: PackageDetail[] = []
  // `diff` is `null` when `npm install --package-lock-only` is passed.
  if (!diff) {
    debugFn('notice', `miss: diff is ${diff}`)
    return details
  }

  const { NPM_REGISTRY_URL } = constants

  const filterConfig = toFilterConfig({
    existing: false,
    unknownOrigin: true,
    ...getOwn(options, 'filter'),
  }) as DiffQueryFilter

  const queue: Diff[] = [...diff.children]
  let pos = 0
  let { length: queueLength } = queue
  while (pos < queueLength) {
    if (pos === constants.LOOP_SENTINEL) {
      throw new Error('Detected infinite loop while walking Arborist diff.')
    }
    const currDiff = queue[pos++]!
    const { action } = currDiff
    if (action) {
      // The `pkgNode`, i.e. the `ideal` node, will be `undefined` if the diff
      // action is 'REMOVE'
      // The `oldNode`, i.e. the `actual` node, will be `undefined` if the diff
      // action is 'ADD'.
      const { actual: oldNode, ideal: pkgNode } = currDiff
      let existing: NodeClass | undefined
      let keep = false
      if (action === DiffAction.change) {
        if (pkgNode?.package.version !== oldNode?.package.version) {
          keep = true
          if (
            oldNode?.package.name &&
            oldNode.package.name === pkgNode?.package.name
          ) {
            existing = oldNode
          }
        }
      } else {
        keep = action !== DiffAction.remove
      }
      if (keep && pkgNode?.resolved && (!oldNode || oldNode.resolved)) {
        if (
          filterConfig.unknownOrigin ||
          getUrlOrigin(pkgNode.resolved) === NPM_REGISTRY_URL
        ) {
          details.push({
            node: pkgNode,
            existing,
          })
        }
      }
    }
    for (const child of currDiff.children) {
      queue[queueLength++] = child
    }
  }
  if (filterConfig.existing) {
    const { unchanged } = diff
    for (let i = 0, { length } = unchanged; i < length; i += 1) {
      const pkgNode = unchanged[i]!
      if (
        filterConfig.unknownOrigin ||
        getUrlOrigin(pkgNode.resolved!) === NPM_REGISTRY_URL
      ) {
        details.push({
          node: pkgNode,
          existing: pkgNode,
        })
      }
    }
  }
  return details
}
