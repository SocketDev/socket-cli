import { createHash } from 'node:crypto'

import { errorMessage } from './errors.mts'
import { cacheFetch, getOctokit } from './github.mts'
import { getPurlObject } from './purl.mts'

import type { CResult } from '../types.mts'

const PURL_TO_GITHUB_ECOSYSTEM_MAPPING = {
  __proto__: null,
  // GitHub Advisory Database supported ecosystems
  cargo: 'rust',
  composer: 'composer',
  gem: 'rubygems',
  go: 'go',
  golang: 'go',
  maven: 'maven',
  npm: 'npm',
  nuget: 'nuget',
  pypi: 'pip',
  swift: 'swift',
} as unknown as Record<string, string>

/**
 * Converts PURL to GHSA IDs using GitHub API.
 */
export async function convertPurlToGhsas(
  purl: string,
): Promise<CResult<string[]>> {
  try {
    const purlObj = getPurlObject(purl, { throws: false })
    if (!purlObj) {
      return {
        ok: false,
        message: `Invalid PURL format: ${purl}`,
      }
    }

    const { name, namespace, type: ecosystem, version } = purlObj

    // Map PURL ecosystem to GitHub ecosystem.
    const githubEcosystem = PURL_TO_GITHUB_ECOSYSTEM_MAPPING[ecosystem]
    if (!githubEcosystem) {
      return {
        ok: false,
        message: `Unsupported PURL ecosystem: ${ecosystem}`,
      }
    }

    const packageName = namespace
      ? `${namespace}${ecosystem === 'maven' ? ':' : '/'}${name}`
      : name
    const affects = version ? `${packageName}@${version}` : packageName
    const key = createHash('sha256')
      .update(JSON.stringify([githubEcosystem, affects]))
      .digest('hex')
    const octokit = getOctokit()
    const advisories = await cacheFetch(`purl-to-ghsa-v2-${key}`, () =>
      octokit.paginate(octokit.rest.securityAdvisories.listGlobalAdvisories, {
        ecosystem: githubEcosystem as any,
        affects,
        per_page: 100,
      }),
    )

    return {
      ok: true,
      data: [...new Set(advisories.map(advisory => advisory.ghsa_id))],
    }
  } catch (e) {
    return {
      ok: false,
      message: `Failed to convert PURL to GHSA: ${errorMessage(e)}`,
    }
  }
}
