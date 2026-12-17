import path from 'node:path'

export function packageTarballPath(
  directory: string,
  packageName: string,
  version: string,
): string {
  const name = packageName.replace(/^@/u, '').replace('/', '-')
  return path.join(directory, `${name}-${version}.tgz`)
}

export function platformTarballPath(
  runnerTemp: string,
  version: string,
  target: string,
): string {
  return packageTarballPath(
    path.join(runnerTemp, 'platform'),
    `@socketsecurity/socket-cli-${target}`,
    version,
  )
}

export function isReadme(basename: string): boolean {
  return /^readme(?:\.|$)/i.test(basename)
}

export function assertPackageContents(paths: Iterable<string>): void {
  const unexpected = [...paths].filter(filename => {
    const relative = filename.replace(/^package\//, '')
    const name = relative.split('/').pop()!
    return (
      /(?:^|\/)(?:packages\/npm|resources\/optimize|commands\/optimize\/sea)\//.test(
        relative,
      ) ||
      relative === 'dist/types/sea/paths/overrides.d.mts' ||
      name.endsWith('.map') ||
      (/\.[cm]?tsx?$/.test(name) && !/\.d\.[cm]?ts$/.test(name)) ||
      (isReadme(name) &&
        (relative.startsWith('external/blessed/') ||
          relative.startsWith('tools/cdxgen/')))
    )
  })
  if (unexpected.length) {
    throw new Error(
      `Unexpected release files:\n${unexpected.sort().join('\n')}`,
    )
  }
}
