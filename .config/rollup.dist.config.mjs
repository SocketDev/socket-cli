import assert from 'node:assert'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs, lstatSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'

import { babel as babelPlugin } from '@rollup/plugin-babel'
import commonjsPlugin from '@rollup/plugin-commonjs'
import jsonPlugin from '@rollup/plugin-json'
import { nodeResolve } from '@rollup/plugin-node-resolve'
import fastGlob from 'fast-glob'
import trash from 'trash'

import baseConfig, {
  EXTERNAL_PACKAGES,
  getBuildPackageName,
} from './rollup.base.config.mjs'
import constants from '../scripts/constants.js'
import { isDirEmptySync } from '../scripts/lib/fs.js'
import { hasKeys } from '../scripts/lib/objects.js'
import { readPackageJson } from '../scripts/lib/packages.js'
import { normalizePath } from '../scripts/lib/path.js'
import { escapeRegExp } from '../scripts/lib/regexps.js'
import { naturalCompare } from '../scripts/lib/sorts.js'
import { spawnAsync } from '../scripts/lib/spawn.js'
import { generateBashCompletion } from '../scripts/refresh/completion.mts'
import socketModifyPlugin from '../scripts/rollup/socket-modify-plugin.js'
import {
  getPackageName,
  isBuiltin,
  normalizeId,
} from '../scripts/utils/packages.js'
import {
  detectLinuxLibc,
  seaNativeToolPaths,
} from '../src/sea/paths/native-tools.mts'
import {
  includedModulesInventoryPlugin,
  writeCopiedPackageInventory,
} from '../src/sea/rollup-provenance.mjs'
import { seaWorkerTypeScript } from '../src/sea/rollup-workers.mts'
import { validateNativeBinary } from '../src/sea/stage/native-binary.mts'
import { selectOpenTuiLibrary } from '../src/sea/stage/opentui.mts'
import {
  highlightsFilename,
  highlightsUrl,
  sheetFilename,
  sheetUrl,
} from '../src/utils/terminal/header/sheet.mts'

const {
  CONSTANTS,
  INLINED_SOCKET_CLI_LEGACY_BUILD,
  INLINED_SOCKET_CLI_PUBLISHED_BUILD,
  INLINED_SOCKET_CLI_SENTRY_BUILD,
  INSTRUMENT_WITH_SENTRY,
  NODE_MODULES,
  NODE_MODULES_GLOB_RECURSIVE,
  ROLLUP_EXTERNAL_SUFFIX,
  SHADOW_NPM_BIN,
  SHADOW_NPM_INJECT,
  SHADOW_NPX_BIN,
  SHADOW_PNPM_BIN,
  SHADOW_YARN_BIN,
  SLASH_NODE_MODULES_SLASH,
  SOCKET_CLI_BIN_NAME,
  SOCKET_CLI_BIN_NAME_ALIAS,
  SOCKET_CLI_NPM_BIN_NAME,
  SOCKET_CLI_NPX_BIN_NAME,
  SOCKET_CLI_PNPM_BIN_NAME,
  SOCKET_CLI_SENTRY_BIN_NAME,
  SOCKET_CLI_SENTRY_BIN_NAME_ALIAS,
  SOCKET_CLI_SENTRY_NPM_BIN_NAME,
  SOCKET_CLI_SENTRY_NPX_BIN_NAME,
  SOCKET_CLI_SENTRY_PNPM_BIN_NAME,
  SOCKET_CLI_SENTRY_YARN_BIN_NAME,
  SOCKET_CLI_YARN_BIN_NAME,
  SOCKET_SEA_BUILD,
} = constants

const BLESSED = 'blessed'
const BLESSED_CONTRIB = 'blessed-contrib'
const FLAGS = 'flags'
const LICENSE_MD = `LICENSE.md`
const PACKAGE_URL = '@socketregistry/packageurl-js'
const SENTRY_NODE = '@sentry/node'
const SOCKET_DESCRIPTION = 'CLI for Socket.dev'
const SOCKET_DESCRIPTION_WITH_SENTRY = `${SOCKET_DESCRIPTION}, includes Sentry error handling, otherwise identical to the regular \`${SOCKET_CLI_BIN_NAME}\` package`
const UTILS = 'utils'
const VENDOR = 'vendor'

