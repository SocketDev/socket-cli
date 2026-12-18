/**
 * @file Helper for NPM package testing. Loads override modules directly from
 *   src/commands/optimize/packages/npm/ without installing.
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { inspect, isDeepStrictEqual } from 'node:util'

const packageDirectory = 'src/commands/optimize/packages/npm'
export const NPM_PACKAGES_PATH = path.resolve(
  import.meta.dirname,
  '../..',
  packageDirectory,
)
export const requireOverride = createRequire(
  path.join(NPM_PACKAGES_PATH, 'package.json'),
)

interface SetupNpmPackageTestResult {
  eco: string
  pkgPath: string
  // Intentionally `any` — callers invoke the loaded module in every conceivable
  // way (function call, property access, destructure). Narrowing would force
  // casts at ~300 test sites for no safety win.
  module: any
  skip: boolean
  sockRegPkgName: string
}

export interface SetupNpmPackageTestOptions {
  // Explicit Socket-registry package name. By default the name is derived from
  // the test filename (`<pkg>.test.mts`), which only works when a package's
  // whole suite lives in one file. When a suite is split across sibling files
  // (e.g. `safer-buffer.test.mts` + `safer-buffer-alloc.test.mts`), pass the
  // real package name here so every split file binds to the same override
  // instead of resolving a non-existent `<pkg>-<group>` and silently skipping.
  package?: string | undefined
}

// Directory require() ignores exports. Use the declared entry so the suite
// exercises the same default Node entry as a package consumer.
function resolveOverrideEntry(pkgPath: string): string {
  let pkgJson: { exports?: unknown | undefined } | undefined
  try {
    pkgJson = require(path.join(pkgPath, 'package.json'))
  } catch {
    return pkgPath
  }
  const target = resolveExportsTarget(pkgJson?.exports)
  return target ? path.join(pkgPath, target) : pkgPath
}

function resolveExportsTarget(exportsField: unknown): string | undefined {
  if (typeof exportsField === 'string') {
    return exportsField
  }
  if (!exportsField || typeof exportsField !== 'object') {
    return undefined
  }
  const entries = exportsField as Record<string, unknown>
  // Subpath exports keep the main entry under '.'; a conditional-only exports
  // object IS the conditions map.
  return resolveExportCondition('.' in entries ? entries['.'] : entries)
}

// Conditions a CommonJS `require` activates, in Node's precedence. Keys
// outside this set (import, browser, deno, worker, types, …) are skipped so
// the test loads the same entry a `require('<pkg>')` consumer would, not the
// ESM or browser build. Picking the first key blindly resolves an `import`
// branch to an `.mjs` that `require` then mis-loads.
const REQUIRE_CONDITIONS = new Set([
  'default',
  'node',
  'node-addons',
  'require',
])

function resolveExportCondition(node: unknown): string | undefined {
  if (typeof node === 'string') {
    return node
  }
  if (!node || typeof node !== 'object') {
    return undefined
  }
  const conditions = node as Record<string, unknown>
  // Walk conditions in declared order (first match wins, like Node), following
  // only those a CJS require activates.
  const keys = Object.keys(conditions)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    if (!REQUIRE_CONDITIONS.has(key)) {
      continue
    }
    const resolved = resolveExportCondition(conditions[key])
    if (resolved !== undefined) {
      return resolved
    }
  }
  return undefined
}

// Render one lane's outcome for the divergence error: the thrown error's
// constructor, or the returned value.
function laneOutcome(outcome: LaneOutcome): string {
  const options = { customInspect: false, depth: 3 }
  return outcome.threw
    ? `threw ${inspect(outcome.error, { ...options, compact: true })}`
    : `returned ${inspect(outcome.value, options)}`
}

type LaneOutcome =
  | { threw: false; value: unknown }
  | { threw: true; error: unknown }

function callLane(
  lane: (...args: unknown[]) => unknown,
  thisArg: unknown,
  args: unknown[],
): LaneOutcome {
  try {
    return { threw: false, value: Reflect.apply(lane, thisArg, args) }
  } catch (e) {
    return { error: e, threw: true }
  }
}

function outcomesAgree(a: LaneOutcome, b: LaneOutcome): boolean {
  if (a.threw && b.threw) {
    // Implementations may use different wording for the same error class.
    if (a.error instanceof Error && b.error instanceof Error) {
      return (
        a.error.constructor.name === b.error.constructor.name &&
        a.error.name === b.error.name
      )
    }
    return isDeepStrictEqual(a.error, b.error)
  }
  return !a.threw && !b.threw && isDeepStrictEqual(a.value, b.value)
}

// Dual-lane compare for dual-lane overrides: every suite call runs BOTH
// entry lanes and throws when they disagree, so the whole ported suite gates
// index.js and index.cjs at once. The consumer-resolved entry stays the
// primary: its return value, name, and properties are what the suite sees.
export function createDualLaneCompare(
  pkgName: string,
  primary: (...args: unknown[]) => unknown,
  primaryLabel: string,
  shadow: (...args: unknown[]) => unknown,
  shadowLabel: string,
) {
  return new Proxy(primary, {
    apply(target, thisArg, args: unknown[]) {
      const primaryOutcome = callLane(target, thisArg, args)
      const shadowOutcome = callLane(shadow, thisArg, args)
      if (!outcomesAgree(primaryOutcome, shadowOutcome)) {
        throw new Error(
          `${packageDirectory}/${pkgName}: entry lanes disagree. Saw: ${primaryLabel} ${laneOutcome(primaryOutcome)}, ${shadowLabel} ${laneOutcome(shadowOutcome)}. Wanted: identical outcomes on every input. Fix: fork the divergent lane to match the upstream contract.`,
        )
      }
      if (primaryOutcome.threw) {
        throw primaryOutcome.error
      }
      return primaryOutcome.value
    },
  })
}

// Load the override the way a consumer would, then compare the sibling lane
// on every call when the package ships both index.js and index.cjs so suites
// test both.
function loadOverrideModule(pkgPath: string, pkgName: string): unknown {
  const entry = resolveOverrideEntry(pkgPath)
  const module: unknown = require(entry)
  const jsPath = path.join(pkgPath, 'index.js')
  const cjsPath = path.join(pkgPath, 'index.cjs')
  if (!existsSync(jsPath) || !existsSync(cjsPath)) {
    return module
  }
  const resolvedEntry = path.resolve(entry)
  const shadowPath = resolvedEntry === path.resolve(cjsPath) ? jsPath : cjsPath
  const shadow: unknown = require(shadowPath)
  if (typeof module !== 'function' || typeof shadow !== 'function') {
    return module
  }
  const primaryLabel = path.basename(shadowPath === jsPath ? cjsPath : jsPath)
  return createDualLaneCompare(
    pkgName,
    module as (...args: unknown[]) => unknown,
    primaryLabel,
    shadow as (...args: unknown[]) => unknown,
    path.basename(shadowPath),
  )
}

/**
 * Sets up an NPM package test by loading the module from src/commands/optimize/packages/npm/.
 */
export function setupNpmPackageTest(
  filename: string,
  options?: SetupNpmPackageTestOptions | undefined,
): SetupNpmPackageTestResult {
  const opts = { __proto__: null, ...options } as SetupNpmPackageTestOptions
  const sockRegPkgName = opts.package ?? path.basename(filename, '.test.mts')
  const pkgPath = path.join(NPM_PACKAGES_PATH, sockRegPkgName)
  return {
    eco: 'npm',
    module: loadOverrideModule(pkgPath, sockRegPkgName),
    pkgPath,
    skip: false,
    sockRegPkgName,
  }
}
