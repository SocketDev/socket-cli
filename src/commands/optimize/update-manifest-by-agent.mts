import { isDeepStrictEqual } from 'node:util'

import { isMap } from 'yaml'

import {
  BUN,
  NPM,
  OVERRIDES,
  PNPM,
  RESOLUTIONS,
  VLT,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../constants.mts'
import { getOwn, hasKeys, isObject } from '../../utils/objects.mts'

import type { PnpmWorkspaceOverrides } from './get-overrides-by-agent.mts'
import type { Overrides, PnpmOrYarnOverrides } from './types.mts'
import type { Agent } from '../../utils/package-environment.mts'
import type { EditablePackageJson } from '../../utils/packages.mts'

const depFields = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'optionalDependencies',
  'bundleDependencies',
]

function getEntryIndexes(
  entries: Array<[string | symbol, any]>,
  keys: Array<string | symbol>,
): number[] {
  return keys
    .map(n => entries.findIndex(p => p[0] === n))
    .filter(n => n !== -1)
    .sort((a, b) => a - b)
}

function getLowestEntryIndex(
  entries: Array<[string | symbol, any]>,
  keys: Array<string | symbol>,
) {
  return getEntryIndexes(entries, keys)?.[0] ?? -1
}

function getHighestEntryIndex(
  entries: Array<[string | symbol, any]>,
  keys: Array<string | symbol>,
) {
  return getEntryIndexes(entries, keys).at(-1) ?? -1
}

function updatePkgJsonField(
  editablePkgJson: EditablePackageJson,
  field: string,
  value: any,
) {
  const oldValue = editablePkgJson.content[field]
  if (oldValue) {
    // The field already exists so we simply update the field value.
    if (field === PNPM) {
      const isPnpmObj = isObject(oldValue)
      if (hasKeys(value)) {
        editablePkgJson.update({
          [field]: {
            ...(isPnpmObj ? oldValue : {}),
            overrides: {
              ...(isPnpmObj ? (oldValue as any)[OVERRIDES] : {}),
              ...value,
            },
          },
        })
      } else {
        // Properties with undefined values are deleted when saved as JSON.
        editablePkgJson.update(
          (hasKeys(oldValue)
            ? {
                [field]: {
                  ...(isPnpmObj ? oldValue : {}),
                  overrides: undefined,
                },
              }
            : { [field]: undefined }) as typeof editablePkgJson.content,
        )
      }
    } else if (field === OVERRIDES || field === RESOLUTIONS) {
      // Properties with undefined values are deleted when saved as JSON.
      editablePkgJson.update({
        [field]: hasKeys(value) ? value : undefined,
      } as typeof editablePkgJson.content)
    } else {
      editablePkgJson.update({ [field]: value })
    }
    return
  }
  if (
    (field === OVERRIDES || field === PNPM || field === RESOLUTIONS) &&
    !hasKeys(value)
  ) {
    return
  }
  // Since the field doesn't exist we want to insert it into the package.json
  // in a place that makes sense, e.g. close to the "dependencies" field. If
  // we can't find a place to insert the field we'll add it to the bottom.
  const entries = Object.entries(editablePkgJson.content)
  let insertIndex = -1
  let isPlacingHigher = false
  if (field === OVERRIDES) {
    insertIndex = getLowestEntryIndex(entries, [RESOLUTIONS])
    if (insertIndex === -1) {
      isPlacingHigher = true
      insertIndex = getHighestEntryIndex(entries, [...depFields, PNPM])
    }
  } else if (field === RESOLUTIONS) {
    isPlacingHigher = true
    insertIndex = getHighestEntryIndex(entries, [...depFields, OVERRIDES, PNPM])
  } else if (field === PNPM) {
    insertIndex = getLowestEntryIndex(entries, [OVERRIDES, RESOLUTIONS])
    if (insertIndex === -1) {
      isPlacingHigher = true
      insertIndex = getHighestEntryIndex(entries, depFields)
    }
  }
  if (insertIndex === -1) {
    insertIndex = getLowestEntryIndex(entries, ['engines', 'files'])
  }
  if (insertIndex === -1) {
    isPlacingHigher = true
    insertIndex = getHighestEntryIndex(entries, ['exports', 'imports', 'main'])
  }
  if (insertIndex === -1) {
    insertIndex = entries.length
  } else if (isPlacingHigher) {
    insertIndex += 1
  }
  entries.splice(insertIndex, 0, [
    field,
    field === PNPM ? { [OVERRIDES]: value } : value,
  ])
  editablePkgJson.fromJSON(
    `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`,
  )
}

export function updateOverridesField(
  editablePkgJson: EditablePackageJson,
  overrides: Overrides,
) {
  updatePkgJsonField(editablePkgJson, OVERRIDES, overrides)
}

export function updateResolutionsField(
  editablePkgJson: EditablePackageJson,
  overrides: Overrides,
) {
  updatePkgJsonField(editablePkgJson, RESOLUTIONS, overrides)
}

export function updatePnpmField(
  editablePkgJson: EditablePackageJson,
  overrides: Overrides,
) {
  updatePkgJsonField(editablePkgJson, PNPM, overrides)
}

export function assertPnpmOverrideChanges(
  before: Record<string, unknown> | null,
  after: unknown,
  expected: PnpmOrYarnOverrides,
): void {
  // A YAML anchor may expose this mapping through another workspace setting.
  if (!isDeepStrictEqual({ ...before, [OVERRIDES]: { ...expected } }, after)) {
    throw new Error(
      'Changing these overrides would change another workspace setting.',
    )
  }
}

export function renderPnpmWorkspaceOverrides(
  { document, originalOverrides, source }: PnpmWorkspaceOverrides,
  overrides: PnpmOrYarnOverrides,
): string | undefined {
  const changes = Object.entries(overrides).filter(
    ([name, spec]) => getOwn(originalOverrides, name) !== spec,
  )
  if (changes.length === 0) {
    return
  }
  const before = document.toJS()
  const existing = document.get(OVERRIDES, true)
  if (isMap(existing)) {
    for (const [name, spec] of changes) {
      existing.set(name, spec)
    }
  } else {
    document.set(OVERRIDES, overrides)
  }
  assertPnpmOverrideChanges(before, document.toJS(), overrides)
  const updated = String(document)
  return source?.includes('\r\n') ? updated.replaceAll('\n', '\r\n') : updated
}

export function updateManifest(
  agent: Agent,
  editablePkgJson: EditablePackageJson,
  overrides: Overrides,
): void {
  switch (agent) {
    case BUN:
      updateResolutionsField(editablePkgJson, overrides)
      return
    case PNPM:
      updatePnpmField(editablePkgJson, overrides)
      return
    case VLT:
      updateOverridesField(editablePkgJson, overrides)
      return
    case YARN_BERRY:
      updateResolutionsField(editablePkgJson, overrides)
      return
    case YARN_CLASSIC:
      updateResolutionsField(editablePkgJson, overrides)
      return
    case NPM:
    default:
      updateOverridesField(editablePkgJson, overrides)
      return
  }
}