// A fresh regexp per call: socketModifyPlugin advances lastIndex, so a shared
// instance would make chunks skip each other's matches.
function newBareBlessedRequireRegExp() {
  return /(?<=require[$\w]*(?:\.resolve)?\(["'])blessed(?=(?:\/[^"']+)?["']\))/g
}

// '.' rather than '' keeps a require from a file sitting in blessed's own root
// from becoming an absolute-looking specifier.
function relativeBlessedPath(filepath) {
  return (
    normalizePath(
      path.relative(path.dirname(filepath), constants.blessedPath),
    ) || '.'
  )
}

async function copyInitGradle() {
  const filepath = path.join(constants.srcPath, 'commands/manifest/init.gradle')
  const destPath = path.join(constants.distPath, 'init.gradle')
  await fs.copyFile(filepath, destPath)
}

export async function copyPackageUrl(root, source, destination, noticesRoot) {
  const parent = path.dirname(destination)
  if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Cannot copy PackageURL through a linked folder: ${parent}`)
  }
  await fs.rm(destination, { recursive: true, force: true })
  await fs.cp(source, destination, { recursive: true })
  if (noticesRoot) {
    await writeCopiedPackageInventory({
      root,
      packageRoot: source,
      outputPackageRoot: destination,
      outputRoot: noticesRoot,
      bundleId: 'packageurl',
      inventoryFile: 'THIRD-PARTY-NOTICES-packageurl.json',
    })
  }
}

async function copyExternalPackages() {
  const { blessedContribPath, blessedPath } = constants
  const nmPath = path.join(constants.rootPath, NODE_MODULES)
  const blessedContribNmPath = path.join(nmPath, BLESSED_CONTRIB)

  // Copy package folders.
  await Promise.all([
    ...EXTERNAL_PACKAGES
      // Skip copying 'blessed-contrib' over because we already
      // have it bundled as ./external/blessed-contrib.
      .filter(n => n !== BLESSED_CONTRIB)
      // Copy the other packages over to ./external/.
      .map(n => copyPackage(n)),
    // Copy 'blessed-contrib' license over to
    // ./external/blessed-contrib/LICENSE.md.
    fs.cp(
      `${blessedContribNmPath}/${LICENSE_MD}`,
      `${blessedContribPath}/${LICENSE_MD}`,
      { dereference: true },
    ),
  ])

  // npm and pnpm include package.json and root README, COPYING, LICENSE, and
  // LICENCE files by default. Here we preserve vendored licenses during cleanup.
  // https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js#L311-L319
  // https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk.rs#L482-L492
  const alwaysIgnoredPatterns = ['LICENSE*']

  // Cleanup package files.
  await Promise.all(
    [
      // Keep blessed's terminfo (the flat files in usr/, e.g. usr/xterm) but
      // NOT usr/fonts/** — the OFL-1.1 Terminus bitmap font is only used by the
      // unused BigText widget, and shipping it forces an OFL-1.1 license. The
      // 'usr/*' glob matches one level deep, so usr/fonts/<file> is dropped.
      // Re-verify usr/ contents on a blessed upgrade (a nested terminfo dir
      // would be dropped too).
      [blessedPath, ['lib/**/*.js', 'usr/*', 'vendor/**/*.js']],
      [blessedContribPath, ['lib/**/*.js', 'index.js']],
    ].map(async ({ 0: thePath, 1: ignorePatterns }) => {
      await removeFiles(thePath, {
        exclude: [...alwaysIgnoredPatterns, ...ignorePatterns],
      })
      await removeEmptyDirs(thePath)
    }),
  )
  // Rewire 'blessed' inside 'blessed-contrib', and inside blessed's own vendor
  // files, which reach for it by bare name too.
  await Promise.all(
    [blessedPath, blessedContribPath].map(async cwd => {
      const filepaths = await fastGlob.glob(['**/*.js'], {
        absolute: true,
        cwd,
        ignore: [NODE_MODULES_GLOB_RECURSIVE],
      })
      await Promise.all(
        filepaths.map(async p => {
          const relPath = relativeBlessedPath(p)
          const content = await fs.readFile(p, 'utf8')
          const modded = content.replace(
            newBareBlessedRequireRegExp(),
            () => relPath,
          )
          await fs.writeFile(p, modded, 'utf8')
        }),
      )
    }),
  )
}

async function copyPackage(pkgName) {
  const nmPath = path.join(constants.rootPath, NODE_MODULES)
  const pkgDestPath = path.join(constants.externalPath, pkgName)
  const pkgNmPath = path.join(nmPath, pkgName)
  // Copy entire package folder over to dist with dereference to follow symlinks.
  await fs.cp(pkgNmPath, pkgDestPath, { recursive: true, dereference: true })
  // Add 'use strict' directive to js files.
  const jsFiles = await fastGlob.glob(['**/*.js'], {
    absolute: true,
    cwd: pkgDestPath,
    ignore: [NODE_MODULES_GLOB_RECURSIVE],
  })
  await Promise.all(
    jsFiles.map(async p => {
      const content = await fs.readFile(p, 'utf8')
      // Start by trimming the hashbang.
      const hashbang = /^#!.*(?:\r?\n)*/.exec(content)?.[0] ?? ''
      let trimmed = content.slice(hashbang.length).trimStart()
      // Then, trim "use strict" directive.
      const useStrict =
        /^(['"])use strict\1;?(?:\r?\n)*/.exec(trimmed)?.[0] ?? ''
      trimmed = trimmed.slice(useStrict.length).trimStart()
      // Add back hashbang and add "use strict" directive.
      const modded = `${hashbang.trim()}${hashbang ? os.EOL : ''}${useStrict.trim() || "'use strict'"}${os.EOL}${os.EOL}${trimmed}`
      await fs.writeFile(p, modded, 'utf8')
    }),
  )
}

async function updatePackageJson(buildEnv) {
  const editablePkgJson = await readPackageJson(constants.rootPath, {
    editable: true,
    normalize: true,
  })
  const bin = resetBin(editablePkgJson.content.bin)
  const dependencies = resetDependencies(editablePkgJson.content.dependencies)
  editablePkgJson.update({
    name: getBuildPackageName(buildEnv),
    description: SOCKET_DESCRIPTION,
    bin,
    dependencies: hasKeys(dependencies) ? dependencies : undefined,
  })
  if (buildEnv[INLINED_SOCKET_CLI_LEGACY_BUILD]) {
    editablePkgJson.update({
      bin: {
        [SOCKET_CLI_BIN_NAME_ALIAS]: bin[SOCKET_CLI_BIN_NAME],
        ...bin,
      },
    })
  } else if (buildEnv[INLINED_SOCKET_CLI_SENTRY_BUILD]) {
    const sentry = await readPackageJson(
      path.join(constants.rootPath, NODE_MODULES, SENTRY_NODE),
    )
    editablePkgJson.update({
      description: SOCKET_DESCRIPTION_WITH_SENTRY,
      bin: {
        [SOCKET_CLI_SENTRY_BIN_NAME_ALIAS]: bin[SOCKET_CLI_BIN_NAME],
        [SOCKET_CLI_SENTRY_BIN_NAME]: bin[SOCKET_CLI_BIN_NAME],
        [SOCKET_CLI_SENTRY_NPM_BIN_NAME]: bin[SOCKET_CLI_NPM_BIN_NAME],
        [SOCKET_CLI_SENTRY_NPX_BIN_NAME]: bin[SOCKET_CLI_NPX_BIN_NAME],
        [SOCKET_CLI_SENTRY_PNPM_BIN_NAME]: bin[SOCKET_CLI_PNPM_BIN_NAME],
        [SOCKET_CLI_SENTRY_YARN_BIN_NAME]: bin[SOCKET_CLI_YARN_BIN_NAME],
      },
      dependencies: {
        ...dependencies,
        [SENTRY_NODE]: sentry.version,
      },
    })
  }
  await editablePkgJson.save()
}

async function updatePackageLockFile() {
  const { rootPackageLockPath } = constants
  if (!existsSync(rootPackageLockPath)) {
    return
  }
  await spawnAsync(
    'pnpm',
    [
      'install',
      '--frozen-lockfile=false',
      '--config.confirmModulesPurge=false',
    ],
    {
      cwd: constants.rootPath,
      stdio: 'inherit',
    },
  )
}

async function removeEmptyDirs(thePath) {
  await trash(
    (
      await fastGlob.glob(['**/'], {
        ignore: [NODE_MODULES_GLOB_RECURSIVE],
        absolute: true,
        cwd: thePath,
        onlyDirectories: true,
      })
    )
      // Sort directory paths longest to shortest.
      .sort((a, b) => b.length - a.length)
      .filter(isDirEmptySync),
  )
}

async function removeFiles(thePath, options) {
  const { exclude } = { __proto__: null, ...options }
  const ignore = Array.isArray(exclude) ? exclude : exclude ? [exclude] : []
  return await trash(
    await fastGlob.glob(['**/*'], {
      absolute: true,
      onlyFiles: true,
      cwd: thePath,
      dot: true,
      ignore,
    }),
  )
}

function resetBin(bin) {
  const tmpBin = {
    [SOCKET_CLI_BIN_NAME]:
      bin?.[SOCKET_CLI_BIN_NAME] ?? bin?.[SOCKET_CLI_SENTRY_BIN_NAME],
    [SOCKET_CLI_NPM_BIN_NAME]:
      bin?.[SOCKET_CLI_NPM_BIN_NAME] ?? bin?.[SOCKET_CLI_SENTRY_NPM_BIN_NAME],
    [SOCKET_CLI_NPX_BIN_NAME]:
      bin?.[SOCKET_CLI_NPX_BIN_NAME] ?? bin?.[SOCKET_CLI_SENTRY_NPX_BIN_NAME],
    [SOCKET_CLI_PNPM_BIN_NAME]:
      bin?.[SOCKET_CLI_PNPM_BIN_NAME] ?? bin?.[SOCKET_CLI_SENTRY_PNPM_BIN_NAME],
    [SOCKET_CLI_YARN_BIN_NAME]:
      bin?.[SOCKET_CLI_YARN_BIN_NAME] ?? bin?.[SOCKET_CLI_SENTRY_YARN_BIN_NAME],
  }
  const newBin = {
    ...(tmpBin[SOCKET_CLI_BIN_NAME]
      ? { [SOCKET_CLI_BIN_NAME]: tmpBin.socket }
      : {}),
    ...(tmpBin[SOCKET_CLI_NPM_BIN_NAME]
      ? { [SOCKET_CLI_NPM_BIN_NAME]: tmpBin[SOCKET_CLI_NPM_BIN_NAME] }
      : {}),
    ...(tmpBin[SOCKET_CLI_NPX_BIN_NAME]
      ? { [SOCKET_CLI_NPX_BIN_NAME]: tmpBin[SOCKET_CLI_NPX_BIN_NAME] }
      : {}),
    ...(tmpBin[SOCKET_CLI_PNPM_BIN_NAME]
      ? { [SOCKET_CLI_PNPM_BIN_NAME]: tmpBin[SOCKET_CLI_PNPM_BIN_NAME] }
      : {}),
    ...(tmpBin[SOCKET_CLI_YARN_BIN_NAME]
      ? { [SOCKET_CLI_YARN_BIN_NAME]: tmpBin[SOCKET_CLI_YARN_BIN_NAME] }
      : {}),
  }
  assert(
    util.isDeepStrictEqual(Object.keys(newBin).sort(naturalCompare), [
      SOCKET_CLI_BIN_NAME,
      SOCKET_CLI_NPM_BIN_NAME,
      SOCKET_CLI_NPX_BIN_NAME,
      SOCKET_CLI_PNPM_BIN_NAME,
      SOCKET_CLI_YARN_BIN_NAME,
    ]),
    "Update the rollup Legacy and Sentry build's .bin to match the default build.",
  )
  return newBin
}

function resetDependencies(deps) {
  const { [SENTRY_NODE]: _ignored, ...newDeps } = { ...deps }
  return newDeps
}

function seaOpenTuiConfig(root, dist, source) {
  const outputRoot = path.join(dist, 'opentui')
  return {
    input: path.join(source, 'sea/opentui.mts'),
    output: {
      dir: outputRoot,
      entryFileNames: 'prompt.mjs',
      inlineDynamicImports: true,
      format: 'es',
    },
    external: isBuiltin,
    plugins: [
      nodeResolve({
        exportConditions: ['node', 'browser'],
        preferBuiltins: true,
      }),
      jsonPlugin(),
      commonjsPlugin(),
      seaWorkerTypeScript(),
      includedModulesInventoryPlugin({
        root,
        bundleId: 'opentui',
        inventoryFile: 'THIRD-PARTY-NOTICES-opentui.json',
      }),
      {
        name: 'socket-sea-opentui-library',
        async writeBundle() {
          const { getNodeAssets } = await import('@opentui/core/node-assets')
          const { binary, digest } = seaNativeToolPaths(
            'opentui',
            process.platform,
          )
          const filename = path.basename(binary)
          const target = { platform: process.platform, arch: process.arch }
          if (target.platform === 'linux' && detectLinuxLibc() !== 'glibc') {
            throw new Error('Linux SEA releases require a glibc build host')
          }
          const asset = selectOpenTuiLibrary(
            getNodeAssets(target),
            target,
            filename,
          )
          const bytes = await fs.readFile(asset.source)
          validateNativeBinary(bytes, target.platform, target.arch, 'OpenTUI')
          await fs.writeFile(path.join(outputRoot, filename), bytes)
          await fs.writeFile(
            path.join(outputRoot, path.basename(digest)),
            `${createHash('sha256').update(bytes).digest('hex')}\n`,
          )
          const packageRoot = path.dirname(asset.source)
          await writeCopiedPackageInventory({
            root,
            outputRoot,
            packageRoot,
            outputPackageRoot: outputRoot,
            bundleId: 'opentui-platform',
            inventoryFile: 'THIRD-PARTY-NOTICES-opentui-platform.json',
          })
        },
      },
    ],
  }
}

export default async () => {
  const { ENV: buildEnv, configPath, distPath, rootPath, srcPath } = constants
  // npm packaging and native SEA builds both set the published-build flag.
  // Keep source maps for debugging ordinary dist builds.
  const sourcemap = !buildEnv[INLINED_SOCKET_CLI_PUBLISHED_BUILD]
  const seaBuild = buildEnv[SOCKET_SEA_BUILD]
  const nmPath = normalizePath(path.join(rootPath, NODE_MODULES))
  const packageUrlSource = await fs.realpath(path.join(nmPath, PACKAGE_URL))
  const packageUrlDestination = path.join(distPath, 'packageurl-js')
  const packageUrlEntry = createRequire(import.meta.url).resolve(PACKAGE_URL)
  const packageUrlPath = `./packageurl-js/${normalizePath(
    path.relative(packageUrlSource, packageUrlEntry),
  )}`
  // The unscoped name resolves to the same package through the pnpm override.
  const copiedImports = new Set([PACKAGE_URL, 'packageurl-js'])
  const constantsSrcPath = normalizePath(path.join(srcPath, 'constants.mts'))
  const externalSrcPath = normalizePath(path.join(srcPath, 'external'))
  const blessedContribSrcPath = normalizePath(
    path.join(externalSrcPath, BLESSED_CONTRIB),
  )
  const flagsSrcPath = normalizePath(path.join(srcPath, 'flags.mts'))
  const shadowNpmBinSrcPath = normalizePath(
    path.join(srcPath, 'shadow/npm/bin.mts'),
  )
  const shadowNpmInjectSrcPath = normalizePath(
    path.join(srcPath, 'shadow/npm/inject.mts'),
  )
  const shadowNpxBinSrcPath = normalizePath(
    path.join(srcPath, 'shadow/npx/bin.mts'),
  )
  const shadowPnpmBinSrcPath = normalizePath(
    path.join(srcPath, 'shadow/pnpm/bin.mts'),
  )
  const shadowYarnBinSrcPath = normalizePath(
    path.join(srcPath, 'shadow/yarn/bin.mts'),
  )
  const utilsSrcPath = normalizePath(path.join(srcPath, UTILS))

  return [
    ...(seaBuild ? [seaOpenTuiConfig(rootPath, distPath, srcPath)] : []),
    // Bundle <root>/src/ entry point files and output to <root>/dist/.
    baseConfig({
      buildEnv,
      copiedImports,
      input: {
        cli: `${srcPath}/cli.mts`,
        [CONSTANTS]: `${srcPath}/constants.mts`,
        ...(seaBuild
          ? {}
          : {
              'npm-cli': `${srcPath}/npm-cli.mts`,
              'npx-cli': `${srcPath}/npx-cli.mts`,
              'pnpm-cli': `${srcPath}/pnpm-cli.mts`,
              'yarn-cli': `${srcPath}/yarn-cli.mts`,
              [SHADOW_NPM_BIN]: `${srcPath}/shadow/npm/bin.mts`,
              [SHADOW_NPM_INJECT]: `${srcPath}/shadow/npm/inject.mts`,
              [SHADOW_NPX_BIN]: `${srcPath}/shadow/npx/bin.mts`,
              [SHADOW_PNPM_BIN]: `${srcPath}/shadow/pnpm/bin.mts`,
              [SHADOW_YARN_BIN]: `${srcPath}/shadow/yarn/bin.mts`,
            }),
        ...(buildEnv[INLINED_SOCKET_CLI_SENTRY_BUILD]
          ? {
              [INSTRUMENT_WITH_SENTRY]: `${srcPath}/${INSTRUMENT_WITH_SENTRY}.mts`,
            }
          : {}),
      },
      output: [
        {
          dir: path.relative(rootPath, distPath),
          chunkFileNames: '[name].js',
          entryFileNames: '[name].js',
          exports: 'auto',
          externalLiveBindings: false,
          format: 'cjs',
          paths(id) {
            return copiedImports.has(id) ? packageUrlPath : id
          },
          manualChunks(id_) {
            const id = normalizeId(id_)
            switch (id) {
              case constantsSrcPath:
                return CONSTANTS
              case normalizePath(path.join(srcPath, 'constants/runtime.mts')):
                return 'runtime-constants'
              case normalizePath(path.join(utilsSrcPath, 'env.mts')):
                return 'env-helpers'
              case normalizePath(path.join(utilsSrcPath, 'spawn-sync.mts')):
                return 'spawn-sync'
              case normalizePath(path.join(utilsSrcPath, 'spinner.mts')):
                return 'spinner'
              case flagsSrcPath:
                return FLAGS
              case shadowNpmBinSrcPath:
                return SHADOW_NPM_BIN
              case shadowNpmInjectSrcPath:
                return SHADOW_NPM_INJECT
              case shadowNpxBinSrcPath:
                return SHADOW_NPX_BIN
              case shadowPnpmBinSrcPath:
                return SHADOW_PNPM_BIN
              case shadowYarnBinSrcPath:
                return SHADOW_YARN_BIN
              default:
                if (id.startsWith(`${utilsSrcPath}/`)) {
                  return UTILS
                }
                if (/\/(?:svgo|@resvg\/resvg-wasm|upng-js|pako)\//u.test(id)) {
                  return 'image-codecs'
                }
                if (id.includes(SLASH_NODE_MODULES_SLASH)) {
                  return VENDOR
                }
                return null
            }
          },
          sourcemap,
          sourcemapDebugIds: sourcemap,
        },
      ],
      plugins: [
        // Replace require() and require.resolve() calls like
        // require('blessed/lib/widgets/screen') with
        // require('../external/blessed/lib/widgets/screen')
        ...(seaBuild ? [] : EXTERNAL_PACKAGES).map(n =>
          socketModifyPlugin({
            find: new RegExp(
              `(?<=require[$\\w]*(?:\\.resolve)?\\(["'])${escapeRegExp(n)}(?=(?:\\/[^"']+)?["']\\))`,
              'g',
            ),
            replace: id => `../external/${id}`,
          }),
        ),
        // Replace require.resolve('node-gyp/bin/node-gyp.js') with
        // require('./constants.js').npmNmNodeGypPath.
        socketModifyPlugin({
          find: /require[$\w]*\.resolve\(["']node-gyp\/bin\/node-gyp.js["']\)/g,
          replace: "require('./constants.js').npmNmNodeGypPath",
        }),
        // Replace resolve(__dirname, '../lib/node-gyp-bin') with
        // require('./constants.js').npmNmNodeGypPath.
        socketModifyPlugin({
          find: /resolve\(__dirname,\s*["']\.\.\/lib\/node-gyp-bin["']\)/g,
          replace: "require('./constants.js').npmNmNodeGypPath",
        }),
        {
          async writeBundle() {
            await Promise.all([
              copyInitGradle(),
              copyPackageUrl(
                rootPath,
                packageUrlSource,
                packageUrlDestination,
                seaBuild ? distPath : undefined,
              ),
              fs.copyFile(
                new URL(import.meta.resolve('@resvg/resvg-wasm/index_bg.wasm')),
                path.join(distPath, 'resvg.generated.wasm'),
              ),
              fs.copyFile(sheetUrl, path.join(distPath, sheetFilename)),
              fs.copyFile(
                highlightsUrl,
                path.join(distPath, highlightsFilename),
              ),
              generateBashCompletion(seaBuild).then(script =>
                fs.writeFile(
                  path.join(distPath, 'socket-completion.bash'),
                  script,
                ),
              ),
              ...(seaBuild ? [] : [updatePackageJson(buildEnv)]),
              // Remove dist/vendor.js.map file.
              trash([path.join(distPath, `${VENDOR}.js.map`)]),
            ])
            if (!seaBuild) {
              // Copy external packages after the other writes, then refresh the lockfile.
              await copyExternalPackages()
              await updatePackageLockFile()
            }
          },
        },
      ],
    }),
    // Bundle <root>/src/external/blessed-contrib/ files and output to
    // <root>/external/blessed-contrib/.
    ...(seaBuild
      ? []
      : await fastGlob.glob(['**/*.mjs'], {
          absolute: true,
          cwd: blessedContribSrcPath,
        })
    ).map(filepath => {
      const relPath = `${path.relative(srcPath, filepath).slice(0, -4 /*.mjs*/)}.js`
      const relParts = relPath.split(path.sep)
      if (relParts[0] !== 'external') {
        throw new Error(
          `Unexpected Blessed source path outside src/external: ${filepath}`,
        )
      }
      const outputFile = path.join(constants.externalPath, ...relParts.slice(1))
      return {
        input: filepath,
        output: [
          {
            file: outputFile,
            exports: 'auto',
            externalLiveBindings: false,
            format: 'cjs',
            inlineDynamicImports: true,
            sourcemap: false,
          },
        ],
        external(rawId) {
          const id = normalizeId(rawId)
          const pkgName = getPackageName(
            id,
            path.isAbsolute(id) ? nmPath.length + 1 : 0,
          )
          return (
            pkgName === BLESSED ||
            rawId.endsWith(ROLLUP_EXTERNAL_SUFFIX) ||
            isBuiltin(rawId)
          )
        },
        plugins: [
          // Runs after copyExternalPackages() and overwrites what it rewired.
          socketModifyPlugin({
            find: newBareBlessedRequireRegExp(),
            replace: () => relativeBlessedPath(outputFile),
          }),
          nodeResolve({
            exportConditions: ['node'],
            extensions: ['.mjs', '.js', '.json'],
            preferBuiltins: true,
          }),
          jsonPlugin(),
          commonjsPlugin({
            defaultIsModuleExports: true,
            extensions: ['.cjs', '.js'],
            ignoreDynamicRequires: true,
            ignoreGlobal: true,
            ignoreTryCatch: true,
            strictRequires: true,
          }),
          babelPlugin({
            babelHelpers: 'runtime',
            babelrc: false,
            configFile: path.join(configPath, 'babel.config.js'),
            extensions: ['.js', '.cjs', '.mjs'],
          }),
        ],
      }
    }),
  ]
}
