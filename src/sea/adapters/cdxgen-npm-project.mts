import { isRecord } from '../../utils/objects.mts'

const hasLocalDependency = (value: unknown) =>
  typeof value === 'string' && /^(?:file:|link:|workspace:)/i.test(value)
const validPackageName = (name: string) => {
  if (typeof name !== 'string' || !name || name.includes('\\')) {
    return false
  }
  const parts = name.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) {
    return false
  }
  return name.startsWith('@')
    ? parts.length === 2 && parts[0]!.length > 1
    : parts.length === 1
}

export function validateCdxgenNpmProject(
  packageJson: unknown,
  packageLock: unknown,
): void {
  if (!isRecord(packageJson)) {
    throw new Error('Invalid package.json in cdxgen project')
  }
  if (!isRecord(packageLock)) {
    throw new Error('Malformed npm package-lock.json')
  }
  const lockfileVersion = packageLock['lockfileVersion']
  if (lockfileVersion !== 1 && lockfileVersion !== 3) {
    throw new Error(
      'The standalone cdxgen API supports package-lock versions 1 and 3 only',
    )
  }
  if (packageJson['workspaces'] || packageJson['workspace']) {
    throw new Error('The standalone cdxgen API does not support workspaces')
  }
  for (const group of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    if (packageJson[group] !== undefined && !isRecord(packageJson[group])) {
      throw new Error(`Invalid ${group} in package.json`)
    }
    if (
      Object.keys(packageJson[group] || {}).some(
        name => !validPackageName(name),
      )
    ) {
      throw new Error(`Invalid package name in package.json ${group}`)
    }
    if (Object.values(packageJson[group] || {}).some(hasLocalDependency)) {
      throw new Error(
        'The standalone cdxgen API does not support local or workspace dependencies',
      )
    }
  }
  const inspectV1Dependencies = (
    dependencies: unknown,
    dependencyPath = 'dependencies',
  ): void => {
    if (dependencies === undefined) {
      return
    }
    if (!isRecord(dependencies)) {
      throw new Error(`Malformed package-lock v1 ${dependencyPath}`)
    }
    for (const [name, dependency] of Object.entries(dependencies)) {
      if (!validPackageName(name)) {
        throw new Error(`Invalid package-lock v1 dependency name '${name}'`)
      }
      if (!isRecord(dependency)) {
        throw new Error(`Malformed package-lock v1 dependency '${name}'`)
      }
      if (typeof dependency['version'] !== 'string' || !dependency['version']) {
        throw new Error(`Malformed package-lock v1 version for '${name}'`)
      }
      for (const metadataKey of [
        '_socketOptionalDependencies',
        '_socketPeerDependencies',
      ]) {
        const metadata = dependency[metadataKey]
        if (
          metadata !== undefined &&
          (!Array.isArray(metadata) ||
            metadata.some(item => typeof item !== 'string'))
        ) {
          throw new Error(`Malformed Synp dependency metadata for '${name}'`)
        }
      }
      if (
        hasLocalDependency(dependency['version']) ||
        hasLocalDependency(dependency['resolved']) ||
        dependency['link']
      ) {
        throw new Error(
          'The standalone cdxgen API does not support local or linked lockfile entries',
        )
      }
      inspectV1Dependencies(
        dependency['dependencies'],
        `${dependencyPath}.${name}.dependencies`,
      )
    }
  }
  const checkRootDependencyGroup = (
    group: unknown,
    lockDependencies: unknown,
    groupName: string,
    optional: boolean,
    optionalNames = new Set<string>(),
  ) => {
    if (group === undefined) {
      return
    }
    if (!isRecord(group)) {
      throw new Error(`Malformed package.json ${groupName}`)
    }
    for (const name of Object.keys(group)) {
      if (
        !(
          isRecord(lockDependencies) && Object.hasOwn(lockDependencies, name)
        ) &&
        !optional &&
        !optionalNames.has(name)
      ) {
        throw new Error(
          `package-lock is missing required root ${groupName} '${name}'`,
        )
      }
    }
  }

  if (lockfileVersion === 1) {
    const rootDependencies = packageLock['dependencies'] ?? {}
    if (!isRecord(rootDependencies)) {
      throw new Error('Malformed package-lock v1 dependencies map')
    }
    inspectV1Dependencies(rootDependencies)
    checkRootDependencyGroup(
      packageJson['dependencies'],
      rootDependencies,
      'dependencies',
      false,
      new Set(Object.keys(packageJson['optionalDependencies'] || {})),
    )
    checkRootDependencyGroup(
      packageJson['devDependencies'],
      rootDependencies,
      'devDependencies',
      false,
    )
    checkRootDependencyGroup(
      packageJson['optionalDependencies'],
      rootDependencies,
      'optionalDependencies',
      true,
    )
    checkRootDependencyGroup(
      packageJson['peerDependencies'],
      rootDependencies,
      'peerDependencies',
      true,
    )

    const resolveV1Dependency = (
      name: string,
      ownDependencies: unknown,
      ancestorMaps: readonly unknown[],
    ) =>
      Boolean(
        (isRecord(ownDependencies) && Object.hasOwn(ownDependencies, name)) ||
          ancestorMaps.some(map => isRecord(map) && Object.hasOwn(map, name)),
      )
    const validateV1Graph = (
      dependencies: unknown,
      ancestorMaps: readonly unknown[] = [],
    ): void => {
      for (const [packageName, dependency] of Object.entries(
        dependencies || {},
      )) {
        if (!isRecord(dependency)) {
          throw new Error(
            `Malformed package-lock v1 dependency '${packageName}'`,
          )
        }
        const requires = dependency['requires']
        if (requires !== undefined && !isRecord(requires)) {
          throw new Error(
            `Malformed package-lock v1 requires map for '${packageName}'`,
          )
        }
        if (
          Object.values(requires || {}).some(value => typeof value !== 'string')
        ) {
          throw new Error(
            `Malformed package-lock v1 requirement spec for '${packageName}'`,
          )
        }
        const optional = dependency['_socketOptionalDependencies']
        const peers = dependency['_socketPeerDependencies']
        const visibleMaps = [dependencies, ...ancestorMaps]
        for (const requiredName of Object.keys(requires || {})) {
          if (!validPackageName(requiredName)) {
            throw new Error(
              `Invalid package-lock v1 requirement name '${requiredName}'`,
            )
          }
          if (
            !resolveV1Dependency(
              requiredName,
              dependency['dependencies'],
              visibleMaps,
            ) &&
            !(Array.isArray(optional) && optional.includes(requiredName)) &&
            !Object.hasOwn(
              dependency['optionalDependencies'] || {},
              requiredName,
            ) &&
            !(Array.isArray(peers) && peers.includes(requiredName))
          ) {
            throw new Error(
              `package-lock v1 is missing required '${requiredName}' for '${packageName}'`,
            )
          }
        }
        validateV1Graph(dependency['dependencies'], visibleMaps)
      }
    }
    validateV1Graph(rootDependencies)
  } else {
    const packages = packageLock['packages']
    if (
      !isRecord(packages) ||
      !Object.hasOwn(packages, '') ||
      !isRecord(packages[''])
    ) {
      throw new Error(
        'Malformed package-lock v3 packages map or root package record',
      )
    }
    for (const [packagePath, dependency] of Object.entries(packages)) {
      if (!isRecord(dependency)) {
        throw new Error(`Malformed package-lock v3 record '${packagePath}'`)
      }
      if (packagePath) {
        const parts = packagePath.split('/')
        if (
          !packagePath.startsWith('node_modules/') ||
          packagePath.startsWith('/') ||
          packagePath.includes('\\') ||
          parts.some(part => !part || part === '.' || part === '..')
        ) {
          throw new Error(
            `Invalid package-lock v3 package path '${packagePath}'`,
          )
        }
        if (
          typeof dependency['version'] !== 'string' ||
          !dependency['version']
        ) {
          throw new Error(
            `Missing package-lock v3 version for '${packagePath}'`,
          )
        }
        if (
          hasLocalDependency(dependency['version']) ||
          hasLocalDependency(dependency['resolved']) ||
          dependency['link']
        ) {
          throw new Error(
            'The standalone cdxgen API does not support local or linked lockfile entries',
          )
        }
      }
    }

    const resolveV3Dependency = (name: string, packagePath: string) => {
      let current = packagePath
      while (current) {
        const candidate = `${current}/node_modules/${name}`
        if (Object.hasOwn(packages, candidate)) {
          return true
        }
        const parentMarker = current.lastIndexOf('/node_modules/')
        current = parentMarker < 0 ? '' : current.slice(0, parentMarker)
      }
      return Object.hasOwn(packages, `node_modules/${name}`)
    }
    const validateV3DependencyGroup = (
      group: unknown,
      packagePath: string,
      groupName: string,
      optional: boolean,
      optionalNames = new Set<string>(),
    ) => {
      if (group === undefined) {
        return
      }
      if (!isRecord(group)) {
        throw new Error(
          `Malformed package-lock v3 ${groupName} map at '${packagePath || '<root>'}'`,
        )
      }
      for (const name of Object.keys(group)) {
        if (
          !resolveV3Dependency(name, packagePath) &&
          !optional &&
          !optionalNames.has(name)
        ) {
          throw new Error(
            `package-lock v3 is missing required '${name}' at '${packagePath || '<root>'}'`,
          )
        }
      }
    }
    const rootOptionalNames = new Set(
      Object.keys(packageJson['optionalDependencies'] || {}),
    )
    const validateV3RootGroup = (
      group: unknown,
      groupName: string,
      optional: boolean,
    ) => {
      if (group === undefined) {
        return
      }
      if (!isRecord(group)) {
        throw new Error(`Malformed package.json ${groupName}`)
      }
      for (const name of Object.keys(group)) {
        if (
          !resolveV3Dependency(name, '') &&
          !optional &&
          !(groupName === 'dependencies' && rootOptionalNames.has(name))
        ) {
          throw new Error(
            `package-lock v3 is missing required root ${groupName} '${name}'`,
          )
        }
      }
    }
    validateV3RootGroup(packageJson['dependencies'], 'dependencies', false)
    validateV3RootGroup(
      packageJson['devDependencies'],
      'devDependencies',
      false,
    )
    validateV3RootGroup(
      packageJson['optionalDependencies'],
      'optionalDependencies',
      true,
    )
    validateV3RootGroup(
      packageJson['peerDependencies'],
      'peerDependencies',
      true,
    )
    for (const [packagePath, dependency] of Object.entries(packages)) {
      if (!isRecord(dependency)) {
        throw new Error(`Malformed package-lock v3 record '${packagePath}'`)
      }
      validateV3DependencyGroup(
        dependency['dependencies'],
        packagePath,
        'dependencies',
        false,
        new Set(Object.keys(dependency['optionalDependencies'] || {})),
      )
      validateV3DependencyGroup(
        dependency['devDependencies'],
        packagePath,
        'devDependencies',
        packagePath !== '',
      )
      validateV3DependencyGroup(
        dependency['optionalDependencies'],
        packagePath,
        'optionalDependencies',
        true,
      )
      validateV3DependencyGroup(
        dependency['peerDependencies'],
        packagePath,
        'peerDependencies',
        true,
      )
    }
  }
}
