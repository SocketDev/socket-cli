import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import path from 'node:path'

import MagicString from 'magic-string'

import constants from '../scripts/constants.js'
import { readPackageJsonSync } from '../scripts/lib/packages.js'
import { spawnSync } from '../scripts/lib/spawn.js'
import { stripAnsi } from '../scripts/lib/strings.js'
import { includedModulesInventoryPlugin } from '../scripts/sea/rolldown-provenance.mjs'
import { getPackageName, normalizeId } from '../scripts/utils/packages.js'

const {
  INLINED_SOCKET_CLI_CYCLONEDX_CDXGEN_VERSION,
  INLINED_SOCKET_CLI_HOMEPAGE,
  INLINED_SOCKET_CLI_LEGACY_BUILD,
  INLINED_SOCKET_CLI_NAME,
  INLINED_SOCKET_CLI_PUBLISHED_BUILD,
  INLINED_SOCKET_CLI_SENTRY_BUILD,
  INLINED_SOCKET_CLI_SYNP_VERSION,
  INLINED_SOCKET_CLI_VERSION,
  INLINED_SOCKET_CLI_VERSION_HASH,
  NODE_MODULES,
  SOCKET_CLI_LEGACY_PACKAGE_NAME,
  SOCKET_CLI_PACKAGE_NAME,
  SOCKET_CLI_SENTRY_PACKAGE_NAME,
  SOCKET_SEA_BUILD,
  UTF8,
  VITEST,
} = constants

export const EXTERNAL_PACKAGES = ['blessed', 'blessed-contrib']

// The previous variant can still be named in package.json while Rolldown runs.
export function getBuildPackageName(buildEnv = constants.ENV) {
  if (buildEnv[INLINED_SOCKET_CLI_LEGACY_BUILD]) {
    return SOCKET_CLI_LEGACY_PACKAGE_NAME
  }
  if (buildEnv[INLINED_SOCKET_CLI_SENTRY_BUILD]) {
    return SOCKET_CLI_SENTRY_PACKAGE_NAME
  }
  return SOCKET_CLI_PACKAGE_NAME
}

let _rootPkgJson
function getRootPkgJsonSync() {
  if (_rootPkgJson === undefined) {
    _rootPkgJson = readPackageJsonSync(constants.rootPath, { normalize: true })
  }
  return _rootPkgJson
}

function getSocketCliVersionHash(buildEnv) {
  const randUuidSegment = randomUUID().split('-')[0]
  const { version } = getRootPkgJsonSync()
  let gitHash = ''
  try {
    gitHash = stripAnsi(
      spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
        encoding: UTF8,
      }).stdout.trim(),
    )
  } catch {}
  // Make each build generate a unique version id, regardless.
  // Mostly for development: confirms the build refreshed. For prod builds
  // the git hash should suffice to identify the build.
  return `${version}:${gitHash}:${randUuidSegment}${
    buildEnv[INLINED_SOCKET_CLI_PUBLISHED_BUILD] ? '' : ':dev'
  }`
}

export const nodeBuild = {
  platform: 'node',
  experimental: { attachDebugInfo: 'none' },
  transform: { target: 'node18' },
  resolve: { conditionNames: ['node'] },
}

export default function baseConfig({
  buildEnv = constants.ENV,
  copiedImports = new Set(),
  plugins = [],
  ...config
} = {}) {
  const pkg = getRootPkgJsonSync()
  const nmPath = path.join(constants.rootPath, NODE_MODULES)
  const values = {
    [INLINED_SOCKET_CLI_CYCLONEDX_CDXGEN_VERSION]:
      pkg.devDependencies['@cyclonedx/cdxgen'],
    [INLINED_SOCKET_CLI_HOMEPAGE]: pkg.homepage,
    [INLINED_SOCKET_CLI_LEGACY_BUILD]:
      !!buildEnv[INLINED_SOCKET_CLI_LEGACY_BUILD],
    [INLINED_SOCKET_CLI_NAME]: getBuildPackageName(buildEnv),
    [INLINED_SOCKET_CLI_PUBLISHED_BUILD]:
      !!buildEnv[INLINED_SOCKET_CLI_PUBLISHED_BUILD],
    [INLINED_SOCKET_CLI_SENTRY_BUILD]:
      !!buildEnv[INLINED_SOCKET_CLI_SENTRY_BUILD],
    [INLINED_SOCKET_CLI_SYNP_VERSION]: pkg.devDependencies['synp'],
    [INLINED_SOCKET_CLI_VERSION]:
      buildEnv[INLINED_SOCKET_CLI_VERSION] || pkg.version,
    [INLINED_SOCKET_CLI_VERSION_HASH]: getSocketCliVersionHash(buildEnv),
    [SOCKET_SEA_BUILD]: buildEnv[SOCKET_SEA_BUILD] ? 'true' : '',
    [VITEST]: !!buildEnv[VITEST],
  }
  return {
    ...nodeBuild,
    ...config,
    transform: {
      ...nodeBuild.transform,
      define: Object.fromEntries(
        Object.entries(values).map(([key, value]) => [
          `process.env.${key}`,
          JSON.stringify(value),
        ]),
      ),
    },
    external(rawId) {
      const id = normalizeId(rawId)
      const pkgName = getPackageName(
        id,
        path.isAbsolute(id) ? nmPath.length + 1 : 0,
      )
      return (
        EXTERNAL_PACKAGES.includes(pkgName) ||
        copiedImports.has(id) ||
        isBuiltin(rawId)
      )
    },
    plugins: [
      ...plugins,
      {
        name: 'socket-node-compat',
        transform: {
          filter: {
            id: /[\\/]node_modules[\\/]meow[\\/]build[\\/]dependencies\.js$/u,
          },
          handler(code, id) {
            const source = new MagicString(code)
            if (/[\\/]meow[\\/]build[\\/]dependencies\.js$/u.test(id)) {
              const setter = 'builder.__proto__ = proto;'
              const urlProtocol =
                /url\.parse\((data\.bugs|oldBugs\.url|data\.homepage)\)\.protocol/gu
              if (
                !code.includes(setter) ||
                ![...code.matchAll(urlProtocol)].length
              ) {
                throw new Error(
                  'Meow compatibility transforms no longer match its bundle.',
                )
              }
              source
                .replaceAll(setter, 'Object.setPrototypeOf(builder, proto);')
                .replace(urlProtocol, '/^[a-z0-9.+-]+:/i.test($1.trim())')
            }
            return { code: source.toString(), map: source.generateMap() }
          },
        },
      },
      ...(buildEnv[SOCKET_SEA_BUILD]
        ? [
            includedModulesInventoryPlugin({
              root: constants.rootPath,
              inventoryFile: 'THIRD-PARTY-NOTICES.json',
              bundleId: 'core-rolldown',
            }),
          ]
        : []),
    ],
  }
}
