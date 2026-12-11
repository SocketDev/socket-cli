import { OVERRIDES, PNPM, RESOLUTIONS } from '../../constants.mts'
import { hasKeys, isObject, isRecord } from '../../utils/objects.mts'

import type { ManifestOverrideField } from './package-managers/types.mts'
import type { Overrides } from './types.mts'
import type { EditablePackageJson, PackageJson } from '../../utils/packages.mts'

export function readManifestOverrides(
  pkg: PackageJson,
  field: ManifestOverrideField,
): Overrides {
  if (field === 'pnpm.overrides') {
    const settings = pkg[PNPM]
    return (isRecord(settings) ? (settings[OVERRIDES] ?? {}) : {}) as Overrides
  }
  return (pkg[field] ?? {}) as Overrides
}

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

export function writeManifestOverrides(
  editablePkgJson: EditablePackageJson,
  manifestField: ManifestOverrideField,
  value: Overrides,
) {
  const field = manifestField === 'pnpm.overrides' ? PNPM : manifestField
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
