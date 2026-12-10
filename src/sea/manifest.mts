export interface SeaReleaseManifest {
  version?: string | undefined
  private?: boolean
  socket?: {
    publish?: {
      npm?: { version?: string }
      sea?: { version?: unknown }
    }
  }
  socketCliPrereleaseVersion?: unknown
}

/** Read the old field when inspecting a tag or commit from before the move. */
export function readSeaRcVersion(manifest: SeaReleaseManifest): unknown {
  return (
    manifest.socket?.publish?.sea?.version ??
    manifest.socketCliPrereleaseVersion
  )
}

/** Historical manifests put the release version at the top level. */
export function readNpmReleaseVersion(
  manifest: SeaReleaseManifest,
): string | undefined {
  return manifest.socket?.publish?.npm?.version ?? manifest.version
}
